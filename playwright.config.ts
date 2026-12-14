import { defineConfig, devices } from "@playwright/test";

// ─────────────────────────────────────────────────────────────────────────────
// E2E against the RUNNING STACK. There is no staging environment on this box — web:3000,
// api:8000 and the ARQ worker are the live services, so these tests create real jobs, spend real
// Gemini credits and write to the production DB and R2. That shapes the whole design:
//
//   • ONE job is created per run (global-setup) and SHARED by every editor test. A job costs ~60s
//     and a Gemini call; making one per test would be slow and expensive for no extra coverage.
//   • Tests are SERIAL by default. They mutate that shared job (re-roll, change length), so running
//     them in parallel would have them fight each other.
//   • Nothing here completes a payment. The export test stops at the paywall.
//
// Run:  npx playwright test                    (fast suite, shared job)
//       npx playwright test --grep @slow       (adds the full UI-upload journey)
// ─────────────────────────────────────────────────────────────────────────────

export default defineConfig({
  testDir: "./e2e",
  globalSetup: "./e2e/global-setup.ts",
  // A reel takes ~60s to generate and ~40s to re-render; the defaults are far too tight.
  timeout: 5 * 60_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,          // a retry would re-run a real pipeline; fail loudly instead
  reporter: [["list"], ["html", { outputFolder: "e2e/report", open: "never" }]],
  use: {
    // The PUBLIC origin by default, not 127.0.0.1:3000. Browser→R2 uploads are cross-origin, and
    // the bucket's CORS allows only https://tripsreel.com — from localhost every upload preflight
    // comes back 403, so the add-photos and zip flows would fail for a reason that has nothing to do
    // with the app. Point E2E_BASE_URL at localhost only for tests that never upload.
    baseURL: process.env.E2E_BASE_URL || "https://tripsreel.com",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
    actionTimeout: 20_000,
  },
  projects: [
    // The product is phone-first (9:16 reels, immersive full-screen editor), so the honest
    // default viewport is a phone. Desktop covers the landing/dropzone path.
    { name: "mobile", use: { ...devices["iPhone 13"] } },
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 900 } } },
  ],
});
