# End-to-end tests

Playwright, driving the real app in a real browser.

```bash
npx playwright test                       # fast suite (~1 min) — shared reel, no generation
npx playwright test --grep @slow          # the full journeys (~3 min) — real uploads, real Gemini
E2E_JOB=<jobId> npx playwright test       # reuse an existing reel, skip the 2-min setup
npx playwright show-report e2e/report     # trace/video/screenshots for anything that failed
```

## What it runs against

**The live stack.** There is no staging on this box — `web:3000`, `api:8000` and the ARQ worker are
production. So these tests create real jobs, spend real Gemini credits, and write to the production
database and R2. Three consequences, all deliberate:

- **One reel per run.** `global-setup.ts` creates it and every editor spec shares it. A reel costs
  ~60s and a Gemini call; one per test would be slow and expensive for no extra coverage.
- **Serial, single worker.** The specs mutate that shared reel, exactly as a real user would.
- **Nothing is ever purchased.** The export spec stops at the paywall. Gumroad is a live merchant.

`baseURL` defaults to **https://tripsreel.com**, not localhost. Browser→R2 uploads are cross-origin
and the bucket's CORS allows only the public origin, so from `127.0.0.1:3000` every upload preflight
returns 403 — failures that say nothing about the app. Use `E2E_BASE_URL` only for specs that never
upload.

## Fixtures

Built from a real cached trip, so the suite exercises genuine WhatsApp output rather than synthetic
data. They're gitignored (14 MB / 92 MB):

```bash
node scripts/build-e2e-fixtures.mjs [jobId]
```

| | |
|---|---|
| `paros-small.zip` | every 6th photo — spans the whole trip, uploads in seconds. The default. |
| `paros-full.zip` | the real 227-photo export. `E2E_FIXTURE=paros-full.zip` for a realistic run. |
| `add-photos/` | loose camera-roll images for the add-photos flow. |

## Coverage

| Spec | What it protects |
|---|---|
| `01-create` | zip → generating → watchable reel; non-zip rejected before upload |
| `02-editor` | length ⇄ shot budget, selecting past the preset, soundtrack, titles, ★ moment, staged add-photos, re-roll produces a genuinely new render |
| `03-export` | quality options, paywall reached, free preview watermarked |

## Writing tests here

**Assert on state that can only be true if the thing worked.** Re-roll is verified by the preview
`src` actually changing, not by a spinner appearing — a spinner proves nothing rendered.

**Both start screens are always in the DOM.** `MobileStart` and the desktop landing are shown by CSS
per breakpoint, so `locator('input[type=file]').first()` hands you the *phone* input in a desktop
viewport. Use `zipInput(page)`, which scopes to whichever is visible.

**Don't assert numbers that depend on the shared reel's state.** The shot budget reflects the actual
cut, so a hard `24 shots` breaks on a reel someone has added to. Assert relationships instead.

**Beware assertions that pass for the wrong reason.** The non-zip test originally matched `/zip/i`
and went green on the page's own instructions — while the file uploaded anyway and the job died
minutes later. It now asserts the specific error *and* that no job was started.

Timeouts are generous on purpose: a healthy plan is ~40s, but a Gemini Pro timeout falls back to
Flash and then the heuristic, measured at 130s for the plan stage alone. A tight bound would fail on
a reel that was produced correctly.
