import { test, expect, devices } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FIXTURES } from "./helpers";

// ANDROID: WHATSAPP PHOTOS MUST BE FINDABLE. The main button opens Google's photo picker, whose
// Collections tab has the WhatsApp folder — the hint under the button says so before the tap. Chromium-only, with an Android phone's UA + viewport.
const { defaultBrowserType: _b, ...pixel } = devices["Pixel 7"];

test.describe("Android: finding WhatsApp photos", () => {
  test.use(pixel);
  test.beforeEach(() => { test.skip(test.info().project.name !== "desktop", "Chromium-only; runs once"); });

  test("one photos button, and the hint says where WhatsApp photos are in the picker", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByTestId("pick-photos")).toHaveText(/Add trip photos/);
    await expect(page.getByTestId("pick-photos").locator("input")).toHaveAttribute("accept", "image/*");
    await expect(page.getByTestId("whatsapp-hint")).toContainText("Collections → WhatsApp");
    await expect(page.getByTestId("whatsapp-hint")).toContainText("Files → Images → WhatsApp Images");

    await page.getByTestId("pick-photos").locator("input").setInputFiles(
      [1, 2].map((n) => join(FIXTURES, "add-photos", `my-photo-${n}.jpg`)));
    await expect(page).toHaveURL(/\/create\?job=/, { timeout: 60_000 });
  });

  test("a Hebrew phone gets the Hebrew menu names alongside", async ({ browser }) => {
    const ctx = await browser.newContext({ ...pixel, locale: "he-IL" });
    const page = await ctx.newPage();
    await page.goto("/");
    await expect(page.getByTestId("whatsapp-hint")).toContainText("אוספים");
    await expect(page.getByTestId("whatsapp-hint")).toContainText("קבצים");
    await ctx.close();
  });

  test("photos shared from WhatsApp land as a new reel in the shot picker", async ({ page, request }) => {
    const pic = (n: number) => ({ name: `IMG-20260801-WA00${n}.jpg`, mimeType: "image/jpeg", buffer: readFileSync(join(FIXTURES, "add-photos", `my-photo-${n}.jpg`)) });
    // What the installed app's share target receives from Android's share sheet.
    const res = await request.post("/share-target", {
      multipart: { file: pic(1) }, maxRedirects: 0,
    });
    expect(res.status()).toBe(303);
    const loc = res.headers()["location"];
    expect(loc).toMatch(/^\/create\?job=[0-9a-f]{32}&from=share$/);

    await page.goto(loc);
    await expect(page.getByTestId("shot-tile").first()).toBeVisible({ timeout: 3 * 60_000 });
    // …and it's in this phone's reels list, though the server (not this page) created it.
    const jobId = /job=([0-9a-f]{32})/.exec(loc)![1];
    expect(await page.evaluate(() => localStorage.getItem("tr-reels"))).toContain(jobId);
  });
});
