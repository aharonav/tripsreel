import { Page, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const FIXTURES = join(__dirname, "fixtures");

/**
 * The zip <input> of whichever start UI is actually VISIBLE.
 *
 * Both start screens are always in the DOM — MobileStart first, then the desktop landing — and CSS
 * shows exactly one per breakpoint. Taking `.first()` therefore hands you the PHONE input even in a
 * desktop viewport, so files land on a hidden component and its error renders where nobody can see
 * it. Scope to the visible container instead.
 */
export async function zipInput(page: Page) {
  const desktop = page.locator(".desktop-landing");
  const onDesktop = await desktop.isVisible().catch(() => false);
  // `.desktop-landing` (LandingDropzone) is ALWAYS in the DOM — it's hidden by a max-width media
  // query, not conditionally rendered — so on mobile it is never the right scope even though it's
  // present. Scope explicitly by viewport rather than "does a zip input exist anywhere yet": that
  // check passed on LandingDropzone's hidden one and silently tested the wrong component (its
  // error text renders inside the CSS-hidden container, so `expect(...).toBeVisible()` failed).
  const scope = onDesktop ? desktop : page.locator(".mobile-start");
  // PHOTOS ARE THE DEFAULT PATH on BOTH surfaces — LandingDropzone's own zip input mounts only once
  // its chat tab is chosen too, the same as MobileStart's. Scoped: the other surface has the same
  // "WhatsApp chat" label (and, off-viewport, the same input), so an unscoped click or lookup can
  // silently resolve to the wrong one's CSS-hidden copy.
  await scope.getByTestId("chat-export-link").click();   // the chat export is a link now, not a tab
  const zip = scope.locator('input[type="file"][accept*="zip"]').first();
  await expect(zip).toHaveCount(1, { timeout: 10_000 });
  return zip;
}

/** The reel created once in global-setup and shared by every editor spec. */
export function sharedJobId(): string {
  return readFileSync(join(__dirname, ".job"), "utf8").trim();
}

/** Open the REEL screen — where a finished reel now lands (watch + act). */
export async function openReel(page: Page, jobId = sharedJobId()) {
  await page.goto(`/create?job=${jobId}`);
  await expect(page.getByTestId("share")).toBeVisible({ timeout: 4 * 60_000 });
}

/** Open the editor: land on the reel, then tap Edit. */
export async function openEditor(page: Page, jobId = sharedJobId()) {
  await openReel(page, jobId);
  await page.getByTestId("edit").click();
  await expectEditor(page);
}

/**
 * The editor is up once the toolbar is present and the preview <video> has a real source.
 *
 * The timeout is deliberately generous. A healthy plan is ~40s, but when Gemini Pro times out the
 * run falls back to Flash and then to the heuristic — measured at 130s for the plan stage alone,
 * plus the render. A tight bound here would fail on a reel that was, in fact, produced correctly.
 */
export async function expectEditor(page: Page, timeout = 4 * 60_000) {
  await expect(page.getByTestId("tool-shots")).toBeVisible({ timeout });
  await expect(page.locator("video[src]").first()).toBeVisible({ timeout: 60_000 });
}

/** Open one of the bottom-sheet tools. */
/**
 * Open one of the editor's four tools (the design canvas's toolbar: ▦ Shots · ★ Highlight ·
 * ♪ Music · ✎ Title). SHOTS is not a sheet — it opens the full-screen picker, which is also where
 * length, the budget and Add photos live now.
 */
export async function openTool(page: Page, tool: "Music" | "Shots" | "Highlight" | "Zoom" | "Title") {
  // Target by testid, not label — testids are stable, the labels are the design's.
  const id = { Music: "tool-music", Shots: "tool-shots", Highlight: "tool-highlight", Zoom: "tool-zoom", Title: "tool-title" }[tool];
  await page.getByTestId(id).click();
  if (tool === "Shots") {
    await expect(page.getByTestId("shots-picker")).toBeVisible();
    // The picker opens immediately and its tiles arrive from the grid fetch — wait for them, or a
    // spec counts zero shots and fails for a reason that has nothing to do with what it asserts.
    await expect(page.getByTestId("shot-tile").first()).toBeVisible({ timeout: 60_000 });
    return;
  }
  const title = { Music: "Soundtrack", Highlight: "Highlights", Zoom: "Zoom in", Title: "Title & outro" }[tool];
  await expect(page.getByText(title, { exact: true }).first()).toBeVisible();
}

/** Close the open sheet (the ✕ in its header). */
export async function closeSheet(page: Page) {
  await page.getByText("✕").click();
}

/**
 * The honest "the cut actually changed" signal: the <video> src — swapped only when a re-roll's
 * fresh render lands.
 */
export async function currentPreviewSrc(page: Page): Promise<string> {
  // The rendered mp4 only — while a re-roll's cut plays live, the <video> is unmounted.
  const v = page.locator('[data-testid="reel-preview"] video').first();
  return (await v.count()) ? (await v.getAttribute("src")) ?? "" : "";
}

/**
 * Click Re-roll and wait for the fresh render. The editor NEVER leaves the screen: the old cut
 * keeps playing under an "Updating your cut…" pill until the re-cut + re-render lands and the
 * <video> swaps in place (~1-2 min).
 */
export async function rerollAndWait(page: Page, before: string, opts: { live?: boolean } = {}) {
  await expect(page.getByText(/Update the reel/)).toBeVisible();
  await page.getByText(/Update the reel/).click();
  await expect(page.getByTestId("updating-pill")).toBeVisible({ timeout: 15_000 });
  // The whole point: we STAY in the editor while it updates.
  await expect(page.getByTestId("tool-shots")).toBeVisible();
  // THE NEW CUT PLAYS LIVE long before the mp4 lands — the editor swaps the old video for the
  // engine's player as soon as select.ts has written the cut.
  if (opts.live) await expect(page.getByTestId("live-film")).toBeVisible({ timeout: 120_000 });
  await expect
    .poll(async () => (await currentPreviewSrc(page)) || before, { timeout: 5 * 60_000, intervals: [3000], message: "preview never swapped after re-roll" })
    .not.toBe(before);
  await expect(page.getByTestId("updating-pill")).toHaveCount(0, { timeout: 30_000 });
}

/** Is the Re-roll button armed (i.e. does the editor think there are unsaved changes)? */
export async function isDirty(page: Page): Promise<boolean> {
  return page.getByText(/Update the reel/).isVisible().catch(() => false);
}
