import { test, expect } from "@playwright/test";
import { openReel, openEditor, openTool, expectEditor, isDirty, sharedJobId } from "./helpers";

// "Back and forth" stability: the screen lives in the URL (?s=…) and every pending edit is
// persisted per job — so the phone's back gesture, a refresh, or an Android tab discard always
// lands the user back on their LAST EDIT, never on a reset flow.

test.describe.configure({ mode: "serial" });

test.describe("navigation stability", () => {
  test("the URL carries the screen; back returns from the editor to the reel", async ({ page }) => {
    // A finished reel LANDS on the reel screen — watch and act — with the editor one tap in.
    await openReel(page);
    await expect(page).toHaveURL(/s=reel/);

    await page.getByTestId("edit").click();          // reel → edit (pushes a history entry)
    await expect(page).toHaveURL(/s=edit/);
    await expectEditor(page);

    await page.goBack();                              // …and the system back returns to the reel
    await expect(page).toHaveURL(/s=reel/);
    await expect(page.getByTestId("share")).toBeVisible();
  });

  test("old links still land: ?s=export and ?s=editor are aliases", async ({ page }) => {
    // The purchase email, bookmarks and any link shared before the flow changed must not 404 or
    // dump the user on the wrong screen.
    await page.goto(`/create?job=${sharedJobId()}&s=export`);
    await expect(page.getByTestId("share")).toBeVisible({ timeout: 60_000 });
    await page.goto(`/create?job=${sharedJobId()}&s=editor`);
    await expectEditor(page);
  });

  test("leaving to the home page is not a one-way door — Continue your reel brings you back", async ({ page }) => {
    await openEditor(page);
    await page.goto("/");
    // Both start screens (mobile + desktop) are in the DOM; CSS shows one per breakpoint.
    const chip = page.locator('[data-testid="resume-reel"]:visible').first();
    await expect(chip).toBeVisible();
    // It's a thumbnail on mobile (no text at all — that's the point) and a quiet text link on
    // desktop, so assert on where it GOES, not on wording.
    await expect(chip).toHaveAttribute("href", "/reels");
    await chip.click();
    await page.waitForLoadState("domcontentloaded");
    await expect(page).toHaveURL(/\/reels|job=/);
  });

  test("pending edits survive a reload (Android tab discard)", async ({ page }) => {
    await openEditor(page);

    // Make three kinds of unapplied edits: length, a tile toggled OFF, and the closing line.
    await openTool(page, "Shots");                          // the picker IS the shots tool now
    // A length that ISN'T the reel's current one (the editor now shows the real length — earlier
    // specs may have re-rolled the shared reel to 60s).
    const lenNow = await page.getByTestId("len-shots-90").evaluate((el) => getComputedStyle(el).color) === "rgb(92, 230, 192)" ? 90
      : await page.getByTestId("len-shots-60").evaluate((el) => getComputedStyle(el).color) === "rgb(92, 230, 192)" ? 60 : 30;
    const lenNew = lenNow === 60 ? 90 : 60;
    await page.getByTestId(`len-shots-${lenNew}`).click();
    // A real shot, never a staged upload — toggling one of those OFF deletes it server-side.
    const onTile = page.locator('[data-testid="shot-tile"][data-selected="1"][data-staged="0"]').first();
    const toggledId = await onTile.getAttribute("data-media");
    await onTile.click();
    await page.getByTestId("shots-done").click();
    expect(await isDirty(page)).toBe(true);

    // The discard: a full reload. The editor must come back with the SAME edits still pending.
    await page.reload();
    await expectEditor(page);
    expect(await isDirty(page), "re-roll should still be armed after reload").toBe(true);
    await openTool(page, "Shots");
    await expect(page.getByTestId(`len-shots-${lenNew}`)).toHaveCSS("color", "rgb(92, 230, 192)");
    await expect(page.locator(`[data-testid="shot-tile"][data-media="${toggledId}"]`)).toHaveAttribute("data-selected", "0");

    // Clean up: restore the tile + the length so later specs see the shared job unchanged.
    await page.locator(`[data-testid="shot-tile"][data-media="${toggledId}"]`).click();
    await page.getByTestId(`len-shots-${lenNow}`).click();
    await page.getByTestId("shots-done").click();
    await page.evaluate((id) => { localStorage.removeItem(`tr-edit-${id}`); localStorage.removeItem(`tr-sel-${id}`); }, sharedJobId());
  });
});
