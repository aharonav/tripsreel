import { test, expect } from "@playwright/test";
import { openReel } from "./helpers";

// The export path, stopping AT the paywall. Nothing here completes a purchase: Gumroad is a real
// merchant and a test that pays is a test that charges someone.

test.describe("export", () => {
  test("the download states what you get", async ({ page }) => {
    await openReel(page);
    // Either the unlock (unpaid) or the download (paid) — both must name the quality/price, so a
    // user never taps a money button without knowing what lands on their phone.
    await expect(page.getByTestId("unlock").or(page.getByTestId("download"))).toBeVisible();
    await expect(page.getByText(/\$|1080p|4K/).first()).toBeVisible();
  });

  test("unlocking is one deliberate action on the reel, and charges nothing to reach", async ({ page }) => {
    await openReel(page);
    // The money action lives ON the reel now — there is no separate export page to navigate to.
    const action = page.getByTestId("unlock").or(page.getByTestId("download"));
    await expect(action).toBeVisible({ timeout: 30_000 });
    // Sharing and editing stay available either way — the reel is never a dead end.
    await expect(page.getByTestId("share")).toBeVisible();
    await expect(page.getByTestId("edit")).toBeVisible();
  });

  test("the reel is watchable for free, before paying anything", async ({ page }) => {
    await openReel(page);
    await expect(page.locator("video[src]").first()).toBeVisible();
  });
});
