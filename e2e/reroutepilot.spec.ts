import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

const SCREENSHOT_DIR = path.resolve("docs/assets/screenshots/final-acceptance");

function ensureScreenshotDir() {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
}

function attachDiagnostics(page: Page) {
  const consoleErrors: string[] = [];
  const failedRequests: string[] = [];

  page.on("console", (msg) => {
    if (msg.type() === "error") {
      consoleErrors.push(msg.text());
    }
  });
  page.on("pageerror", (err) => {
    consoleErrors.push(`pageerror: ${err.message}`);
  });
  page.on("response", (res) => {
    if (res.status() >= 500 && !res.url().includes("INVALID_AWB_CHECK")) {
      failedRequests.push(`${res.status()} ${res.url()}`);
    }
  });

  return { consoleErrors, failedRequests };
}

async function assertNoHorizontalOverflow(page: Page, label: string) {
  const overflow = await page.evaluate(() => {
    return document.documentElement.scrollWidth > window.innerWidth + 2;
  });
  expect(overflow, `Horizontal overflow detected on ${label}`).toBe(false);
}

async function waitForOpsPageLoaded(page: Page) {
  await expect(
    page.locator('[role="status"]').filter({ hasText: /Loading|Calculating|Starting synthetic/i })
  ).toHaveCount(0, { timeout: 25_000 });
}

