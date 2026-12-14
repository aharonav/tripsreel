import { test, expect } from "@playwright/test";
import { join } from "node:path";
import { readdirSync, readFileSync } from "node:fs";
import { FIXTURES, zipInput } from "./helpers";

// The front door: a real .zip through the real upload path, all the way to a watchable reel.
// Tagged @slow because it runs the whole pipeline (~60-120s and a Gemini call) — the rest of the
// suite reuses the job global-setup already made.

test.describe("upload → shots → music → reel @slow", () => {
  // ONE PROJECT, NOT TWO. This journey runs the whole pipeline — a Gemini call and a full render —
  // and the suite ran it once per project, so the two competed for the single box and the second
  // one timed out waiting on a queue rather than on a bug. The journey is device-agnostic (the
  // device-specific behaviour is covered by the editor and navigation specs), so run it where the
  // product lives: mobile.
  test("a WhatsApp export becomes a preview", async ({ page }) => {
    test.skip(test.info().project.name !== "mobile", "the full pipeline journey runs once, on mobile");
    // The whole journey on one clock: upload + ingest (~15s) + the wizard + a full pipeline run
    // (~2-3 min, longer when the box is also rendering something else). The default 5-minute test
    // timeout cut this off mid-render and reported it as "share never appeared".
    test.setTimeout(12 * 60_000);
    await page.goto("/");

    // The dropzone's <input type=file> is hidden behind a styled label, so set files directly.
    await (await zipInput(page)).setInputFiles(join(FIXTURES, "paros-small.zip"));

    // FIRST STOP IS THE PICKER, not a progress bar. Nothing expensive has run yet — this screen is
    // built from ingest alone, which is the whole point of the split: an upload that gets abandoned
    // here costs nothing, and every later AI call runs against choices the user actually made.
    await expect(page.getByTestId("shots-picker")).toBeVisible({ timeout: 3 * 60_000 });
    // The picker opens EMPTY and its shots arrive into it — that is the point of the split, so the
    // wait for the tiles is its own step with its own (generous) budget. Asserting the count on the
    // default 5s made this spec flaky: ingest takes ~10s on a cold cache.
    await expect(page.getByTestId("shot-tile").first()).toBeVisible({ timeout: 3 * 60_000 });
    // The count states the budget for the length chosen on the start screen (30s → 12 shots).
    await expect(page.getByTestId("shots-count")).toHaveText(/^\d+ \/ 12$/, { timeout: 30_000 });

    // Drop a shot — tapping a chosen tile takes it out — and the numbers follow the change.
    const n = Number(/^(\d+)/.exec((await page.getByTestId("shots-count").innerText()))![1]);
    await page.locator('[data-testid="shot-tile"][data-selected="1"]').first().click();
    await expect(page.getByTestId("shots-count")).toHaveText(new RegExp(`^${n - 1} / 12$`));

    // Then the soundtrack, then the ONE button that spends anything.
    await page.getByTestId("shots-done").click();
    await expect(page.getByTestId("music-step")).toBeVisible();
    await expect(page.getByTestId("track-row").first()).toBeVisible({ timeout: 30_000 });
    // FORCE THE RACE that stranded a real user (2026-10-31): the job poll that fires as the screen
    // switches to "reel" must answer `ingested` BEFORE the create has landed — hold the create so
    // it always does here. The page has to reach the reel regardless.
    await page.route(/\/api\/jobs\/[^/]+\/create$/, async (route) => {
      await new Promise((r) => setTimeout(r, 2000));
      await route.continue();
    });
    await page.getByTestId("create-reel").click();

    // Now the pipeline runs, and real progress with it — the stage list comes from the worker, not
    // a fake timer. All stages are in the DOM as a checklist, so match the first (strict mode).
    await expect(page.getByText(/Starting your reel|Putting your shots|Unpacking|Reading your chat|Recognizing|Cutting to the beat|Rendering/i).first())
      .toBeVisible({ timeout: 60_000 });

    // THE CUT PLAYS LIVE within seconds — the compiled film through the browser player — long
    // before the mp4 has rendered. This is the number that matters: time to first look.
    await expect(page.getByTestId("live-film")).toBeVisible({ timeout: 120_000 });

    // …and eventually the REEL screen: the film playing, with what to do next on top of it.
    // Generous: this waits on a real render, and the worker may have another job ahead of it.
    await expect(page.getByTestId("share")).toBeVisible({ timeout: 9 * 60_000 });
    await expect(page.locator("video[src]").first()).toBeVisible();
    await expect(page.getByTestId("edit")).toBeVisible();
  });
});

