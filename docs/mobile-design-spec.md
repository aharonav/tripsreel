# TripsReel — Mobile-First Design Spec

**For:** the designer (Claude design). **Orientation:** portrait phone (design at 390×844; must scale 360–430 wide). **Goal:** a phone-native, CapCut-feeling flow. This is a **re-skin** — all logic/handlers exist; design the surfaces, not new behavior.

## 1. What it is (context)
Turn a group trip into a **beat-synced vertical reel (9:16)**. Two ways in: **📸 Photos** (pick from gallery — default) or **💬 Chat export (.zip)** (richer: reads messages → captions). Flow: **Start → Generating → Editor → Export(pay/share)**.

## 2. Principles
- **Mobile-first, portrait.** The reel is 9:16 — the phone *is* the canvas.
- **Preview = hero.** In the editor the 9:16 player is the biggest thing on screen.
- **Thumb-reachable.** Primary actions live in the bottom third; sticky bottom CTA bar.
- **One decision per screen.** Don't crowd. Progressive disclosure.
- **Dark, cinematic, premium.** Quiet UI; the video is the color.
- Respect **safe areas** (notch/home indicator); sticky bars sit above the home indicator.

## 3. Brand tokens (use exactly)
- Bg `#08090c`; panels `rgba(255,255,255,.02–.03)`; hairlines `rgba(255,255,255,.08)`.
- Text `#eef0f3`; muted `#9298a3`; faint `#7e828c`.
- Accents: **teal `#5CE6C0`** (primary/CTA), cyan `#56D6F5`, purple `#9B8CFF`, WhatsApp green `#25D366`.
- On a teal button, text is dark `#04221d`.
- Type: **Space Grotesk** (UI), **Space Mono** (labels/stats/“chips of data”). Radii: 16 / 11. Generous spacing.
- Gradients used today: teal→cyan (CTAs/rings), teal→cyan→purple (progress bar).

## 4. Global frame
- Top: minimal brand bar (“Trips**Reel**”, teal “Reel”) + sign-in avatar. Keep it ~52px, can hide on scroll in the editor.
- **Sticky bottom action bar** pattern for the primary CTA per screen (Generate / Re-roll / Unlock).
- Full-bleed dark; subtle animated grid texture already exists (keep faint).

## 5. Screens

### S1 — Start (two front doors)  → component `LandingDropzone`
- Headline: “Turn your trip into a movie 🎬”. Sub: one line.
- **Segmented toggle** (pills): `📸 Photos` (default, teal) | `💬 Chat export`.
- **Big drop/pick card** (full-width, dashed teal border, ~ 180px tall):
  - Photos mode: upload glyph, “Add your trip photos & videos”, sub “pick from your phone — we’ll cut to the beat”, teal button **Select photos**.
  - Zip mode: “Drop your WhatsApp chat export .zip”, sub “richer reel — reads your messages too”, button **Select .zip**.
- Helper line under the card switches with mode (“Want smarter captions? Try Chat export.” / “Just want quick? Switch to Photos.”).
- **Uploading state:** card becomes a labelled progress bar (`Uploading 24 photos — 60%`), teal→cyan fill, “keep this tab open”.
- *Hooks:* Photos → `api.createPhotosUpload(names)` then `putToS3` each; Zip → `api.createUpload()` + `putToS3WithProgress`; both → route `/create?job=<id>`. (File pickers: `accept="image/*,video/*" multiple` for photos; broadened zip MIME for Android.)

### S2 — Generating (progress)  → component `GeneratingView`
- Centered. Top: ● teal “EDITING IN PROGRESS” (mono). Big current-stage label (changes live): *Unpacking → Reading your chat & photos → Recognizing your friends → Editing & cutting to the beat → Rendering*.
- **Gradient progress bar** (teal→cyan→purple, shimmer) + `m:ss elapsed` / `NN%` (mono).
- 3 stat chips when ready: **MESSAGES / PHOTOS / VIDEOS** counts.
- A vertical **stage checklist** (✓ done / ◌ active spinner / ○ upcoming).
- Reassuring sub: “usually a minute or two — keep this tab open.”
- *Hooks:* polls `api.progress(jobId)` → {pct,label}; `api.stats(jobId)` → counts.

### S3 — Editor (the cut)  → component `EditorView`  ← **most important screen**
- **Hero: the 9:16 preview, full screen width** (rounded, native video controls, autoplay muted; “preview · watermarked” pill top-left).
- Below, a **scrollable controls sheet** (cards), in priority order:
  1. **Soundtrack vibe** — chips: ✨AI · 🔥EDM · 🌊Chill · 🎬Cinematic · ☀️Feel-good · ⬆️Your song. (Upload reveals a rights checkbox + “Choose MP3” button.)
  2. **Length** — 30 / 60 / 90 segmented.
  3. **Moments** — horizontal thumbnail strip (tap to include/remove; ✓ teal ring; “DROP” tag on peak). “N selected · ≈Ms”.
  4. **Export quality** — 720 / 1080 / 4K(soon).
- **Sticky bottom bar: `↻ Re-roll`** — teal + pulsing when there are pending changes (length/vibe/selection changed); label “Re-roll to apply changes”. Secondary: **Export →**.
- *Hooks:* `onReroll({exclude,pin,lengthSec,vibe,customMusic})`; music upload `api.uploadMusic` + `putToS3`. Changing length/vibe/moments sets the “dirty” state → bottom bar pulses.

### S4 — Export (unlock & share)  → component `ExportView`
- The reel (smaller 9:16), success ring (teal→cyan).
- Summary chips: length / quality / soundtrack / moments.
- **Primary: `Unlock HD — $9`** (teal sticky CTA) → removes watermark, renders HD.
- After unlock: **Download** + **Share link** + “Everyone in the group can make their own →” (viral). WhatsApp-green share affordance is on-brand.
- *Hooks:* `api.checkout(jobId)` → Stripe; share link to the clip page.

## 6. Motion & transitions
- Screen-to-screen: gentle slide/fade. Re-roll → return to Generating → back to Editor with the new preview (the player reloads).
- Progress bar shimmer; Re-roll pulse; chip selection springs. Keep it tasteful, ~150–250ms.

## 7. Mobile realities (don’t fight these)
- File pickers open the OS sheet (Photo Library / Files); we bias with `accept`, can’t force “gallery only” in web. Design the *button*, not the picker.
- Reel is **9:16** — never letterbox the hero; the group-photo *ending* is intentionally “contained” (fit whole frame) inside the 9:16.
- Upload many photos = show count progress, not per-file.

## 8. Deliverables wanted
Portrait screens for **S1–S4** incl. states: Start(photos/zip/uploading), Generating(early/ready), Editor(default/dirty/upload-open), Export(locked/unlocked). Plus the **component tokens** (button, chip, card, segmented control, sticky bar) so it’s a reusable kit. JSX/React or Figma/screenshots both fine — I’ll re-skin the existing components to match.
