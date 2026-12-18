import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { getEnv } from "./config/env.js";
import { closeRedis } from "./config/redis.js";
import { runMigrations } from "./db/migrate.js";
import { closePool, getPool } from "./db/pool.js";
import { setEmailProvider } from "./services/email/index.js";
import { InMemoryEmailProvider } from "./services/email/memory-email-provider.js";

process.env.NODE_ENV = "test";
getEnv();

const emailProvider = new InMemoryEmailProvider();
const TEST_PASSWORD = "Password123!";

async function createVerifiedUser(
  app: ReturnType<typeof createApp>,
  email: string,
  fullName: string,
  role: "USER" | "MODERATOR" = "USER",
) {
  await request(app).post("/api/v1/auth/register").send({
    email,
    password: TEST_PASSWORD,
    fullName,
  });

  const verificationEmail = emailProvider.sent
    .filter((m) => m.to.toLowerCase() === email.toLowerCase())
    .pop();
  const tokenMatch = verificationEmail?.text.match(/token=([^\s&]+)/);
  const rawToken = decodeURIComponent(tokenMatch![1]!);
  await request(app).post("/api/v1/auth/verify-email").send({ token: rawToken });

  if (role === "MODERATOR") {
    await getPool().query("UPDATE users SET role = 'MODERATOR' WHERE email = $1", [
      email.toLowerCase(),
    ]);
  }

  const loginRes = await request(app).post("/api/v1/auth/login").send({
    email,
    password: TEST_PASSWORD,
  });
  const cookies = loginRes.headers["set-cookie"] as unknown as string[];
  const csrfPair = cookies.find((c) => c.startsWith("lostloop_csrf_token="))!;
  const csrfToken = csrfPair.split(";")[0]!.split("=")[1]!;

  return {
    userId: loginRes.body.data.user.id as string,
    accessToken: loginRes.body.data.accessToken as string,
    cookies,
    csrfToken,
  };
}