async function signInOps(page: Page, diag?: { consoleErrors: string[] }) {
  await page.goto("/ops");
  await expect(page.getByRole("heading", { name: "ReRoutePilot Operations" })).toBeVisible();
  await expect(page.getByText("Demo access code")).toBeVisible();
  await expect(page.getByText("12341234")).toBeVisible();

  // Empty code validation
  await page.getByRole("button", { name: "Sign in to Operations" }).click();
  await expect(
    page.getByText("Please enter the demo access code (12341234) to sign in.")
  ).toBeVisible();

  // Wrong code rejection
  await page.getByLabel("Access Code", { exact: true }).fill("00000000");
  await page.getByRole("button", { name: "Sign in to Operations" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  if (diag) {
    diag.consoleErrors = diag.consoleErrors.filter((m) => !m.includes("401 (Unauthorized)"));
  }

  // Valid demo access code 12341234
  await page.getByLabel("Access Code", { exact: true }).fill("12341234");
  await page.getByRole("button", { name: "Sign in to Operations" }).click();
  await expect(page.getByRole("heading", { name: "Operations Overview" })).toBeVisible();
}

test.describe("ReRoutePilot Live Application Examination", () => {
  test.beforeAll(() => {
    ensureScreenshotDir();
  });

  test("1. Landing Page (desktop + mobile), navigation, and 404 handling", async ({ page }) => {
    const diag = attachDiagnostics(page);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(
      page.getByRole("heading", { name: "Every failed delivery deserves a second chance." })
    ).toBeVisible();
    await assertNoHorizontalOverflow(page, "Landing Desktop");
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "01-landing-desktop.png"), fullPage: false });

    // Test mobile viewport & mobile menu
    await page.setViewportSize({ width: 390, height: 844 });
    await assertNoHorizontalOverflow(page, "Landing Mobile");
    await page.getByRole("button", { name: "Open menu" }).click();
    await expect(page.getByRole("navigation", { name: "Mobile navigation" })).toBeVisible();
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "01-landing-mobile.png"), fullPage: false });

    // Navigate via mobile Start Demo CTA
    await page.getByRole("navigation", { name: "Mobile navigation" }).getByRole("button", { name: "Start Demo" }).click();
    await expect(page).toHaveURL(/\/demo/);

    // Unknown route -> 404
    await page.goto("/non-existent-route-qa");
    await expect(page.getByRole("heading", { name: "404 — Page Not Found" })).toBeVisible();
    await page.getByRole("button", { name: "Return to ReRoutePilot Overview" }).click();
    await expect(page).toHaveURL(/\/$/);

    expect(diag.consoleErrors).toEqual([]);
    expect(diag.failedRequests).toEqual([]);
  });

  test("2. Guided Demo (/demo) 7-stage interactive journey, real backend messaging, reset, and persistence", async ({
    page,
  }) => {
    const diag = attachDiagnostics(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/demo");

    await expect(page.getByText("Stage 1 — NDR Detected")).toBeVisible();
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "02-demo-stage1-desktop.png") });

    // Stage 2
    await page.getByRole("button", { name: "Next Stage" }).click();
    await expect(page.getByText("Stage 2 — Recovery Activated")).toBeVisible();

    // Stage 3: Unified Customer Experience + realistic message
    await page.getByRole("button", { name: "Next Stage" }).click();
    await expect(page.getByText("Stage 3 — Customer Experience")).toBeVisible();

    const chatInput = page.getByLabel("Customer message");
    await chatInput.fill("I am not available today. Please deliver on Monday evening.");
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(page.getByText("I am not available today. Please deliver on Monday evening.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Confirm Reattempt" })).toBeVisible({
      timeout: 20_000,
    });

    // Continue in unified Full Chat View and verify context preservation
    await page.getByRole("link", { name: "Continue in Full Chat View" }).click();
    await expect(page).toHaveURL(/\/chat/);
    await expect(page.getByText("I am not available today. Please deliver on Monday evening.")).toBeVisible();
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "02-unified-chat-desktop.png") });
    await page.getByRole("button", { name: "Back to Shipment Journey" }).click();
    await expect(page).toHaveURL(/\/demo/);

    // Return to Stage 3 and confirm
    await page.getByRole("button", { name: /Customer experience/i }).click();
    await page.getByLabel("Customer message").fill("Yes, confirm.");
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(page.getByText("Yes, confirm.")).toBeVisible();
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "02-demo-stage3-chat.png") });

    // Stage 4: AI Intelligence & Policy Separation
    await page.getByRole("button", { name: /AI intelligence/i }).click();
    await expect(page.getByText("Stage 4 — AI Intelligence & Policy Separation")).toBeVisible();
    await expect(page.getByText("Deterministic Backend Validation")).toBeVisible();

    // Stage 5: Recovery Execution (Simulated TMS)
    await page.getByRole("button", { name: /Recovery execution/i }).click();
    await expect(page.getByText("Stage 5 — Recovery Execution")).toBeVisible();
    await expect(page.getByText("Simulated TMS operation").first()).toBeVisible();

    // Stage 6: Shipment Monitoring Timeline
    await page.getByRole("button", { name: /Shipment monitoring/i }).click();
    await expect(page.getByText("Stage 6 — Shipment Monitoring")).toBeVisible();

    // Stage 7: Business Outcome
    await page.getByRole("button", { name: /Business outcome/i }).click();
    await expect(page.getByText("Stage 7 — Business Outcome")).toBeVisible();

    // Reload persistence check (URL has #c=...&t=...)
    await page.reload();
    await expect(page.getByText("Stage 1 — NDR Detected")).toBeVisible({ timeout: 25_000 });

    // Reset button
    await page.getByRole("button", { name: "Reset" }).click();
    await expect(page.getByText("Stage 1 — NDR Detected")).toBeVisible();

    // Concurrent demo sessions check (verifies no Prisma customer unique constraint failures)
    const concurrentRes = await Promise.all(
      Array.from({ length: 5 }, () =>
        page.request.post("/api/chat/demo/sessions", {
          data: { scenario: "CUSTOMER_NOT_REACHABLE", language: "EN" },
        })
      )
    );
    const concurrentAwbs = new Set<string>();
    for (const r of concurrentRes) {
      expect(r.status()).toBe(201);
      const body = (await r.json()) as { data?: { view?: { shipment?: { awb?: string } } } };
      if (body.data?.view?.shipment?.awb) {
        concurrentAwbs.add(body.data.view.shipment.awb);
      }
    }
    expect(concurrentAwbs.size).toBe(5);

    expect(diag.consoleErrors).toEqual([]);
    expect(diag.failedRequests).toEqual([]);
  });

  test("3. Customer Playground (/playground) scenarios, simulation controls, and STOP", async ({
    page,
  }) => {
    const diag = attachDiagnostics(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/playground");

    await expect(page.getByRole("heading", { name: "Interactive Recovery & Policy Sandbox" })).toBeVisible();
    await expect(page.getByText("Decision Details")).toBeVisible();
    await expect(page.getByText("Active — Simulation Trained")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText("Active — Learning in Simulation")).toBeVisible({ timeout: 15_000 });
    await page.getByRole("button", { name: "Run Bandit Step" }).click();
    await expect(page.getByText("Selected:")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(/Updated:\s*Yes/i)).toBeVisible();
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "03-playground-desktop.png") });

    // Switch scenario to Address issue
    await page.getByLabel("Scenario").selectOption("ADDRESS_ISSUE");
    await expect(page.getByText(/Address Issue/i).first()).toBeVisible();

    // Toggle TMS failure simulation
    await page.getByLabel("TMS Failure Simulation").selectOption("TMS_FAILURE");

    // Send STOP opt-out
    const input = page.getByPlaceholder("Type a customer message...");
    await input.fill("STOP");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByText("STOP").first()).toBeVisible();

    expect(diag.consoleErrors).toEqual([]);
    expect(diag.failedRequests).toEqual([]);
  });

  test("4. Customer Chat (/chat) mobile experience, validation, and human takeover", async ({
    page,
  }) => {
    const diag = attachDiagnostics(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/chat");

    await page.getByRole("button", { name: /Start Sample Delivery Chat/i }).click();
    await expect(page.getByText(/Delivery Recovery/i).first()).toBeVisible();
    await assertNoHorizontalOverflow(page, "Customer Chat Mobile");

    // Empty submit button should be disabled
    const sendBtn = page.getByRole("button", { name: "Send message" });
    await expect(sendBtn).toBeDisabled();

    // Enter-key submission
    const input = page.getByLabel("Customer message");
    await input.fill("Can you deliver on Monday evening?");
    await expect(sendBtn).toBeEnabled();
    await input.press("Enter");
    await expect(page.getByText("Can you deliver on Monday evening?")).toBeVisible();

    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "04-customer-chat-mobile.png") });

    // Request human agent
    await page.getByRole("button", { name: "Talk to Agent" }).click();
    await expect(page.getByText(/delivery specialist has joined/i)).toBeVisible();

    // Verify no internal dev/token leakage in storage
    const storageCounts = await page.evaluate(() => ({
      local: window.localStorage.length,
      session: window.sessionStorage.length,
    }));
    expect(storageCounts.local).toBe(0);
    expect(storageCounts.session).toBe(0);

    expect(diag.consoleErrors).toEqual([]);
    expect(diag.failedRequests).toEqual([]);
  });

  test("5. Operations Console (/ops/*) — all 11 operations pages, search, filters, dialogs, settings, and responsive", async ({
    page,
  }) => {
    const diag = attachDiagnostics(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInOps(page, diag);

    // /ops Overview -> scroll down -> navigate to NDR Queue -> verify scroll resets to top
    await waitForOpsPageLoaded(page);
    await expect(page.getByText("Open NDRs")).toBeVisible();
    await assertNoHorizontalOverflow(page, "Ops Overview");
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "05-ops-overview-desktop.png") });
    await page.evaluate(() => window.scrollTo(0, 400));

    // /ops/ndr
    await page.getByRole("link", { name: "NDR Queue" }).click();
    await expect(page.getByRole("heading", { name: "NDR Queue" })).toBeVisible();
    await waitForOpsPageLoaded(page);
    await expect.poll(async () => page.evaluate(() => window.scrollY)).toBeLessThan(5);
    await page.getByLabel("Filter by NDR reason").selectOption("CUSTOMER_NOT_REACHABLE");
    await waitForOpsPageLoaded(page);
    await page.getByLabel("Filter by NDR reason").selectOption("");
    await waitForOpsPageLoaded(page);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "06-ops-ndr-desktop.png") });

    // /ops/shipments -> scroll down -> navigate to Conversations -> verify scroll resets to top
    await page.getByRole("link", { name: "Shipments" }).click();
    await expect(page.getByRole("heading", { name: "Shipments" })).toBeVisible();
    await waitForOpsPageLoaded(page);
    await expect.poll(async () => page.evaluate(() => window.scrollY)).toBeLessThan(5);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "07-ops-shipments-desktop.png") });
    await page.evaluate(() => window.scrollTo(0, 400));

    const firstAwbCell = page.locator("tbody tr td:first-child").first();
    if ((await firstAwbCell.count()) > 0) {
      const awb = (await firstAwbCell.innerText()).trim();
      await firstAwbCell.click();
      await expect(page).toHaveURL(new RegExp(`/ops/shipments/${awb}`));
      await expect(page.getByRole("heading", { name: `Shipment ${awb}` })).toBeVisible();
      await waitForOpsPageLoaded(page);
      await page.screenshot({ path: path.join(SCREENSHOT_DIR, "08-ops-shipment-detail.png") });

      // Test detail tabs
      await page.getByRole("button", { name: /Timeline/i }).click();
      await page.getByRole("button", { name: /TMS Operations/i }).click();
      await page.getByRole("button", { name: /Overview & NDRs/i }).click();
    }

    // /ops/conversations
    await page.getByRole("link", { name: "Conversations" }).click();
    await expect(page.getByRole("heading", { name: "Conversations", level: 1 })).toBeVisible();
    await expect(page.getByRole("heading", { name: /^Messages — / })).toBeVisible({ timeout: 15_000 });
    await waitForOpsPageLoaded(page);
    await expect.poll(async () => page.evaluate(() => window.scrollY)).toBeLessThan(5);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "09-ops-conversations-desktop.png") });

    // /ops/takeovers
    await page.getByRole("link", { name: "Human Takeovers" }).click();
    await expect(page.getByRole("heading", { name: "Human Takeovers" })).toBeVisible();
    await waitForOpsPageLoaded(page);
    await expect.poll(async () => page.evaluate(() => window.scrollY)).toBeLessThan(5);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "10-ops-takeovers-desktop.png") });

    // /ops/analytics (direct route) & session reload persistence
    await page.goto("/ops/analytics");
    await expect(page.getByRole("heading", { name: "Analytics" })).toBeVisible();
    await waitForOpsPageLoaded(page);
    await expect.poll(async () => page.evaluate(() => window.scrollY)).toBeLessThan(5);
    await expect(page.getByText("Total NDR Shipments")).toBeVisible();
    await page.reload();
    await waitForOpsPageLoaded(page);
    await expect(page.getByRole("heading", { name: "Analytics" })).toBeVisible();
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "12-ops-analytics-desktop.png") });

    // /ops/testing
    await page.getByRole("link", { name: "Testing Lab" }).click();
    await expect(page.getByRole("heading", { name: "Testing Lab" })).toBeVisible();
    await waitForOpsPageLoaded(page);
    await expect(page.getByText("Synthetic Evaluation History")).toBeVisible();
    await expect.poll(async () => page.evaluate(() => window.scrollY)).toBeLessThan(5);
    await expect(page.getByText("Controlled Testing Environment:")).toBeVisible();
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "13-ops-testing-desktop.png") });

    // /ops/settings
    await page.getByRole("link", { name: "Settings" }).click();
    await expect(page.getByRole("heading", { name: "Settings & Brand Configuration" })).toBeVisible();
    await waitForOpsPageLoaded(page);
    await expect(page.getByRole("heading", { name: /— Configuration$/i })).toBeVisible();
    await expect.poll(async () => page.evaluate(() => window.scrollY)).toBeLessThan(5);
    await expect(page.getByText("Operator Session")).toBeVisible();
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "14-ops-settings-desktop.png") });

    // Browser back / forward check with scroll reset
    await page.evaluate(() => window.scrollTo(0, 300));
    await page.goBack();
    await expect(page).toHaveURL(/\/ops\/testing/);
    await expect.poll(async () => page.evaluate(() => window.scrollY)).toBeLessThan(5);
    await page.goForward();
    await expect(page).toHaveURL(/\/ops\/settings/);
    await expect.poll(async () => page.evaluate(() => window.scrollY)).toBeLessThan(5);

    // /ops/shipments/undefined should render a clean Not Found state without 500 errors
    await page.evaluate(() => {
      window.history.pushState(null, "", "/ops/shipments/undefined");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await expect(page.getByText("Shipment undefined not found")).toBeVisible();
    await page.goBack();

    // Mobile Operations responsive check + mobile navigation scroll reset
    await page.setViewportSize({ width: 390, height: 844 });
    await assertNoHorizontalOverflow(page, "Ops Settings Mobile");
    await page.evaluate(() => window.scrollTo(0, 250));
    await page.getByRole("button", { name: "Open navigation menu" }).click();
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "15-ops-mobile-drawer.png") });
    await page.getByRole("link", { name: "Overview" }).click();
    await expect(page.getByText("Open NDRs")).toBeVisible();
    await expect.poll(async () => page.evaluate(() => window.scrollY)).toBeLessThan(5);

    // Deliberate Sign Out returns to login view
    await page.getByRole("button", { name: "Sign Out" }).click();
    await expect(page.getByRole("heading", { name: "ReRoutePilot Operations" })).toBeVisible();

    expect(diag.consoleErrors).toEqual([]);
    expect(diag.failedRequests).toEqual([]);
  });
});
