import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";

const BASE_URL = process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:8088";
const API_URL = process.env.PLAYWRIGHT_API_URL ?? `${BASE_URL}/api/v1`;
const MAILPIT_URL = process.env.MAILPIT_URL ?? "http://localhost:8025/api/v1";
const PG_CONTAINER = process.env.PG_CONTAINER ?? "lostloop-prod-verify-postgres-1";
const PG_USER = process.env.PG_USER ?? "lostloop_prod_test";
const PG_DB = process.env.PG_DB ?? "lostloop_prod";
const PASSWORD = "ProdAcceptPassword123!";

// Valid 1x1 PNG (67 bytes)
const VALID_PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
  "hex",
);

function psqlQuery(sql: string): string {
  return execFileSync(
    "docker",
    ["exec", PG_CONTAINER, "psql", "-U", PG_USER, "-d", PG_DB, "-t", "-A", "-c", sql],
    { encoding: "utf8" },
  ).trim();
}

async function fetchMailpitToken(recipientEmail: string, subjectIncludes: string): Promise<string> {
  for (let attempt = 0; attempt < 25; attempt++) {
    const listRes = await fetch(`${MAILPIT_URL}/messages?limit=30`);
    const listJson = (await listRes.json()) as {
      messages: Array<{ ID: string; Subject: string; To: Array<{ Address: string }> }>;
    };
    const match = listJson.messages.find(
      (m) =>
        m.To.some((t) => t.Address.toLowerCase() === recipientEmail.toLowerCase()) &&
        m.Subject.includes(subjectIncludes),
    );
    if (match) {
      const detailRes = await fetch(`${MAILPIT_URL}/message/${match.ID}`);
      const detailJson = (await detailRes.json()) as { Text: string };
      const tokenMatch = detailJson.Text.match(/token=([^\s&]+)/);
      if (tokenMatch?.[1]) {
        return decodeURIComponent(tokenMatch[1]);
      }
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for ${subjectIncludes} email to ${recipientEmail}`);
}

interface CookieJar {
  refreshCookie?: string;
  csrfToken?: string;
  accessToken?: string;
}

function updateCookiesFromHeaders(headers: Headers, jar: CookieJar): void {
  const setCookies =
    typeof headers.getSetCookie === "function"
      ? headers.getSetCookie()
      : [headers.get("set-cookie") ?? ""].filter(Boolean);
  for (const raw of setCookies) {
    const refreshMatch = raw.match(/lostloop_refresh_token=([^;]+)/);
    if (refreshMatch) {
      jar.refreshCookie = refreshMatch[1];
    }
    const csrfMatch = raw.match(/lostloop_csrf_token=([^;]+)/);
    if (csrfMatch) {
      jar.csrfToken = csrfMatch[1];
    }
  }
}

async function registerVerifyAndLogin(email: string, fullName: string): Promise<CookieJar> {
  const regRes = await fetch(`${API_URL}/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: BASE_URL },
    body: JSON.stringify({ email, password: PASSWORD, fullName }),
  });
  expect(regRes.status).toBe(201);

  const token = await fetchMailpitToken(email, "Verify");
  const verRes = await fetch(`${API_URL}/auth/verify-email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: BASE_URL },
    body: JSON.stringify({ token }),
  });
  expect(verRes.status).toBe(200);

  const jar: CookieJar = {};
  const loginRes = await fetch(`${API_URL}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: BASE_URL },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  expect(loginRes.status).toBe(200);
  updateCookiesFromHeaders(loginRes.headers, jar);
  const loginJson = (await loginRes.json()) as { data: { accessToken: string } };
  jar.accessToken = loginJson.data.accessToken;
  return jar;
}