describe("Phase 7 Handover & Item Return Integration (PostgreSQL)", () => {
  const app = createApp({ authRateLimitMax: 200 });

  beforeAll(async () => {
    setEmailProvider(emailProvider);
    await runMigrations();
  });

  beforeEach(async () => {
    emailProvider.clear();
    await getPool().query("DELETE FROM users WHERE email LIKE 'handover-test-%@example.com'");
  });

  afterAll(async () => {
    await getPool().query("DELETE FROM users WHERE email LIKE 'handover-test-%@example.com'");
    await closePool();
    await closeRedis();
  });

  it("enforces two-party confirmation, role checks, idempotency, concurrency, and closes report only on second confirmation", async () => {
    const finder = await createVerifiedUser(app, "handover-test-finder@example.com", "Finder");
    const claimant = await createVerifiedUser(app, "handover-test-claimant@example.com", "Claimant");
    const competitor = await createVerifiedUser(app, "handover-test-comp@example.com", "Competitor");
    const outsider = await createVerifiedUser(app, "handover-test-out@example.com", "Outsider");

    // Finder posts FOUND report
    const foundRes = await request(app)
      .post("/api/v1/reports")
      .set("Authorization", `Bearer ${finder.accessToken}`)
      .set("Cookie", finder.cookies)
      .set("x-csrf-token", finder.csrfToken)
      .send({
        reportType: "FOUND",
        title: "Silver wristwatch",
        description: "Found near library stairs.",
        category: "ACCESSORIES",
        locationDescription: "Library",
        incidentDate: "2026-12-10",
      });
    expect(foundRes.status).toBe(201);
    const foundId = foundRes.body.data.id as string;

    // Claimant & Competitor submit claims
    const c1 = await request(app)
      .post("/api/v1/claims")
      .set("Authorization", `Bearer ${claimant.accessToken}`)
      .set("Cookie", claimant.cookies)
      .set("x-csrf-token", claimant.csrfToken)
      .send({
        reportId: foundId,
        description: "My wristwatch",
        identifyingDetails: "Engraved ABC on back",
      });
    expect(c1.status).toBe(201);
    const claimId = c1.body.data.id as string;

    const c2 = await request(app)
      .post("/api/v1/claims")
      .set("Authorization", `Bearer ${competitor.accessToken}`)
      .set("Cookie", competitor.cookies)
      .set("x-csrf-token", competitor.csrfToken)
      .send({
        reportId: foundId,
        description: "Think it is mine",
        identifyingDetails: "Silver band",
      });
    expect(c2.status).toBe(201);
    const compClaimId = c2.body.data.id as string;

    // Finder approves Claimant's claim -> report becomes PENDING_RETURN, competing claim REJECTED, 1 handover created
    const approveRes = await request(app)
      .patch(`/api/v1/claims/${claimId}/decision`)
      .set("Authorization", `Bearer ${finder.accessToken}`)
      .set("Cookie", finder.cookies)
      .set("x-csrf-token", finder.csrfToken)
      .send({ decision: "APPROVED" });
    expect(approveRes.status).toBe(200);
    expect(approveRes.body.data.reportStatus).toBe("PENDING_RETURN");
    const handoverId = approveRes.body.data.handoverId as string;
    expect(handoverId).toBeTruthy();

    // Competing claim was rejected
    const compCheck = await request(app)
      .get(`/api/v1/claims/${compClaimId}`)
      .set("Authorization", `Bearer ${competitor.accessToken}`);
    expect(compCheck.body.data.status).toBe("REJECTED");

    // Report is NOT CLOSED yet and rejects new claims & manual status toggles
    const reportMid = await request(app).get(`/api/v1/reports/${foundId}`);
    expect(reportMid.body.data.status).toBe("PENDING_RETURN");

    const manualClose = await request(app)
      .patch(`/api/v1/reports/${foundId}/status`)
      .set("Authorization", `Bearer ${finder.accessToken}`)
      .set("Cookie", finder.cookies)
      .set("x-csrf-token", finder.csrfToken)
      .send({ status: "OPEN" });
    expect(manualClose.status).toBe(400);

    // Outsider cannot view or confirm handover
    const outGet = await request(app)
      .get(`/api/v1/handovers/${handoverId}`)
      .set("Authorization", `Bearer ${outsider.accessToken}`);
    expect(outGet.status).toBe(403);

    // Finder cannot confirm on behalf of Claimant; Claimant cannot confirm on behalf of Finder
    const wrongRoleFinder = await request(app)
      .patch(`/api/v1/handovers/${handoverId}/confirm`)
      .set("Authorization", `Bearer ${finder.accessToken}`)
      .set("Cookie", finder.cookies)
      .set("x-csrf-token", finder.csrfToken)
      .send({ role: "CLAIMANT" });
    expect(wrongRoleFinder.status).toBe(403);

    const wrongRoleClaimant = await request(app)
      .patch(`/api/v1/handovers/${handoverId}/confirm`)
      .set("Authorization", `Bearer ${claimant.accessToken}`)
      .set("Cookie", claimant.cookies)
      .set("x-csrf-token", claimant.csrfToken)
      .send({ role: "FINDER" });
    expect(wrongRoleClaimant.status).toBe(403);

    // First confirmation (Finder) -> status CONFIRMED, report STILL PENDING_RETURN
    const firstConfirm = await request(app)
      .patch(`/api/v1/handovers/${handoverId}/confirm`)
      .set("Authorization", `Bearer ${finder.accessToken}`)
      .set("Cookie", finder.cookies)
      .set("x-csrf-token", finder.csrfToken)
      .send({ role: "FINDER", handoverNotes: "Met at library desk" });
    expect(firstConfirm.status).toBe(200);
    expect(firstConfirm.body.data.status).toBe("CONFIRMED");
    expect(firstConfirm.body.data.finderConfirmedAt).toBeTruthy();
    expect(firstConfirm.body.data.claimantConfirmedAt).toBeNull();

    const reportAfterFirst = await request(app).get(`/api/v1/reports/${foundId}`);
    expect(reportAfterFirst.body.data.status).toBe("PENDING_RETURN");

    // Duplicate confirmation from Finder is idempotent
    const dupFinder = await request(app)
      .patch(`/api/v1/handovers/${handoverId}/confirm`)
      .set("Authorization", `Bearer ${finder.accessToken}`)
      .set("Cookie", finder.cookies)
      .set("x-csrf-token", finder.csrfToken)
      .send({ role: "FINDER" });
    expect(dupFinder.status).toBe(200);
    expect(dupFinder.body.data.status).toBe("CONFIRMED");

    // Concurrent second confirmation (Claimant) -> transitions cleanly to RESOLVED and closes report
    const [concA, concB] = await Promise.all([
      request(app)
        .patch(`/api/v1/handovers/${handoverId}/confirm`)
        .set("Authorization", `Bearer ${claimant.accessToken}`)
        .set("Cookie", claimant.cookies)
        .set("x-csrf-token", claimant.csrfToken)
        .send({ role: "CLAIMANT" }),
      request(app)
        .patch(`/api/v1/handovers/${handoverId}/confirm`)
        .set("Authorization", `Bearer ${claimant.accessToken}`)
        .set("Cookie", claimant.cookies)
        .set("x-csrf-token", claimant.csrfToken)
        .send({ role: "CLAIMANT" }),
    ]);
    expect(concA.status).toBe(200);
    expect(concB.status).toBe(200);
    expect(concA.body.data.status).toBe("RESOLVED");

    const reportAfterBoth = await request(app).get(`/api/v1/reports/${foundId}`);
    expect(reportAfterBoth.body.data.status).toBe("CLOSED");

    // Notifications generated for HANDOVER_REQUIRED, HANDOVER_CONFIRMED, HANDOVER_COMPLETED
    const claimantNotifs = await request(app)
      .get("/api/v1/notifications")
      .set("Authorization", `Bearer ${claimant.accessToken}`);
    const types = claimantNotifs.body.data.items.map((n: { type: string }) => n.type);
    expect(types).toContain("HANDOVER_REQUIRED");
    expect(types).toContain("HANDOVER_CONFIRMED");
    expect(types).toContain("HANDOVER_COMPLETED");
  });

  it("handles handover disputes, blocks normal completion, enforces moderator RBAC, and supports cancellation", async () => {
    const finder = await createVerifiedUser(app, "handover-test-dfinder@example.com", "Dispute Finder");
    const claimant = await createVerifiedUser(
      app,
      "handover-test-dclaimant@example.com",
      "Dispute Claimant",
    );
    const moderator = await createVerifiedUser(
      app,
      "handover-test-mod@example.com",
      "Moderator",
      "MODERATOR",
    );

    const foundRes = await request(app)
      .post("/api/v1/reports")
      .set("Authorization", `Bearer ${finder.accessToken}`)
      .set("Cookie", finder.cookies)
      .set("x-csrf-token", finder.csrfToken)
      .send({
        reportType: "FOUND",
        title: "Wireless headphones",
        description: "Found in study room.",
        category: "ELECTRONICS",
        locationDescription: "Study Room",
        incidentDate: "2026-12-10",
      });
    const foundId = foundRes.body.data.id as string;

    const claimRes = await request(app)
      .post("/api/v1/claims")
      .set("Authorization", `Bearer ${claimant.accessToken}`)
      .set("Cookie", claimant.cookies)
      .set("x-csrf-token", claimant.csrfToken)
      .send({
        reportId: foundId,
        description: "My headphones",
        identifyingDetails: "Scratch on left earcup",
      });
    const claimId = claimRes.body.data.id as string;

    const approveRes = await request(app)
      .patch(`/api/v1/claims/${claimId}/decision`)
      .set("Authorization", `Bearer ${finder.accessToken}`)
      .set("Cookie", finder.cookies)
      .set("x-csrf-token", finder.csrfToken)
      .send({ decision: "APPROVED" });
    const handoverId = approveRes.body.data.handoverId as string;

    // Claimant disputes handover
    const disputeRes = await request(app)
      .patch(`/api/v1/handovers/${handoverId}/dispute`)
      .set("Authorization", `Bearer ${claimant.accessToken}`)
      .set("Cookie", claimant.cookies)
      .set("x-csrf-token", claimant.csrfToken)
      .send({ reason: "Finder did not show up at the agreed time." });
    expect(disputeRes.status).toBe(200);
    expect(disputeRes.body.data.status).toBe("DISPUTED");

    // Normal confirmation is blocked when DISPUTED
    const blockedConfirm = await request(app)
      .patch(`/api/v1/handovers/${handoverId}/confirm`)
      .set("Authorization", `Bearer ${finder.accessToken}`)
      .set("Cookie", finder.cookies)
      .set("x-csrf-token", finder.csrfToken)
      .send({ role: "FINDER" });
    expect(blockedConfirm.status).toBe(400);

    // Ordinary user cannot access moderator dispute queue or resolve dispute
    const userModQueue = await request(app)
      .get("/api/v1/handovers/moderation/disputes")
      .set("Authorization", `Bearer ${finder.accessToken}`);
    expect(userModQueue.status).toBe(403);

    const userResolve = await request(app)
      .patch(`/api/v1/handovers/${handoverId}/resolve`)
      .set("Authorization", `Bearer ${finder.accessToken}`)
      .set("Cookie", finder.cookies)
      .set("x-csrf-token", finder.csrfToken)
      .send({ outcome: "CANCELLED" });
    expect(userResolve.status).toBe(403);

    // Moderator views disputed handovers and resolves as CANCELLED -> report reopens to OPEN
    const modQueue = await request(app)
      .get("/api/v1/handovers/moderation/disputes")
      .set("Authorization", `Bearer ${moderator.accessToken}`);
    expect(modQueue.status).toBe(200);
    expect(modQueue.body.data.some((h: { id: string }) => h.id === handoverId)).toBe(true);

    const modResolve = await request(app)
      .patch(`/api/v1/handovers/${handoverId}/resolve`)
      .set("Authorization", `Bearer ${moderator.accessToken}`)
      .set("Cookie", moderator.cookies)
      .set("x-csrf-token", moderator.csrfToken)
      .send({
        outcome: "CANCELLED",
        resolutionNotes: "INTERNAL_MOD_NOTE_CONFIDENTIAL",
      });
    expect(modResolve.status).toBe(200);
    expect(modResolve.body.data.status).toBe("CANCELLED");
    expect(modResolve.body.data.resolutionNotes).toBe("INTERNAL_MOD_NOTE_CONFIDENTIAL");

    // Ordinary user does NOT see internal resolutionNotes
    const finderView = await request(app)
      .get(`/api/v1/handovers/${handoverId}`)
      .set("Authorization", `Bearer ${finder.accessToken}`);
    expect(finderView.status).toBe(200);
    expect(finderView.body.data.resolutionNotes).toBeUndefined();

    // Report reopened to OPEN
    const reopenedReport = await request(app).get(`/api/v1/reports/${foundId}`);
    expect(reopenedReport.body.data.status).toBe("OPEN");
  });
});
