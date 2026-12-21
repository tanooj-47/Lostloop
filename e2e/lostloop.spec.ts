import { execFileSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";

const API_URL = process.env.PLAYWRIGHT_API_URL ?? "http://localhost:4000/api/v1";
const MAILPIT_URL = process.env.MAILPIT_URL ?? "http://localhost:8025/api/v1";
const PG_CONTAINER = process.env.PG_CONTAINER ?? "lostloop-postgres";
const PG_USER = process.env.PG_USER ?? "lostloop";
const PG_DB = process.env.PG_DB ?? "lostloop";
const PASSWORD = "QaPassword123!";
const NEW_PASSWORD = "QaPassword456!";

const TINY_PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
  "hex",
);

async function fetchMailpitLink(recipientEmail: string, subjectIncludes: string): Promise<string> {
  for (let attempt = 0; attempt < 20; attempt++) {
    const listRes = await fetch(`${MAILPIT_URL}/messages?limit=25`);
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

async function registerAndVerifyViaUi(page: Page, email: string, fullName: string): Promise<void> {
  await page.goto("/register");
  await page.getByLabel("Full Name").fill(fullName);
  await page.getByLabel("Email Address").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByLabel("Confirm Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create Account" }).click();
  await expect(page.getByText(/Registration successful/i)).toBeVisible();

  const token = await fetchMailpitLink(email, "Verify");
  await page.goto(`/verify-email?token=${encodeURIComponent(token)}`);
  await expect(page.getByText(/verified successfully/i)).toBeVisible();
}

async function loginViaUi(page: Page, email: string, password: string): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Email Address").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign In" }).click();
  await expect(page).toHaveURL(/\/profile$/);
}