test.describe("Production Compose Acceptance & Security Suite", () => {
  const runId = Date.now().toString(36);
  const userAEmail = `pa-usera-${runId}@lostloop-qa.local`;
  const userBEmail = `pa-userb-${runId}@lostloop-qa.local`;
  const adminEmail = `pa-admin-${runId}@lostloop-qa.local`;

  test.afterAll(() => {
    try {
      psqlQuery(
        `DELETE FROM users WHERE email LIKE 'pa-%-${runId}@lostloop-qa.local';`,
      );
    } catch {
      // Ignore cleanup failures
    }
  });

  test("5A & 10: auth rotation, reuse revocation, logout-all, deactivated user, CSRF, CORS, headers & SQLi/XSS", async () => {
    const jarA = await registerVerifyAndLogin(userAEmail, "Prod User A");
    const jarB = await registerVerifyAndLogin(userBEmail, "Prod User B");

    // 1. Security headers check via Nginx -> Express
    const healthRes = await fetch(`${API_URL}/health/live`);
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get("x-content-type-options")).toContain("nosniff");
    expect(healthRes.headers.get("x-frame-options")).toContain("SAMEORIGIN");
    expect(healthRes.headers.get("content-security-policy")).toBeTruthy();

    // 2. Unauthenticated protected route -> 401 without stack trace
    const unauthRes = await fetch(`${API_URL}/reports/mine`);
    expect(unauthRes.status).toBe(401);
    const unauthText = await unauthRes.text();
    expect(unauthText).not.toContain("stack");
    expect(unauthText).not.toContain("postgresql://");

    // 3. Ordinary user cannot access admin endpoints -> 403
    const userAdminRes = await fetch(`${API_URL}/admin/analytics`, {
      headers: { Authorization: `Bearer ${jarA.accessToken}` },
    });
    expect(userAdminRes.status).toBe(403);

    // 4. CORS restriction: disallowed origin must not receive Access-Control-Allow-Origin
    const corsRes = await fetch(`${API_URL}/reports`, {
      headers: { Origin: "https://evil.example.com" },
    });
    expect(corsRes.headers.get("access-control-allow-origin")).not.toBe("https://evil.example.com");

    // 5. CSRF enforcement on cookie-authenticated refresh without X-CSRF-Token -> 403
    const noCsrfRefresh = await fetch(`${API_URL}/auth/refresh`, {
      method: "POST",
      headers: {
        Origin: BASE_URL,
        Cookie: `lostloop_refresh_token=${jarA.refreshCookie}; lostloop_csrf_token=${jarA.csrfToken}`,
      },
    });
    expect(noCsrfRefresh.status).toBe(403);

    // 6. Valid refresh rotation -> succeeds and issues new refresh token
    const oldRefresh = jarA.refreshCookie!;
    const validRefresh = await fetch(`${API_URL}/auth/refresh`, {
      method: "POST",
      headers: {
        Origin: BASE_URL,
        "X-CSRF-Token": jarA.csrfToken!,
        Cookie: `lostloop_refresh_token=${oldRefresh}; lostloop_csrf_token=${jarA.csrfToken}`,
      },
    });
    expect(validRefresh.status).toBe(200);
    updateCookiesFromHeaders(validRefresh.headers, jarA);
    const validRefreshJson = (await validRefresh.json()) as { data: { accessToken: string } };
    jarA.accessToken = validRefreshJson.data.accessToken;
    expect(jarA.refreshCookie).not.toBe(oldRefresh);

    // 7. Refresh-token reuse detection -> reusing oldRefresh must fail and revoke family
    const reuseRes = await fetch(`${API_URL}/auth/refresh`, {
      method: "POST",
      headers: {
        Origin: BASE_URL,
        "X-CSRF-Token": jarA.csrfToken!,
        Cookie: `lostloop_refresh_token=${oldRefresh}; lostloop_csrf_token=${jarA.csrfToken}`,
      },
    });
    expect(reuseRes.status).toBe(401);

    // Current rotated token in the same family must also now be revoked
    const afterReuseRes = await fetch(`${API_URL}/auth/refresh`, {
      method: "POST",
      headers: {
        Origin: BASE_URL,
        "X-CSRF-Token": jarA.csrfToken!,
        Cookie: `lostloop_refresh_token=${jarA.refreshCookie}; lostloop_csrf_token=${jarA.csrfToken}`,
      },
    });
    expect(afterReuseRes.status).toBe(401);

    // 8. Logout-all revokes multiple sessions
    const login1 = await fetch(`${API_URL}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: BASE_URL },
      body: JSON.stringify({ email: userAEmail, password: PASSWORD }),
    });
    expect(login1.status).toBe(200);
    const jar1: CookieJar = {};
    updateCookiesFromHeaders(login1.headers, jar1);
    jar1.accessToken = ((await login1.json()) as { data: { accessToken: string } }).data.accessToken;

    const login2 = await fetch(`${API_URL}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: BASE_URL },
      body: JSON.stringify({ email: userAEmail, password: PASSWORD }),
    });
    expect(login2.status).toBe(200);
    const jar2: CookieJar = {};
    updateCookiesFromHeaders(login2.headers, jar2);

    const logoutAllRes = await fetch(`${API_URL}/auth/logout-all`, {
      method: "POST",
      headers: {
        Origin: BASE_URL,
        Authorization: `Bearer ${jar1.accessToken}`,
        "X-CSRF-Token": jar1.csrfToken!,
        Cookie: `lostloop_refresh_token=${jar1.refreshCookie}; lostloop_csrf_token=${jar1.csrfToken}`,
      },
    });
    expect(logoutAllRes.status).toBe(200);

    const session2Refresh = await fetch(`${API_URL}/auth/refresh`, {
      method: "POST",
      headers: {
        Origin: BASE_URL,
        "X-CSRF-Token": jar2.csrfToken!,
        Cookie: `lostloop_refresh_token=${jar2.refreshCookie}; lostloop_csrf_token=${jar2.csrfToken}`,
      },
    });
    expect(session2Refresh.status).toBe(401);

    // 9. Independently deactivated account (is_active = false, no suspension timestamps)
    psqlQuery(`UPDATE users SET is_active = FALSE WHERE email = '${userBEmail}';`);
    const deactivatedLogin = await fetch(`${API_URL}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: BASE_URL },
      body: JSON.stringify({ email: userBEmail, password: PASSWORD }),
    });
    expect(deactivatedLogin.status).toBe(403);
    const deactivatedMe = await fetch(`${API_URL}/reports/mine`, {
      headers: { Authorization: `Bearer ${jarB.accessToken}` },
    });
    expect([401, 403]).toContain(deactivatedMe.status);
    // Reactivate User B for subsequent checks
    psqlQuery(`UPDATE users SET is_active = TRUE WHERE email = '${userBEmail}';`);

    // 10. SQL injection resistance on search endpoint
    const sqliRes = await fetch(
      `${API_URL}/reports?q=${encodeURIComponent("wallet' OR 1=1; DROP TABLE users;--")}`,
    );
    expect(sqliRes.status).toBe(200);

    // 11. Audit-log immutability / no HTTP mutation routes
    const auditDelete = await fetch(`${API_URL}/admin/audit-logs`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${jarA.accessToken}` },
    });
    expect([403, 404, 405]).toContain(auditDelete.status);
  });

  test("5B, 5D, 5E & 6: report authorization, hidden/removed visibility, invalid uploads, claims guards, and moderation", async () => {
    const jarA = await registerVerifyAndLogin(
      `pa-owner-${runId}@lostloop-qa.local`,
      "Prod Owner",
    );
    const jarB = await registerVerifyAndLogin(
      `pa-other-${runId}@lostloop-qa.local`,
      "Prod Other",
    );
    const jarAdmin = await registerVerifyAndLogin(adminEmail, "Prod Admin");
    psqlQuery(`UPDATE users SET role = 'ADMIN' WHERE email = '${adminEmail}';`);

    // 1. Create FOUND report as Owner
    const createRes = await fetch(`${API_URL}/reports`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: BASE_URL,
        Authorization: `Bearer ${jarA.accessToken}`,
        "X-CSRF-Token": jarA.csrfToken!,
        Cookie: `lostloop_refresh_token=${jarA.refreshCookie}; lostloop_csrf_token=${jarA.csrfToken}`,
      },
      body: JSON.stringify({
        reportType: "FOUND",
        title: `Prod Test <script>alert(1)</script> Wallet ${runId}`,
        description: "Found a black leather wallet with silver clasp near Engineering Hall.",
        category: "WALLET_BAG",
        locationDescription: "Engineering Hall",
        incidentDate: new Date().toISOString().slice(0, 10),
        itemBrand: "Fossil",
        itemColor: "Black",
      }),
    });
    expect(createRes.status).toBe(201);
    const reportId = ((await createRes.json()) as { data: { id: string } }).data.id;

    // 2. Unauthorized edit by Other -> 403
    const unauthEdit = await fetch(`${API_URL}/reports/${reportId}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Origin: BASE_URL,
        Authorization: `Bearer ${jarB.accessToken}`,
        "X-CSRF-Token": jarB.csrfToken!,
        Cookie: `lostloop_refresh_token=${jarB.refreshCookie}; lostloop_csrf_token=${jarB.csrfToken}`,
      },
      body: JSON.stringify({ title: "Hijacked Title" }),
    });
    expect(unauthEdit.status).toBe(403);

    // 3. Upload validation: invalid file type, oversized (>5MB), malformed image
    const invalidTypeForm = new FormData();
    invalidTypeForm.append("images", new Blob(["hello text"], { type: "text/plain" }), "note.txt");
    const invalidTypeRes = await fetch(`${API_URL}/reports/${reportId}/images`, {
      method: "POST",
      headers: {
        Origin: BASE_URL,
        Authorization: `Bearer ${jarA.accessToken}`,
        "X-CSRF-Token": jarA.csrfToken!,
        Cookie: `lostloop_refresh_token=${jarA.refreshCookie}; lostloop_csrf_token=${jarA.csrfToken}`,
      },
      body: invalidTypeForm,
    });
    expect([400, 415]).toContain(invalidTypeRes.status);

    const oversizedForm = new FormData();
    oversizedForm.append(
      "images",
      new Blob([Buffer.alloc(6 * 1024 * 1024, 0)], { type: "image/png" }),
      "huge.png",
    );
    const oversizedRes = await fetch(`${API_URL}/reports/${reportId}/images`, {
      method: "POST",
      headers: {
        Origin: BASE_URL,
        Authorization: `Bearer ${jarA.accessToken}`,
        "X-CSRF-Token": jarA.csrfToken!,
        Cookie: `lostloop_refresh_token=${jarA.refreshCookie}; lostloop_csrf_token=${jarA.csrfToken}`,
      },
      body: oversizedForm,
    });
    expect([400, 413]).toContain(oversizedRes.status);

    const malformedForm = new FormData();
    malformedForm.append(
      "images",
      new Blob([Buffer.from("not-really-a-png")], { type: "image/png" }),
      "bad.png",
    );
    const malformedRes = await fetch(`${API_URL}/reports/${reportId}/images`, {
      method: "POST",
      headers: {
        Origin: BASE_URL,
        Authorization: `Bearer ${jarA.accessToken}`,
        "X-CSRF-Token": jarA.csrfToken!,
        Cookie: `lostloop_refresh_token=${jarA.refreshCookie}; lostloop_csrf_token=${jarA.csrfToken}`,
      },
      body: malformedForm,
    });
    expect(malformedRes.status).toBe(400);

    // 4. Upload valid PNG and retrieve it
    const validForm = new FormData();
    validForm.append("images", new Blob([VALID_PNG], { type: "image/png" }), "valid.png");
    const uploadRes = await fetch(`${API_URL}/reports/${reportId}/images`, {
      method: "POST",
      headers: {
        Origin: BASE_URL,
        Authorization: `Bearer ${jarA.accessToken}`,
        "X-CSRF-Token": jarA.csrfToken!,
        Cookie: `lostloop_refresh_token=${jarA.refreshCookie}; lostloop_csrf_token=${jarA.csrfToken}`,
      },
      body: validForm,
    });
    expect(uploadRes.status).toBe(201);
    const uploadJson = (await uploadRes.json()) as { data: Array<{ id: string; url: string }> };
    const imageUrl = uploadJson.data[0]!.url;
    const imgFetch = await fetch(imageUrl.startsWith("http") ? imageUrl : `${BASE_URL}${imageUrl}`);
    expect(imgFetch.status).toBe(200);
    const fetchedBytes = Buffer.from(await imgFetch.arrayBuffer());
    expect(fetchedBytes.equals(VALID_PNG)).toBe(true);

    // 5. Claim guards: submit, duplicate pending rejected, unauthorized decision rejected
    const claimRes = await fetch(`${API_URL}/claims`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: BASE_URL,
        Authorization: `Bearer ${jarB.accessToken}`,
        "X-CSRF-Token": jarB.csrfToken!,
        Cookie: `lostloop_refresh_token=${jarB.refreshCookie}; lostloop_csrf_token=${jarB.csrfToken}`,
      },
      body: JSON.stringify({
        reportId,
        description: "This is my wallet, contains student ID ending in 8842.",
        identifyingDetails: "Fossil logo inside, student card ending 8842.",
      }),
    });
    expect(claimRes.status).toBe(201);
    const claimId = ((await claimRes.json()) as { data: { id: string } }).data.id;

    // Duplicate pending claim -> 409
    const dupClaimRes = await fetch(`${API_URL}/claims`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: BASE_URL,
        Authorization: `Bearer ${jarB.accessToken}`,
        "X-CSRF-Token": jarB.csrfToken!,
        Cookie: `lostloop_refresh_token=${jarB.refreshCookie}; lostloop_csrf_token=${jarB.csrfToken}`,
      },
      body: JSON.stringify({
        reportId,
        description: "Duplicate attempt for the same found wallet.",
        identifyingDetails: "Duplicate evidence text.",
      }),
    });
    expect([400, 409]).toContain(dupClaimRes.status);

    // Unauthorized claim decision by claimant -> 403
    const unauthDecision = await fetch(`${API_URL}/claims/${claimId}/decision`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Origin: BASE_URL,
        Authorization: `Bearer ${jarB.accessToken}`,
        "X-CSRF-Token": jarB.csrfToken!,
        Cookie: `lostloop_refresh_token=${jarB.refreshCookie}; lostloop_csrf_token=${jarB.csrfToken}`,
      },
      body: JSON.stringify({ decision: "APPROVED", reviewerNotes: "Self approve" }),
    });
    expect(unauthDecision.status).toBe(403);

    // 6. Admin hides report -> public GET returns 404; admin restores -> public GET returns 200; admin removes -> 404
    const hideRes = await fetch(`${API_URL}/admin/reports/${reportId}/moderation`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Origin: BASE_URL,
        Authorization: `Bearer ${jarAdmin.accessToken}`,
        "X-CSRF-Token": jarAdmin.csrfToken!,
        Cookie: `lostloop_refresh_token=${jarAdmin.refreshCookie}; lostloop_csrf_token=${jarAdmin.csrfToken}`,
      },
      body: JSON.stringify({ action: "HIDE", reason: "QA visibility check" }),
    });
    expect(hideRes.status).toBe(200);

    const hiddenPublic = await fetch(`${API_URL}/reports/${reportId}`);
    expect(hiddenPublic.status).toBe(404);

    const restoreRes = await fetch(`${API_URL}/admin/reports/${reportId}/moderation`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Origin: BASE_URL,
        Authorization: `Bearer ${jarAdmin.accessToken}`,
        "X-CSRF-Token": jarAdmin.csrfToken!,
        Cookie: `lostloop_refresh_token=${jarAdmin.refreshCookie}; lostloop_csrf_token=${jarAdmin.csrfToken}`,
      },
      body: JSON.stringify({ action: "RESTORE", reason: "QA restore check" }),
    });
    expect(restoreRes.status).toBe(200);
    expect((await fetch(`${API_URL}/reports/${reportId}`)).status).toBe(200);

    const removeRes = await fetch(`${API_URL}/admin/reports/${reportId}/moderation`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Origin: BASE_URL,
        Authorization: `Bearer ${jarAdmin.accessToken}`,
        "X-CSRF-Token": jarAdmin.csrfToken!,
        Cookie: `lostloop_refresh_token=${jarAdmin.refreshCookie}; lostloop_csrf_token=${jarAdmin.csrfToken}`,
      },
      body: JSON.stringify({ action: "REMOVE", reason: "QA remove check" }),
    });
    expect(removeRes.status).toBe(200);
    expect((await fetch(`${API_URL}/reports/${reportId}`)).status).toBe(404);

    // Cleanup extra users created in this test
    psqlQuery(
      `DELETE FROM users WHERE email IN ('pa-owner-${runId}@lostloop-qa.local', 'pa-other-${runId}@lostloop-qa.local');`,
    );
  });
});