test.describe("your own song @slow", () => {
  // The Soundtrack step's "Your own track": pick a file, LISTEN to it (plays the local file, no round
  // trip), then create — and the reel must be cut to THAT song, not a catalog track. The fixture is a
  // 25s cut of a CC-BY catalog track standing in for "a song the user has the rights to".
  test("choose, listen, create → the reel plays your song", async ({ page }) => {
    test.skip(test.info().project.name !== "mobile", "the full pipeline journey runs once, on mobile");
    test.setTimeout(12 * 60_000);
    await page.goto("/");
    await (await zipInput(page)).setInputFiles(join(FIXTURES, "paros-small.zip"));
    await expect(page.getByTestId("shot-tile").first()).toBeVisible({ timeout: 3 * 60_000 });
    await page.getByTestId("shots-done").click();
    await expect(page.getByTestId("music-step")).toBeVisible();

    // ▶ previews a catalog track right here in the wizard (and ◼ stops it).
    await page.getByTestId("track-preview").first().click();
    await expect(page.getByTestId("track-preview").first()).toHaveAttribute("aria-label", "Stop");
    await page.getByTestId("track-preview").first().click();
    await expect(page.getByTestId("track-preview").first()).toHaveAttribute("aria-label", /^Preview /);

    await page.getByTestId("music-mode-own").click();
    await expect(page.getByTestId("create-reel")).toHaveText(/Choose a song first/);
    await page.getByTestId("own-track-input").setInputFiles(join(FIXTURES, "own-song.mp3"));
    await expect(page.getByText(/Ready — tap ▶ to listen/)).toBeVisible({ timeout: 60_000 });
    await page.getByTestId("own-track-listen").click();
    await expect(page.getByText(/Playing — tap to stop/)).toBeVisible();
    await page.getByTestId("own-track-listen").click();
    await expect(page.getByText(/Ready — tap ▶ to listen/)).toBeVisible();

    const jobId = new URL(page.url()).searchParams.get("job");
    await page.getByTestId("create-reel").click();
    await expect(page.getByTestId("share")).toBeVisible({ timeout: 9 * 60_000 });
    console.log("own-song job", jobId);
  });
});

test.describe("photos + pasted messages @slow", () => {
  // THE MAIN PATH NOW: trip photos, plus a few of the group's messages copied out of WhatsApp (not
  // the whole chat). The messages must come out as captions in the reel.
  test("pasted WhatsApp messages become captions on a photos reel", async ({ page }) => {
    test.skip(test.info().project.name !== "mobile", "the full pipeline journey runs once, on mobile");
    test.setTimeout(18 * 60_000);   // two Gemini-heavy runs back to back can be slow
    const dir = join(FIXTURES, "paros-photos");
    const photos = readdirSync(dir).map((f) => join(dir, f));
    const pasted = readFileSync(join(FIXTURES, "pasted-messages.txt"), "utf8");

    await page.goto("/");
    await page.locator('.mobile-start input[type="file"][accept="image/*"]').first().setInputFiles(photos);
    await expect(page.getByTestId("shot-tile").first()).toBeVisible({ timeout: 3 * 60_000 });
    await page.getByTestId("shots-done").click();

    await page.getByTestId("add-messages").click();
    await page.getByTestId("paste-text").fill(pasted);
    await expect(page.getByTestId("paste-count")).toHaveText("12 messages ready");
    await page.getByTestId("paste-save").click();
    await expect(page.getByTestId("add-messages")).toContainText("12 group messages added");

    const jobId = new URL(page.url()).searchParams.get("job")!;
    await page.getByTestId("create-reel").click();
    await expect(page.getByTestId("share")).toBeVisible({ timeout: 15 * 60_000 });

    const film = JSON.stringify(await (await page.request.get(`/api/jobs/${jobId}/film`)).json());
    const used = pasted.split("\n").map((l) => /\]\s*[^:]+:\s?(.*)$/.exec(l)?.[1]?.trim()).filter((t): t is string => !!t && film.includes(t.slice(0, 12)));
    console.log(`pasted-messages job ${jobId}: ${used.length} caption(s) from the paste`, used);
    expect(used.length, "at least one pasted message should caption a shot").toBeGreaterThan(0);
  });
});

test.describe("upload validation", () => {
  test("a non-zip is rejected immediately, not uploaded", async ({ page }) => {
    await page.goto("/");
    await (await zipInput(page)).setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("not a zip") });

    // Must name the actual problem. (An earlier version of this test asserted /zip/i and passed on
    // the page's own instructions — green for the wrong reason, while the file uploaded anyway and
    // the job died in the pipeline.)
    await expect(page.getByText(/doesn.t look like a chat export/i)).toBeVisible({ timeout: 15_000 });
    // And it must NOT have started a job.
    await expect(page).not.toHaveURL(/\/create\?job=/);
  });
});