test.describe("LostLoop Full Browser QA E2E", () => {
  const runId = Date.now().toString(36);
  const finderEmail = `qa-finder-${runId}@lostloop-qa.local`;
  const claimantEmail = `qa-claimant-${runId}@lostloop-qa.local`;
  const competitorEmail = `qa-competitor-${runId}@lostloop-qa.local`;

  test.afterAll(() => {
    try {
      execFileSync(
        "docker",
        [
          "exec",
          PG_CONTAINER,
          "psql",
          "-U",
          PG_USER,
          "-d",
          PG_DB,
          "-c",
          `DELETE FROM users WHERE email LIKE 'qa-%-${runId}@lostloop-qa.local' OR email LIKE 'qa-ai-%@lostloop-qa.local';`,
        ],
        { stdio: "ignore" },
      );
    } catch {
      // Ignore cleanup error
    }
  });

  test("verifies public routes, 404, protected redirects, and responsive viewports with zero console errors", async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        consoleErrors.push(msg.text());
      }
    });

    await page.goto("/");
    await expect(
      page.getByRole("heading", { name: "Find what was lost. Return what was found." }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Search Items" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Recently Reported Items" })).toBeVisible();

    // 404 page
    await page.goto("/non-existent-route-qa");
    await expect(page.getByText("Page Not Found (404)")).toBeVisible();

    // Protected route redirects
    for (const protectedPath of [
      "/profile",
      "/reports/new",
      "/reports/mine",
      "/claims/mine",
      "/claims/received",
    ]) {
      await page.goto(protectedPath);
      await expect(page).toHaveURL(/\/login$/);
    }

    // Responsive viewport checks (no horizontal overflow + mobile menu)
    for (const vp of [
      { width: 1440, height: 900 },
      { width: 1366, height: 768 },
      { width: 768, height: 1024 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(vp);
      await page.goto("/reports");
      await expect(page.getByRole("heading", { name: "Reports Explorer" })).toBeVisible();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth,
      );
      expect(overflow).toBe(false);
    }

    // Mobile menu toggle on 390x844
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Menu" }).click();
    await expect(
      page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Sign In", exact: true }),
    ).toBeVisible();

    expect(consoleErrors).toEqual([]);
  });

  test("executes complete auth, reporting, claims, and AI matching lifecycle across real users", async ({
    browser,
  }) => {
    test.setTimeout(150000);
    const finderCtx = await browser.newContext();
    const claimantCtx = await browser.newContext();
    const competitorCtx = await browser.newContext();
    const finderPage = await finderCtx.newPage();
    const claimantPage = await claimantCtx.newPage();
    const competitorPage = await competitorCtx.newPage();

    try {
      // 1. Registration validation (password mismatch) & registration + Mailpit verification
      await finderPage.goto("/register");
      await finderPage.getByLabel("Full Name").fill("QA Finder");
      await finderPage.getByLabel("Email Address").fill(finderEmail);
      await finderPage.getByLabel("Password", { exact: true }).fill(PASSWORD);
      await finderPage.getByLabel("Confirm Password").fill("Mismatch123!");
      await finderPage.getByRole("button", { name: "Create Account" }).click();
      await expect(finderPage.getByRole("alert")).toHaveText(/Passwords do not match/i);

      await registerAndVerifyViaUi(finderPage, finderEmail, "QA Finder");
      await registerAndVerifyViaUi(claimantPage, claimantEmail, "QA Claimant");
      await registerAndVerifyViaUi(competitorPage, competitorEmail, "QA Competitor");

      // 2. Login, session refresh persistence, profile update, and password reset
      await loginViaUi(finderPage, finderEmail, PASSWORD);
      await finderPage.reload();
      await expect(finderPage.getByRole("heading", { name: "Profile Settings" })).toBeVisible();

      await finderPage.getByLabel("Full Name").fill("QA Finder Updated");
      await finderPage.getByRole("button", { name: "Save Profile" }).click();
      await expect(finderPage.getByText("Profile updated successfully.")).toBeVisible();

      // Logout + Forgot/Reset password flow on competitor
      await loginViaUi(competitorPage, competitorEmail, PASSWORD);
      await competitorPage.getByRole("button", { name: "Sign Out", exact: true }).first().click();
      await expect(competitorPage).toHaveURL(/\/login$/);

      await competitorPage.goto("/forgot-password");
      await competitorPage.getByLabel("Email Address").fill(competitorEmail);
      await competitorPage.getByRole("button", { name: "Send Reset Link" }).click();
      await expect(competitorPage.getByRole("status")).toBeVisible();

      const resetToken = await fetchMailpitLink(competitorEmail, "Reset");
      await competitorPage.goto(`/reset-password?token=${encodeURIComponent(resetToken)}`);
      await competitorPage.getByLabel("New Password", { exact: true }).fill(NEW_PASSWORD);
      await competitorPage.getByLabel("Confirm New Password", { exact: true }).fill(NEW_PASSWORD);
      await competitorPage.getByRole("button", { name: "Reset Password" }).click();
      await expect(competitorPage.getByText(/Password reset successful/i)).toBeVisible();
      await loginViaUi(competitorPage, competitorEmail, NEW_PASSWORD);

      // 3. Finder creates FOUND report with photo upload
      await finderPage.goto("/reports/new");
      await finderPage.getByRole("button", { name: "I Found an Item" }).click();
      const foundTitle = `QA Found Watch ${runId}`;
      await finderPage.getByLabel("Item Title").fill(foundTitle);
      await finderPage
        .getByLabel("Public Description")
        .fill("Silver wristwatch found near Main Library desk.");
      await finderPage.getByLabel("Approximate Location").fill("Main Library");
      await finderPage
        .getByLabel(/Private Identifying Details/i)
        .fill("Private-Finder-Serial-7788");
      await finderPage.getByLabel(/Item Photographs/i).setInputFiles({
        name: "watch.png",
        mimeType: "image/png",
        buffer: TINY_PNG,
      });
      await expect(finderPage.getByAltText("Preview 1")).toBeVisible();
      await finderPage.getByRole("button", { name: "Submit Report" }).click();

      await expect(finderPage).toHaveURL(/\/reports\/[0-9a-f-]+$/);
      const foundReportUrl = finderPage.url();
      const foundReportId = foundReportUrl.split("/").pop()!;
      await expect(finderPage.getByText("Private-Finder-Serial-7788")).toBeVisible();

      // Edit FOUND report
      await finderPage.getByRole("button", { name: "Edit Report" }).click();
      await finderPage.getByLabel("Color").fill("Silver");
      await finderPage.getByRole("button", { name: "Save Changes" }).click();
      await expect(finderPage.getByText("Silver", { exact: true })).toBeVisible();

      // 4. Claimant logs in, creates a LOST report, browses Explorer, verifies privacy
      await loginViaUi(claimantPage, claimantEmail, PASSWORD);
      await claimantPage.goto("/reports/new");
      await claimantPage.getByRole("button", { name: "I Lost an Item" }).click();
      const lostTitle = `QA Lost Watch ${runId}`;
      await claimantPage.getByLabel("Item Title").fill(lostTitle);
      await claimantPage
        .getByLabel("Public Description")
        .fill("Lost my silver watch near the library yesterday.");
      await claimantPage.getByLabel("Approximate Location").fill("Main Library");
      await claimantPage.getByRole("button", { name: "Submit Report" }).click();
      await expect(claimantPage).toHaveURL(/\/reports\/[0-9a-f-]+$/);

      // Search in Explorer & refresh with query params
      await claimantPage.goto("/reports");
      await claimantPage.getByLabel("Search").fill(foundTitle);
      await expect(claimantPage.getByText(foundTitle)).toBeVisible();
      await claimantPage.reload();
      await expect(claimantPage.getByText(foundTitle)).toBeVisible();

      // Open FOUND detail as claimant -> private finder identifiers hidden, Claim button visible
      await claimantPage.getByRole("link", { name: foundTitle }).first().click();
      await expect(claimantPage.getByText("Private-Finder-Serial-7788")).not.toBeVisible();
      await claimantPage.getByRole("link", { name: "Claim This Item" }).click();

      // 5. Claimant submits claim with linked LOST report + private evidence
      await claimantPage
        .getByLabel("Ownership Explanation")
        .fill("I left my watch on the 2nd floor study table.");
      await claimantPage
        .getByLabel("Private Identifying Details")
        .fill("Engraved QA-OWNER-MARK on clasp");
      await claimantPage.getByLabel(/Link Existing LOST Report/i).selectOption({ index: 1 });
      await claimantPage.getByLabel(/Private Evidence Photographs/i).setInputFiles({
        name: "evidence.png",
        mimeType: "image/png",
        buffer: TINY_PNG,
      });
      await claimantPage.getByRole("button", { name: "Submit Ownership Claim" }).click();
      await expect(claimantPage).toHaveURL(/\/claims\/[0-9a-f-]+$/);
      const claimantClaimUrl = claimantPage.url();
      await expect(claimantPage.getByText("Engraved QA-OWNER-MARK on clasp")).toBeVisible();

      // Competitor submits a competing claim, and tries to access claimant's claim -> denied
      await competitorPage.goto(claimantClaimUrl);
      await expect(competitorPage.getByRole("alert")).toHaveText(/permission/i);

      await competitorPage.goto(`/reports/${foundReportId}/claim`);
      await competitorPage
        .getByLabel("Ownership Explanation")
        .fill("Competing claim for testing approval resolution.");
      await competitorPage
        .getByLabel("Private Identifying Details")
        .fill("Generic silver band");
      await competitorPage.getByRole("button", { name: "Submit Ownership Claim" }).click();
      await expect(competitorPage).toHaveURL(/\/claims\/[0-9a-f-]+$/);

      // 6. Finder reviews Claims Received & approves Claimant's claim
      await finderPage.goto("/claims/received");
      await expect(finderPage.getByText(foundTitle).first()).toBeVisible();
      await finderPage.goto(claimantClaimUrl);
      await expect(finderPage.getByText("Engraved QA-OWNER-MARK on clasp")).toBeVisible();

      await finderPage.getByLabel(/Private Reviewer Notes/i).fill("Clasp engraving verified.");
      await finderPage.getByRole("button", { name: "Approve Claim" }).click();
      await finderPage.getByRole("button", { name: "Confirm APPROVED" }).click();
      await expect(finderPage.getByText("APPROVED", { exact: true })).toBeVisible();
      await expect(finderPage.getByText("Claim Approved — Awaiting Physical Handover")).toBeVisible();

      // Verify FOUND report is Awaiting Handover (PENDING_RETURN), not CLOSED yet
      await finderPage.goto(foundReportUrl);
      await expect(finderPage.getByText("Awaiting Handover", { exact: true })).toBeVisible();

      await competitorPage.goto("/claims/mine");
      await expect(competitorPage.getByText("REJECTED", { exact: true })).toBeVisible();

      // Phase 7: Two-party handover confirmation completes return and closes FOUND report
      await finderPage.goto(claimantClaimUrl);
      await finderPage.getByRole("link", { name: "Manage Handover" }).click();
      await expect(finderPage).toHaveURL(/\/handovers\/[0-9a-f-]+$/);
      await finderPage.getByRole("button", { name: "Confirm Item Handed Over" }).click();
      await finderPage.getByRole("button", { name: "Yes, Confirm" }).click();
      await expect(finderPage.getByText("CONFIRMED", { exact: true })).toBeVisible();

      await claimantPage.goto("/handovers");
      await expect(claimantPage.getByText("Item Handover Center")).toBeVisible();
      await claimantPage.getByRole("link", { name: "Confirm Handover" }).first().click();
      await claimantPage.getByRole("button", { name: "Confirm Item Received" }).click();
      await claimantPage.getByRole("button", { name: "Yes, Confirm" }).click();
      await expect(claimantPage.getByText("RESOLVED", { exact: true })).toBeVisible();

      await finderPage.goto(foundReportUrl);
      await expect(finderPage.getByText("CLOSED", { exact: true })).toBeVisible();

      // Verify Claimant's My Reports can delete their own LOST report
      await claimantPage.goto("/reports/mine");
      await expect(claimantPage.getByText(lostTitle)).toBeVisible();
      await claimantPage.getByRole("button", { name: "Delete" }).first().click();
      await claimantPage.getByRole("button", { name: "Confirm Delete" }).first().click();
      await expect(claimantPage.getByText(lostTitle)).not.toBeVisible();

      // 7. Phase 5: Hybrid AI Matching workflow (FOUND wallet + LOST wallet)
      const foundWalletTitle = `Black leather wallet with silver logo ${runId}`;
      const lostWalletTitle = `Black leather wallet ${runId}`;

      await finderPage.goto("/reports/new");
      await finderPage.getByRole("button", { name: "I Found an Item" }).click();
      await finderPage.getByLabel("Item Title").fill(foundWalletTitle);
      await finderPage.getByLabel("Public Description").fill(
        "Found a black leather wallet with a small silver logo near the central library entrance.",
      );
      await finderPage.getByLabel("Category").selectOption("WALLET_BAG");
      await finderPage.getByLabel(/Color/i).fill("Black");
      await finderPage.getByLabel("Incident Date").fill("2026-12-10");
      await finderPage.getByLabel("Approximate Location").fill("Central Library");
      await finderPage.getByRole("button", { name: "Submit Report" }).click();
      await expect(finderPage).toHaveURL(/\/reports\/[0-9a-f-]+$/);

      await claimantPage.goto("/reports/new");
      await claimantPage.getByRole("button", { name: "I Lost an Item" }).click();
      await claimantPage.getByLabel("Item Title").fill(lostWalletTitle);
      await claimantPage.getByLabel("Public Description").fill(
        "Lost my black leather wallet with a small silver logo near the library.",
      );
      await claimantPage.getByLabel("Category").selectOption("WALLET_BAG");
      await claimantPage.getByLabel(/Color/i).fill("Black");
      await claimantPage.getByLabel("Incident Date").fill("2026-12-10");
      await claimantPage.getByLabel("Approximate Location").fill("Central Library");
      await claimantPage.getByRole("button", { name: "Submit Report" }).click();
      await expect(claimantPage).toHaveURL(/\/reports\/[0-9a-f-]+$/);

      await expect(claimantPage.getByText("Potential AI Matches")).toBeVisible();
      await claimantPage.getByRole("button", { name: "Refresh Matches" }).click();
      await expect(claimantPage.getByText(foundWalletTitle)).toBeVisible({ timeout: 15000 });

      await claimantPage.getByRole("link", { name: "Matches", exact: true }).click();
      await expect(claimantPage).toHaveURL(/\/matches$/);
      await expect(claimantPage.getByRole("heading", { name: "AI Match Suggestions" })).toBeVisible();
      await expect(claimantPage.getByText(foundWalletTitle).first()).toBeVisible();

      await claimantPage.getByRole("link", { name: "Compare Match" }).first().click();
      await expect(claimantPage).toHaveURL(/\/matches\/[0-9a-f-]+$/);
      await expect(claimantPage.getByText("Side-by-Side Match Comparison")).toBeVisible();
      await expect(claimantPage.getByText("Why These Reports Matched")).toBeVisible();

      await claimantPage.getByRole("button", { name: "Dismiss Match" }).click();
      await expect(claimantPage.getByText("DISMISSED")).toBeVisible();

      // 8. Phase 6: Notifications Bell, Mark All Read, Mailpit Delivery & Preferences
      await finderPage.reload();
      await expect(finderPage.getByTestId("notif-unread-badge")).toBeVisible();
      await finderPage.getByRole("button", { name: /Notifications/i }).click();
      await expect(finderPage.getByText("New Ownership Claim Received").first()).toBeVisible();
      await finderPage.getByRole("button", { name: "Mark all read" }).click();
      await expect(finderPage.getByTestId("notif-unread-badge")).not.toBeVisible();

      // Verify Mailpit received claim-approved email without leaking private reviewer notes
      let approvedEmailText = "";
      for (let attempt = 0; attempt < 20; attempt++) {
        const listRes = await fetch(`${MAILPIT_URL}/messages?limit=30`);
        const listJson = (await listRes.json()) as {
          messages: Array<{ ID: string; Subject: string; To: Array<{ Address: string }> }>;
        };
        const emailMatch = listJson.messages.find(
          (m) =>
            m.To.some((t) => t.Address.toLowerCase() === claimantEmail.toLowerCase()) &&
            m.Subject.toLowerCase().includes("approved"),
        );
        if (emailMatch) {
          const detailJson = (await (
            await fetch(`${MAILPIT_URL}/message/${emailMatch.ID}`)
          ).json()) as { Text: string };
          approvedEmailText = detailJson.Text;
          break;
        }
        await new Promise((r) => setTimeout(r, 300));
      }
      expect(approvedEmailText).toContain("/claims/");
      expect(approvedEmailText).not.toContain("Clasp engraving verified.");

      // Verify Notification Preferences persistence on /profile
      await claimantPage.goto("/profile");
      const matchEmailCheckbox = claimantPage.getByRole("checkbox", {
        name: /Potential AI Match Emails/i,
      });
      await expect(matchEmailCheckbox).toBeChecked();
      await matchEmailCheckbox.uncheck();
      await claimantPage.getByRole("button", { name: "Save Notification Preferences" }).click();
      await expect(claimantPage.getByText("Notification preferences saved.")).toBeVisible();
      await claimantPage.reload();
      await expect(
        claimantPage.getByRole("checkbox", { name: /Potential AI Match Emails/i }),
      ).not.toBeChecked();

      // Verify API health endpoint directly
      const healthRes = await fetch(`${API_URL}/health`);
      expect(healthRes.status).toBe(200);
    } finally {
      await finderCtx.close();
      await claimantCtx.close();
      await competitorCtx.close();
    }
  });

  test("executes Phase 9 admin moderation, automatic detection, user suspension, analytics, and RBAC E2E", async ({
    browser,
  }) => {
    test.setTimeout(120_000);
    const adminEmail = `qa-admin-${runId}@lostloop-qa.local`;
    const targetEmail = `qa-target-${runId}@lostloop-qa.local`;

    const adminCtx = await browser.newContext();
    const targetCtx = await browser.newContext();
    const adminPage = await adminCtx.newPage();
    const targetPage = await targetCtx.newPage();

    try {
      await registerAndVerifyViaUi(adminPage, adminEmail, "QA Admin");
      await registerAndVerifyViaUi(targetPage, targetEmail, "QA Target User");

      // Promote adminEmail to ADMIN in DB
      execFileSync(
        "docker",
        [
          "exec",
          PG_CONTAINER,
          "psql",
          "-U",
          PG_USER,
          "-d",
          PG_DB,
          "-c",
          `UPDATE users SET role = 'ADMIN' WHERE email = '${adminEmail}';`,
        ],
        { stdio: "ignore" },
      );

      // 1. Target user submits a report containing a suspicious bait phrase -> automatic detection job runs
      await loginViaUi(targetPage, targetEmail, PASSWORD);
      await targetPage.goto("/reports/new");
      await targetPage.getByLabel("Item Title").fill(`QA Bait Item ${runId}`);
      await targetPage
        .getByLabel("Public Description")
        .fill("Found item, please send reward first via wire transfer.");
      await targetPage.getByLabel("Approximate Location").fill("North Quad");
      await targetPage.getByRole("button", { name: "Submit Report" }).click();
      await expect(targetPage).toHaveURL(/\/reports\/[0-9a-f-]+$/);

      // 2. Ordinary user cannot access /admin
      await targetPage.goto("/admin");
      await expect(targetPage.getByText(/Access Denied/i)).toBeVisible();

      // 3. Admin logs in, opens /admin, checks analytics & date filters
      await loginViaUi(adminPage, adminEmail, PASSWORD);
      await adminPage.goto("/admin");
      await expect(adminPage.getByText(/Admin Trust, Moderation & Analytics/i)).toBeVisible();
      await expect(adminPage.getByText(/UTC half-open interval/i)).toBeVisible();

      await adminPage.getByLabel("From Date").fill("2099-01-01");
      await adminPage.getByLabel("To Date").fill("2099-01-31");
      await adminPage.getByRole("button", { name: "Apply Range" }).click();
      await expect(adminPage.getByText(/No reports recorded in this range/i)).toBeVisible();

      // 4. Admin opens Suspicious Activity tab -> verifies automatic worker status & alert created by worker
      await adminPage.getByRole("button", { name: "Suspicious Activity" }).click();
      await expect(adminPage.getByText(/Auto-Detection Worker:/i)).toBeVisible({ timeout: 10_000 });
      await expect(adminPage.getByText(`QA Bait Item ${runId}`)).toBeVisible({ timeout: 15_000 });

      // Investigate / Dismiss the alert
      await adminPage.getByRole("button", { name: "Dismiss" }).first().click();
      await adminPage.getByLabel(/Reason \/ Investigation Notes/i).fill("E2E QA verified alert");
      await adminPage
        .locator("form")
        .filter({ hasText: "Reason / Investigation Notes" })
        .locator('button[type="submit"]')
        .click();
      await expect(adminPage.getByText(/Alert dismissed/i)).toBeVisible();

      // 5. Admin moderates the report (Hide -> absent from public /reports -> Restore)
      await adminPage.getByRole("button", { name: "Reports" }).click();
      await adminPage.getByPlaceholder(/Title, description, owner email/i).fill(`QA Bait Item ${runId}`);
      await adminPage.getByRole("button", { name: "Search" }).click();
      await expect(adminPage.getByText(`QA Bait Item ${runId}`)).toBeVisible();
      await adminPage.getByRole("button", { name: /^Hide$/i }).first().click();
      await adminPage.getByLabel(/Reason \/ Investigation Notes/i).fill("E2E QA hide test");
      await adminPage
        .locator("form")
        .filter({ hasText: "Reason / Investigation Notes" })
        .locator('button[type="submit"]')
        .click();
      await expect(adminPage.getByText(/hidden\./i)).toBeVisible();

      // Public explorer must not show hidden report
      await targetPage.goto(`/reports?q=${encodeURIComponent(`QA Bait Item ${runId}`)}`);
      await expect(targetPage.getByText(`QA Bait Item ${runId}`)).toHaveCount(0);

      // 6. Admin suspends and reinstates target user
      await adminPage.getByRole("button", { name: "Users" }).click();
      await adminPage.getByPlaceholder(/Email or name/i).fill(targetEmail);
      await expect(adminPage.getByText(targetEmail)).toBeVisible();
      await adminPage.getByRole("button", { name: /^Suspend$/i }).first().click();
      await adminPage.getByLabel(/Reason \/ Investigation Notes/i).fill("E2E QA suspension test");
      await adminPage
        .locator("form")
        .filter({ hasText: "Reason / Investigation Notes" })
        .locator('button[type="submit"]')
        .click();
      await expect(adminPage.getByText(/suspended\./i)).toBeVisible();

      // Verify suspended user cannot sign in, then expire temporary suspension in DB and verify fresh login works
      await targetPage.goto("/login");
      await targetPage.getByLabel("Email Address").fill(targetEmail);
      await targetPage.getByLabel("Password").fill(PASSWORD);
      await targetPage.getByRole("button", { name: "Sign In" }).click();
      await expect(targetPage.getByText(/This account is suspended/i)).toBeVisible();

      execFileSync(
        "docker",
        [
          "exec",
          PG_CONTAINER,
          "psql",
          "-U",
          PG_USER,
          "-d",
          PG_DB,
          "-c",
          `UPDATE users SET suspended_until = NOW() - INTERVAL '1 minute' WHERE email = '${targetEmail}';`,
        ],
        { stdio: "ignore" },
      );

      await targetPage.getByRole("button", { name: "Sign In" }).click();
      await expect(targetPage).toHaveURL(/\/profile$/);

      await adminPage.getByRole("button", { name: /^Reinstate$/i }).first().click();
      await adminPage
        .getByLabel(/Reason \/ Investigation Notes/i)
        .fill(`E2E QA reinstate test ${runId}`);
      await adminPage
        .locator("form")
        .filter({ hasText: "Reason / Investigation Notes" })
        .locator('button[type="submit"]')
        .click();
      await expect(adminPage.getByText(/reinstated\./i)).toBeVisible();

      // 7. Audit History records all actions
      await adminPage.getByRole("button", { name: "Audit History" }).click();
      await expect(adminPage.getByText(new RegExp(`E2E QA reinstate test ${runId}`, "i"))).toBeVisible();
    } finally {
      await adminCtx.close();
      await targetCtx.close();
    }
  });
});
