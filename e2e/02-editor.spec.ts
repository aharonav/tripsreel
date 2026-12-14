import { test, expect } from "@playwright/test";
import { join } from "node:path";
import { FIXTURES, openEditor, openTool, currentPreviewSrc, rerollAndWait } from "./helpers";

// Every knob the editor exposes, against the shared reel. These run SERIALLY and mutate that one
// job — which is also how a real user behaves, so the ordering is realistic rather than a limitation.

test.describe.configure({ mode: "serial" });

test.describe("editor", () => {
  test.beforeEach(async ({ page }) => { await openEditor(page); });

  test("the preview plays WITH SOUND by default, and mute is remembered", async ({ page }) => {
    // A beat-synced cut can't be judged silently, so we ask for sound rather than waiting for a
    // tap. (Where a browser refuses unmuted autoplay we fall back to muted + a "Tap for sound"
    // nudge — see useReelSound; this harness permits autoplay, so here it must actually be on.)
    const video = page.locator('[data-testid="reel-preview"] video');   // the one video on the canvas (no blurred twin any more)
    await expect(video).toHaveJSProperty("muted", false);
    await expect(video).toHaveJSProperty("paused", false);

    // Muting is a deliberate choice, so it outlives the page — every later reel opens silent too.
    await page.getByLabel("Mute soundtrack").click();
    await expect(video).toHaveJSProperty("muted", true);
    await page.reload();
    await expect(page.locator('[data-testid="reel-preview"] video')).toHaveJSProperty("muted", true);
    // …and nobody who chose silence gets nagged to turn it back on.
    await expect(page.getByText("Tap for sound")).toHaveCount(0);

    await page.getByLabel("Unmute soundtrack").click();
    await expect(page.locator('[data-testid="reel-preview"] video')).toHaveJSProperty("muted", false);
  });

  test("length and shot budget are one control", async ({ page }) => {
    await openTool(page, "Shots");
    // Each preset states what it actually buys, in shots — the relationship used to be invisible.
    await expect(page.getByTestId("len-shots-30")).toContainText("12 shots");
    await expect(page.getByTestId("len-shots-60")).toContainText("24 shots");
    await expect(page.getByTestId("len-shots-90")).toContainText("36 shots");

    // The live budget reflects the ACTUAL cut, which is the preset OR the user's own larger
    // selection — asserting a hard "24 shots" here would be wrong on a reel the user has added to.
    const budget = page.getByTestId("shot-budget");
    await page.getByTestId("len-shots-30").click();
    const short = await budget.textContent();
    await page.getByTestId("len-shots-90").click();
    const long = await budget.textContent();
    const shots = (t: string | null) => Number(/^(\d+)/.exec(t ?? "")?.[1] ?? 0);
    const secs = (t: string | null) => Number(/~(\d+)s/.exec(t ?? "")?.[1] ?? 0);
    expect(shots(long)).toBeGreaterThanOrEqual(shots(short));
    expect(secs(long)).toBeGreaterThanOrEqual(secs(short));
    expect(secs(long)).toBeLessThanOrEqual(90 + 30);          // never wildly past the cap
    await page.getByTestId("shots-done").click();
    await expect(page.getByText(/Update the reel/)).toBeVisible();   // and arms the re-roll
  });

  test("selecting past the preset lengthens the reel instead of refusing", async ({ page }) => {
    await openTool(page, "Shots");
    await page.getByTestId("len-shots-30").click();

    const budget = page.getByTestId("shot-budget");
    const before = await budget.textContent();
    // Turn ON several shots the AI left out — the old build hard-blocked once the cap was reached.
    const off = page.locator('[data-testid="shot-tile"][data-selected="0"]');
    const n = Math.min(4, await off.count());
    expect(n, "need some unselected shots to add").toBeGreaterThan(0);
    for (let i = 0; i < n; i++) await off.first().click();   // first() re-resolves as flags flip
    // Read the budget while the picker is still open — it lives IN the picker now, with the length
    // presets it belongs to, rather than in a sheet that outlived it.
    const after = await budget.textContent();
    expect(after).not.toBe(before);
    await page.getByTestId("shots-done").click();
    // Never a dead end: no "full, remove one first".
    await expect(page.getByText(/Full — drop one to swap/)).toHaveCount(0);
  });

  test("a soundtrack can be picked from the catalog", async ({ page }) => {
    await openTool(page, "Music");
    await page.getByText("From our list").click();
    // Rows render as "<Title>" over "<Style> · <bpm>" — assert on that shape, not the word "bpm".
    const rows = page.getByText(/^(Chill|Dance|Feel-good|Cinematic) · \d+$/);
    await expect(rows.first()).toBeVisible({ timeout: 30_000 });
    expect(await rows.count(), "catalog should offer several tracks").toBeGreaterThan(3);

    // Choosing one arms the re-roll — the track only takes effect on the next cut.
    await page.getByText("Chill Sunset").click();
    await expect(page.getByText(/Update the reel/)).toBeVisible();
  });

  test("your own track can be listened to before re-rolling", async ({ page }) => {
    await openTool(page, "Music");
    await page.getByText("Your own track", { exact: true }).click();
    await page.locator('input[type="file"][accept*="audio"]').setInputFiles(join(FIXTURES, "own-song.mp3"));
    const listen = page.getByTestId("own-track-listen");
    await expect(listen).toBeVisible();
    await listen.click();
    await expect(listen).toHaveAttribute("aria-label", "Stop");
    await listen.click();
    await expect(listen).toHaveAttribute("aria-label", "Listen to your track");
  });

  test("opening and closing titles are editable", async ({ page }) => {
    await openTool(page, "Title");
    const open = page.getByPlaceholder(/Paros|Boys/i);
    const close = page.getByPlaceholder(/next year again/i);
    await open.fill("The Boys' Trip");
    await close.fill("same time next year 🥂");
    await expect(open).toHaveValue("The Boys' Trip");
    await expect(close).toHaveValue("same time next year 🥂");
    await expect(page.getByText(/Update the reel/)).toBeVisible();
  });

  test("the number is the control: out → back to its place in time; tap the number to move it", async ({ page }) => {
    // Director mode. A tap takes a photo out (everything after renumbers) and puts it back where
    // it belongs IN TIME — the tile holds still, only the badges change. The number is a button:
    // "Move to #" and the TILE slides to that position (2026-10-31: "once the user picks the
    // number the image should be repositioned, and the scroll should move with the bar open").
    await openTool(page, "Shots");
    // Staged uploads (left on the shared job by the add-photos spec) are numbered too, so clear
    // them first — tapping one out deletes it server-side — and the numbers below start at 1.
    const stagedOn = page.locator('[data-testid="shot-tile"][data-staged="1"][data-selected="1"]');
    for (let i = 0; i < 10 && (await stagedOn.count()); i++) { await stagedOn.first().click(); await page.waitForTimeout(500); }
    const chosen = page.locator('[data-testid="shot-tile"][data-selected="1"][data-staged="0"]');
    const total = await chosen.count();
    const first = chosen.nth(0);
    const id = await first.getAttribute("data-media");
    const time = (await first.getAttribute("data-time")) ?? "";
    const others = (await chosen.evaluateAll((els) => els.map((e) => [e.getAttribute("data-media"), e.getAttribute("data-time") ?? ""])))
      .filter(([m]) => m !== id);
    const tile = page.locator(`[data-testid="shot-tile"][data-media="${id}"]`);
    const badge = tile.getByTestId("shot-number");
    await expect(badge).toHaveText("1");
    await first.click();                                   // out
    await expect(tile).toHaveAttribute("data-selected", "0");
    await expect(chosen.nth(0).getByTestId("shot-number")).toHaveText("1");    // the next shot is #1 now
    await tile.click();                                    // back in → right where it was
    await expect(tile).toHaveAttribute("data-selected", "1");
    await expect(badge).toHaveText("1");
    // Out, then a reload (the memory of "where it was" is gone, the pending edit is not): back in
    // lands at its place in TIME — after as many chosen photos as were taken before it.
    if (time && others.every(([, t]) => t)) {
      await tile.click();
      await expect(tile).toHaveAttribute("data-selected", "0");
      await page.getByTestId("shots-done").click();
      await page.reload();
      await openTool(page, "Shots");
      await expect(tile).toHaveAttribute("data-selected", "0");
      await tile.click();
      const expected = 1 + others.filter(([, t]) => t <= time).length;
      await expect(badge).toHaveText(String(expected));
    }
    // Move to #: the number opens the bar; Last and 1 are two taps each — and the tile GOES there.
    await badge.click();
    await expect(page.getByTestId("move-sheet")).toBeVisible();
    await page.getByTestId("move-last").click();
    await expect(badge).toHaveText(String(total));
    await expect(chosen.nth(total - 1)).toHaveAttribute("data-media", id!);   // slid to the end
    await badge.click();
    await page.locator('[data-testid="move-to"][data-n="1"]').click();
    await expect(badge).toHaveText("1");
    await expect(chosen.nth(0)).toHaveAttribute("data-media", id!);           // …and back to the front
    await expect(page.getByTestId("move-sheet")).toHaveCount(0);
    // The bar is not a modal: it covers the footer, not the grid, and a numbered photo tapped
    // while it is open is the destination — "take its place".
    await page.waitForTimeout(600);                        // let the slide + follow-scroll settle
    await page.getByTestId("shots-scroll").evaluate((el) => { el.scrollTop = 0; });
    await badge.click();
    const bar = (await page.getByTestId("move-sheet").boundingBox())!;
    const pick = (await page.getByTestId("shots-picker").boundingBox())!;
    expect(bar.height).toBeLessThan(pick.height / 2);                       // a bar, not a backdrop
    expect(bar.y + bar.height).toBeGreaterThan(pick.y + pick.height - 2);  // pinned to the bottom
    await chosen.nth(2).click();
    await expect(badge).toHaveText("3");
    await expect(chosen.nth(2)).toHaveAttribute("data-media", id!);
    await expect(page.getByTestId("move-sheet")).toHaveCount(0);
    await badge.click();
    await page.getByTestId("move-first").click();
    await expect(badge).toHaveText("1");
    await expect(chosen.nth(0)).toHaveAttribute("data-media", id!);
  });

  test("★ on a tile marks a highlight; several are allowed", async ({ page }) => {
    await openTool(page, "Shots");
    // Relative to whatever the shared job already has starred (a re-roll may have applied one).
    const starred = page.locator('[data-testid="shot-tile"][data-starred="1"]');
    const before = await starred.count();
    const unstarred = page.locator('[data-testid="shot-tile"][data-selected="1"][data-staged="0"][data-starred="0"]');
    const a = await unstarred.nth(0).getAttribute("data-media");
    const b = await unstarred.nth(1).getAttribute("data-media");
    for (const id of [a, b]) await page.locator(`[data-testid="shot-tile"][data-media="${id}"]`).getByTestId("shot-star").click();
    await expect(starred).toHaveCount(before + 2);
    await expect(page.getByTestId("shots-hint")).toHaveText(new RegExp(`${before + 2} highlights`));
    // Leave the shared job as found.
    for (const id of [a, b]) await page.locator(`[data-testid="shot-tile"][data-media="${id}"]`).getByTestId("shot-star").click();
    await expect(starred).toHaveCount(before);
  });

  test("★ Highlight tool stars several shots and names their positions", async ({ page }) => {
    await openTool(page, "Highlight");
    // Two shots that are NOT already starred (the shared job may carry one from a re-roll); the
    // status names every star by its position in the reel.
    const shots = page.getByTestId("highlight-shot");
    await expect(shots.first()).toBeVisible();              // the strip fills from the grid fetch
    const flags = await shots.evaluateAll((els) => els.map((e) => e.getAttribute("data-starred")));
    const picks = flags.map((f, i) => (f === "0" ? i : -1)).filter((i) => i >= 0).slice(0, 2);
    expect(picks, "need two unstarred shots").toHaveLength(2);
    for (const i of picks) await shots.nth(i).click();
    const status = page.getByTestId("highlight-status");
    await expect(status).toHaveText(/Highlights: shots /);
    for (const i of picks) await expect(status).toContainText(`#${i + 1}`);
    await expect(page.getByText(/Update the reel/)).toBeVisible();
    for (const i of picks) await shots.nth(i).click();     // leave the shared job as found
  });

  test("🔍 Zoom is its own tool: tap a shot, tap the subject", async ({ page }) => {
    await openTool(page, "Zoom");
    await page.getByTestId("zoom-shot").first().click();
    const img = page.getByTestId("zoom-focus-image");
    await expect(img).toBeVisible();
    await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth), { timeout: 15_000 }).toBeGreaterThan(0);
    await img.click({ position: { x: 20, y: 20 } });
    await page.getByTestId("zoom-focus-apply").click();
    await expect(page.getByTestId("zoom-status")).toHaveText(/1 shot zoomed in/);
    await expect(page.getByText(/Update the reel/)).toBeVisible();
  });

  test("adding photos stages them without auto-rerolling", async ({ page }) => {
    await openTool(page, "Shots");                         // Add photos lives in the picker now
    const add = page.locator('input[type="file"][accept*="image"]').first();
    await add.setInputFiles([1, 2, 3].map((i) => join(FIXTURES, "add-photos", `my-photo-${i}.jpg`)));
    // Staged, explicitly NOT applied — the auto-reroll was removed on purpose. On a job that
    // already carries these fixtures (the suite shares one reel), the pick is skipped instead —
    // also correct, and equally proof that nothing regenerated behind the user's back.
    await expect(
      page.getByTestId("staged-note").or(page.getByTestId("add-note")),
    ).toBeVisible({ timeout: 120_000 });
    await expect(page.getByTestId("making-strip")).toHaveCount(0);   // nothing regenerated behind the user's back
  });

  test("re-roll applies the edits and produces a new cut @slow", async ({ page }) => {
    await openTool(page, "Shots");
    await page.getByTestId("len-shots-60").click();
    // Move a shot: first → last. The strip must show THAT order the whole way through the re-roll,
    // not snap back to the previous cut's order while the new one is being made (2026-10-31).
    const chosen = page.locator('[data-testid="shot-tile"][data-selected="1"][data-staged="0"]');
    const total = await page.locator('[data-testid="shot-tile"][data-selected="1"]').count();   // staged uploads are numbered too
    const id = await chosen.nth(0).getAttribute("data-media");
    const tile = page.locator(`[data-testid="shot-tile"][data-media="${id}"]`);
    const badge = tile.getByTestId("shot-number");
    await badge.click();
    await page.getByTestId("move-last").click();
    await expect(badge).toHaveText(String(total));
    await page.getByTestId("shots-done").click();
    const before = await currentPreviewSrc(page);
    await page.getByText(/Update the reel/).click();
    await expect(page.getByTestId("updating-pill")).toBeVisible({ timeout: 15_000 });
    await openTool(page, "Shots");
    await expect(badge).toHaveText(String(total));            // still last, mid-re-roll
    await page.getByTestId("shots-done").click();
    await expect(page.getByTestId("live-film")).toBeVisible({ timeout: 120_000 });
    await expect
      .poll(async () => (await currentPreviewSrc(page)) || before, { timeout: 5 * 60_000, intervals: [3000], message: "preview never swapped after re-roll" })
      .not.toBe(before);
    await expect(page.getByTestId("updating-pill")).toHaveCount(0, { timeout: 30_000 });
    // …and the fresh grid agrees: the moved shot is last in the rendered order too.
    await openTool(page, "Shots");
    await expect(badge).toHaveText(String(total));
  });
});
