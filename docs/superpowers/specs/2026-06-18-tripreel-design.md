# TripReel — Design Spec

**Date:** 2026-06-18
**Status:** Approved design (pre-implementation-plan)
**Codename:** TripReel (placeholder)

> Turn a friend group's exported chat into a beautifully edited, music-scored memory film in minutes. Web-first, freemium, pay-per-clip.

---

## 1. Concept & positioning

A consumer web app that ingests a group's **exported chat archive** (WhatsApp `.zip` with media), and produces a professionally edited, music-scored **memory film** built from the group's own photos/videos, with real chat messages used as captions/titles.

**Beachhead:** friend groups & trips (most shareable, most viral, highest emotion).

**Clip model:** *media-led memory film* — the visuals are the real photos/videos shared in the group; selected real messages appear as overlaid captions/titles; music-scored; story-arc structured. (Not AI-generated footage — authentic media only.)

### The moat (explicit)
The AI/prompt is **not** the moat — it's a rentable commodity. Defensibility lives in:
1. **The pipeline** — messy WhatsApp export → polished output (parsing, media matching, quality-gating, orchestration → deterministic render). Weeks of engineering a casual prompter can't reproduce.
2. **The render + aesthetic** — hand-crafted templates + curated, beat-mapped music. Foundation models can't output this.
3. **Editorial-direction AI creativity** (see §3) — story arc, motif/callback detection, captions in the group's voice, adaptive vibe — makes each clip uniquely *theirs*.
4. **The taste/data flywheel** — which clips people keep/share trains selection over time. The only durable moat; compounds.
5. **Distribution + watermarked viral loop + brand + friction-free UX.**

Positioning to users: *"your trip, beautifully filmed"* — never "powered by Gemini." The LLM provider is **hidden behind a `StoryEngine` abstraction** (swappable adapters).

---

## 2. System architecture

Web-first. Users upload an exported chat `.zip`; clip is rendered in the cloud.

```
Browser (Next.js SPA)
  │ 1. upload exported chat .zip (presigned → S3)
  ▼
API (FastAPI) ──▶ Postgres (users, jobs, clips)  +  S3 (media, renders)
  │ 2. enqueue job
  ▼
Job Queue (Redis / ARQ)
  ├─▶ Ingest Worker     parse _chat.txt, match media, EXIF/time order, quality-gate
  ├─▶ Story Engine      LLM curation + editorial direction → EditPlan (JSON)
  ├─▶ Preview Render    fast low-res watermarked ~60s cut          ◀ free tier
  └─▶ HD Render Worker  Remotion → full MP4 (runs only on unlock)  ◀ paid
  ▼
S3 + CDN ──▶ browser plays preview → Stripe → HD download / share link
```

### Components (each isolated, single-purpose, independently testable)
1. **Ingest service** — input: `.zip`; output: normalized `Timeline` (ordered media + messages w/ timestamps). Owns all messy WhatsApp-export parsing (locale-varying `_chat.txt`, `IMG-xxxx`↔message matching, dedup, blur/screenshot detection). Knows nothing about video.
2. **Story Engine** (the moat) — input: `Timeline` + template/length/style; output: an **`EditPlan`** (deterministic JSON). Orchestrates a swappable `LLMProvider` for curation + editorial direction only. No provider name leaks past this boundary.
3. **Render service** — input: `EditPlan` + assets; output: MP4. Remotion composition executes the editing craft. Two modes: fast preview (low-res, watermark) and HD. Knows nothing about WhatsApp or LLMs.
4. **API + jobs** — auth, upload orchestration, job state machine (`uploaded → ingested → planned → previewed → paid → rendered`), Stripe webhooks, clip library.
5. **Web client** — upload wizard, picker, preview player, paywall, share.

### The `EditPlan` is the contract
A single JSON document is the boundary between AI and rendering. This buys:
- AI swappable/A-B-able without touching the renderer; renderer improvable without touching AI.
- **Hand-writable** `EditPlan` → enables the Phase-0 quality spike (prove the renderer makes beauty from a perfect plan, *then* make AI generate good plans).
- Each stage independently testable (golden `Timeline`→expected `EditPlan`; fixed `EditPlan`→pixel-stable render).

### Stack
Next.js + TypeScript (client) · FastAPI + Python (API/workers) · Postgres · Redis/ARQ · S3 + CloudFront · **Remotion** (render) · Stripe (payments) · provider-agnostic `LLMProvider` (Gemini multimodal as first adapter).

### Why server-side render (Remotion on cloud workers)
Highest, most consistent quality; full control of transitions/music-sync; heavy media stays server-side. Free preview = cheap low-res; expensive HD render runs **once, on unlock** → positive unit economics. (Client-side render rejected for the paid product: unreliable on mobile browsers. Third-party video API rejected: per-render fees + thin IP.)

### Remotion is rich enough
Remotion = programmatic video as React, rendered frame-by-frame (headless Chromium) → MP4 (FFmpeg). Effects = code, giving the full web stack: CSS/SVG transforms & filters (Ken Burns, grading), `interpolate()`/`spring()` (kinetic typography, beat-synced motion), `@remotion/transitions`, `@remotion/three` (3D + GLSL shaders), `@remotion/lottie`, audio + `@remotion/media-utils` (beat data). Deterministic (same frame → same output) — exactly what the `EditPlan`→render contract needs. Visual ceiling ≈ the modern web platform; **template craft, not the tool, is the limit.**

---

## 3. The Story Engine (how the video is generated)

**The engine does not "generate a video." It writes a recipe (EditPlan); code turns the recipe + the user's real photos into video.** No AI-painted frames — every frame is the user's actual media.

### Pipeline
1. **Ingest output** — `Timeline`: clean media (junk dropped by quality gate) + messages, time-ordered.
2. **LLM curation + editorial direction** — the LLM receives the timeline (images as thumbnails for the multimodal model + messages) and returns **structured JSON only**, doing the creative jobs of an editor:
   - **Score & pick** the ~20–25 best moments; drop redundant.
   - **Order into an arc** — hook → journey → emotional peak → send-off.
   - **Captions as writing** — choose which *real* messages narrate which moment (or none); funniest/most poignant line.
   - **Energy tags** — calm vs. hype, for music-section matching.
   - **Motif/callback detection** — recurring joke/person/phrase woven in.
   - **Adaptive direction** — vibe → which template/music/mood.
3. **Compile to `EditPlan`** — *code* (not AI) applies editing-craft rules (§4) + chosen template + the music's **pre-analyzed beat map** to turn each moment into exact timing, durations, Ken Burns, transitions, caption styles, beat-snaps.
4. **Render** — Remotion reads the `EditPlan`, draws each frame from the user's real media, lays music underneath → MP4.

### Media types — photos **and** video **and** voice (v1 contract)
The `EditPlan`/`Timeline` are **media-type-aware**, not stills-only:
- **Photos** — Ken Burns motion (default).
- **Video** — real motion clips: the moment carries a `mediaType:"video"` + an in-point (`trimStartSec`); the clip fills its beat-budgeted slot (so every cut still lands on a beat), holds the frame steady (no Ken Burns — the footage already moves), and plays **muted under the music bed** by default.
- **Voice / nat-sound** — a clip's *own* sound (the group singing happy birthday, a toast, laughter) or a WhatsApp **voice note** (`.opus`) can be **featured** via a `NatSound` layer that **ducks the music bed** (e.g. to 20%) underneath it, then restores. The Story Intelligence phase flags which audio is "worth sounding" (singing/laughter/speech/energy); the engine places it — most powerfully **on the drop** (the birthday song lands with the cake). This is *diegetic* nat-sound, distinct from the deferred *generated* voiceover (§3 creative-authorship). Implemented: `NatSound { mediaId?, gain, duckMusicTo }` on `Moment`, compiled through to the render segment.

| Who | Does what |
|---|---|
| LLM | Which moments, what order, which captions, what energy, motifs, vibe (JSON) |
| Engine code | Exact timings, transitions, beat-syncs → `EditPlan` (JSON) |
| Remotion | Draws real photos frame-by-frame per plan + music → MP4 |

### Creative authorship: **editorial director** (v1 decision)
The AI is a **creative director, not just a picker**: owns story arc, motif/callback detection, caption writing in the group's voice, and adaptive template/music/mood selection — grounded in real media (can't go uncanny). Generative elements (voiceover, AI title art, B-roll) deferred to a later Pro tier.

### Multi-model creative panel — **deferred to Pro "Director's Cut"**
A future premium feature: multiple frontier models (Gemini, Claude, +) each generate a *distinct* creative concept **in parallel (not debate)**; a judge ranks them via (a) **deterministic craft heuristics** (hook present? pacing variety? beats aligned? captions grounded?) + (b) a **group-taste agent** (conditioned on the group's humor, top-sent media, vibe pick, and — flywheel — which past clips they kept/shared); the **human picks the top 2–3 distinct cuts**. Cheap (text/JSON step, pennies; GPU render runs once on the winner). v1 ships a single strong model; panel added after Phase-0 proves base quality.

> Rationale on judging: LLM judges are reliable for *verifiable* craft, unreliable for subjective *taste* — so taste is resolved by the human final pick + the flywheel, not an automated taste verdict.

### Story Intelligence phase — the `StoryBrief` (validated Phase-0 on a real trip)
A dedicated AI phase runs **before** curation: it reads the chat + media + reaction signals and emits a structured **`StoryBrief`** (the trip's understanding) that drives the `EditPlan`. Pipeline becomes **`StoryBrief` (AI) → `EditPlan` (rules) → render.** From the real Paros trip it extracted (see `docs/superpowers/poc-samples/story-brief-paros.{md,json}`):
- **Trip window + auto-exclusions** — detect the real trip dates from media density + chat; **drop pre-trip planning (booking screenshots/spreadsheets) and post-trip tail.**
- **Places / itinerary**, **exceptional events** (e.g. the birthday → place on the drop), **motifs/running jokes** (e.g. the "feast" theme), and the group's **voice**.
- **Crowd favorites = data-driven taste** — rank moments by **actual reaction count/excitement** in the chat (caught top moments the hand-edit under-used). This is the flywheel signal made concrete.
- **Special-moment detection (reactions are NOT enough)** — a treasured one-off (e.g. someone doing a *magic act on the beach*) may get few chat replies. Catch it via a per-moment **"specialness score" = multimodal moment-scoring (unique / performative / funny / emotional / action) + visual novelty/outlier boost (unlike the repetitive beach/food shots) + photo-burst (many shots of one scene = they cared) + nearby chat cues**. High scorers enter the **`must_include` tier the `EditPlan` compiler is REQUIRED to place** (often at a featured/climax slot). Advanced "pin" is the manual 100% guarantee.
- **Caption↔image accuracy via reaction→photo mapping** — the WhatsApp export lists each photo's **filename** with sender+time, so each reaction text is paired with the **exact photo it replied to** (better than matching the speaker, who is often a remote family member). No face recognition needed for captions.

> **Honest limit on "replies" and "reactions" (export reality).** A standard WhatsApp `_chat.txt` export contains **no structured replies, no quoted-message links, no "Forwarded" tags, and no emoji reactions** — those live only in the app UI / on-device DB and do **not** survive the text export. So everywhere this spec says "reaction" / "reaction count" / "reaction→photo", the real signal is a **time-proximity heuristic**: messages clustered shortly after a photo, by the same or different senders, are treated as replies to it. This is a good, cheap approximation (it's what powers `crowd_favorites`), but it is a heuristic — every paired caption records its provenance (`matchedBy: "proximity" | "sender" | "reply" | "manual"`). True reply/quote/forward/reaction threading would require a non-export source (on-device DB/backup), which is out of scope — direct WhatsApp connection is **blocked** (§7 OUT). Forwarded-message boilerplate can be pattern-matched but is lossy. The `"reply"` provenance value is reserved for richer future sources.

### Face *clustering* (behind the scenes, no names) — better story, low risk
An internal signal only: cluster faces into "person A/B/C…" across photos (no identification, no names) to drive **fair screen-time, shot variety, and featuring key people** (e.g. the birthday person). Identification is NOT required and NOT done by default.
- **Optional Pro "tag & feature your crew"** — named featuring needs a light human tap (tap a face once → name propagates via the cluster); cannot be reliably auto-derived (no profile photos; sunglasses/angles).
- **Privacy/legal guardrail (mandatory):** face data is **biometric** (GDPR, esp. Illinois **BIPA** — statutory damages for storing face templates without consent). Therefore: **opt-in, explicit consent, on-device processing, never store face templates.** Clustering-without-names is the low-risk default; named tagging is opt-in only.

### Advanced manual selection stage (Pro)
On top of the AI cut: a grid of all media with the AI's **include/exclude + must-includes pre-marked** (blurry/post-trip greyed out). The user can **toggle include/exclude, pin must-includes, drop a shot, reorder, edit captions**, and one-click toggles ("exclude post-trip", "emphasize the birthday"). The engine **re-flows the `EditPlan`** around the picks while preserving beat-sync, pacing, and the drop. Free tier = AI auto-cut; Advanced curation = Pro.

---

## 4. Creative quality strategy

Quality comes from **encoded craft + curated music + AI-as-director**, not "let the model make a nice video." Failure modes of cheap auto-movies (and how we beat each): uniform shot duration (→ variable pacing), cuts ignoring music (→ beat-locked), chronological dump w/ no arc (→ AI editorial arc), cheesy transitions (→ designer templates), captions restating the obvious (→ AI selects meaningful real messages), junk media left in (→ quality gate).

### Editing-craft rules encoded in the engine (from research)
- **Pacing:** baseline 3–4 s/shot; compress to <1 s for high-energy bursts; stretch to 5–6 s for emotional/hero moments. Variation is the craft.
- **Motion on stills:** Ken Burns (slow pan/zoom) so nothing sits dead.
- **Beat sync, not over-sync:** detect music structure (verse/build/chorus/drop); cut on beats; place best media on chorus/drop; build tension pre-drop. Not every beat is a cut.
- **Story arc:** hook in first 5–6 s (open on strongest moment, not a title card) → chronological journey → send-off/payoff + shareable end card.
- **Shot variety:** alternate solo/group/action/scenery.
- **Quality gate:** auto-drop blurry, duplicate, screenshot media before selection. **Video** is gated too (drop too-dark/too-shaky/too-long clips; pick the usable in-point); **audio** clips/voice notes are scored for "worth sounding" (clear singing/speech/laughter vs. noise) before they can be featured as nat-sound.

### Length framing (research-driven)
Retention drops sharply 2–3 min for *marketing* video, but people watch *their own* trip longer (keepsake). So two cuts from the same selection:
- **Free / shareable: ~60 s** (45–90 s to A/B) — punchy, hook-driven, watermarked → the viral unit.
- **Paid / keepsake: up to 3 min** (5 min stretch) — HD, no watermark.

### Honest ceiling
Bounded by input media quality (great photos → great film; text-heavy/few-photos → graceful fallback to a shorter, chat-led treatment). Realistic bar: *"clearly better than any auto-movie, on par with a competent human editor's first draft."* Will **not** beat a flagship human edit; won't claim to.

### Phase-0 quality spike (DE-RISK FIRST — build before the pipeline)
Take one real trip's media + chat, **hand-build** the edit (templates + music + a manually-written `EditPlan`) in Remotion — no AI, no upload flow. Judge the output. If the hand-made version isn't beautiful, no pipeline will save it. If it is, the ceiling is found and the AI's only job is to approximate that plan automatically. Go/no-go gate for the whole product.

---

## 5. Music model (three first-class tracks)

Commercial pop music is **off the table** for a commercial app: arbitrary sync+master licensing is impractical; platform (TikTok/IG) blanket licenses are platform-locked and don't transfer; "private use"/"only 5–10 friends" protects the *user*, not the company (your servers make the commercial copy at scale).

| Track | Beats analyzed | Audio muxed | Risk |
|---|---|---|---|
| **Licensed catalog** (default) | Server, once (we own rights) | Server render w/ audio | Zero |
| **Bring-your-own (BYO)** | **Client-side → beat map only** (timestamps, not audio) | **Client-side at export** | Low — neutral tool + ToS rights-warranty |
| **AI-generated score** (later) | Server (we generate) | Server | Zero (vet provider terms) |

### Licensed catalog (v1 default)
License a royalty-free catalog (Epidemic Sound / Artlist) that grants global commercial + distribution rights to us *and* our sharing users. Pre-analyze each track's beat map once → powers beat-locked cuts. Flat cost, great margins, consistent quality. User "selects music" = pick a mood/track from the cleared library; AI director recommends the best fit.

### BYO music (v1 feature) — the elegant escape hatch
Architecture keeps the copyrighted master **entirely on the user's device**:
```
Browser: user picks song.mp3 (stays on device)
  → in-browser beat analysis (Essentia.js / web-audio-beat-detector / aubiojs)
      → beat map [0.0, 0.48, 0.96, ...] + energy curve
  → send ONLY the beat map (numbers, not audio) to server
Server: Remotion renders video timed to those beats, but SILENT
Browser (export): mux silent video + local song.mp3 → final MP4
  (copyrighted master NEVER touches our servers → we remain the neutral tool)
```
Present neutrally — *"add an audio file you have the rights to"* — rights-warranty in ToS. **It is the user's risk; this only holds because we never process/store/distribute the audio.** Caveats: in-browser muxing of 3-min 1080p is heavy (WebCodecs/ffmpeg.wasm; progress bar); beat-sync slightly looser than catalog.

### Music↔story structure matching (v1) — `MusicMap` + phrase-aware editing
Beats alone make cuts land on the grid; the **`MusicMap`** (librosa: beats, downbeats,
**phrase boundaries**, sections, **dropSec**, **buildStartSec** — `scripts/analyze_structure.py`,
pre-analyzed once per catalog track) makes the edit *musical*:
- **Phrase-aware cutting** — hero cuts (opener, drop, climax, scenic holds) snap to phrase
  boundaries so a melodic phrase ("ditty") completes before the picture changes; rapid
  montage stays on raw beats for energy.
- **Musical out-point** — the film ends on a phrase/downbeat boundary with a resolve fade,
  so the track finishes cleanly instead of stopping mid-phrase.
- **Highlight / chorus trim, content-fit** (`StoryEngine.planFitToMusic` → `pickHighlight` +
  `windowMusicMap`) — like Instagram/TikTok picking the *פזמון* (chorus/hook). The film's
  natural length and climax position are derived from the content (`estimateArc`), then the
  music window is sized to **= the film length** and chosen so the music's **drop lands on the
  visual climax** (`dropRel`) with the highest **energy curve**; start snapped to a phrase
  boundary; structure re-zeroed; the bed starts at that in-point (`musicStartSec` →
  `<Audio startFrom>`). Validated on the real track: 205s song → 34s window from 2:21, music
  drop at 56% of the cut = the birthday climax, chorus under the send-off.
- **Structure scheduling** (`scheduleToMusic`) — the Story Engine fits content to the song:
  the **climax lands exactly on the drop**, the **build-up clip fills the build section**,
  journey shots are trimmed/budgeted to reach the drop. *Depends on music selection
  matching the cut length* — the chosen track's drop should fall within the cut (a track
  whose drop is at 2:40 can't anchor a 60s cut; the music picker matches track↔length).
> All implemented in `src/editplan/` (MusicMap + phrase-aware compile) and `src/story/schedule.ts`.

### Diegetic nat-sound layer (v1) — the music is a *bed*, not the only track
The soundtrack is **two layers**, not one: the music bed (catalog/BYO/AI) **plus** featured **nat-sound** moments from the user's own media (a video clip's embedded audio, or a voice note). When a nat-sound moment plays, the music **ducks** under it (e.g. to 20%) and restores after — the standard editing move that makes the birthday song / toast / belly-laugh land emotionally. Licensing-clean: ducking the catalog track is fine, and the diegetic audio is the **user's own content** (same posture as BYO — we mix *their* media). Renderer mixes both layers; the `EditPlan` carries the `NatSound` directives (gain + duck level) per moment.

### AI-generated score (post-v1)
Suno/Udio licensed-model era (post WMG/UMG 2025 settlements) — custom mood-matched score, clean-ish rights. Differentiator, but terms ambiguous + not copyrightable → vet with counsel; Pro add-on, not foundation.

> **Music is the single highest-liability surface — get a media/IP lawyer to bless catalog + BYO before launch.**

---

## 6. UX / user journey

Bet: **"3 taps, grandma can do it."** Friction is the enemy; emotional payoff before the paywall.

```
1. LAND      "Turn your group trip into a film." [example clip auto-plays] → Start free
2. EXPORT    pick platform → guided animated 3-tap instructions → "Export chat WITH media"
3. UPLOAD    drag/drop the .zip [progress + privacy reassurance]
4. (auto)    "Reading your trip…" ingest + quality-gate + AI director (playful status)
5. CUSTOMIZE 3 pre-filled, skippable choices: vibe/template · music (AI-rec, swappable, or BYO) · length (free 60s | paid 3min)
6. PREVIEW   watermarked clip auto-plays. [Regenerate] [Edit moments]
7. UNLOCK    "Remove watermark + HD + full 3-min" → one-tap Stripe
8. SHARE     download / share link / "send back to the group" (WhatsApp deep-link)
```

### Principles
- **Show, don't tell** on landing (example clip = #1 conversion lever).
- **Export step gets loving, platform-specific animated instructions** (top drop-off point).
- **AI pre-fills everything; customizing is optional** — the clip is already made at step 5; land→preview in two taps.
- **Never gate the preview** — feel the film, then pay.
- **Light card-based moment editing**, not a pro timeline (swap photo, fix caption, reorder); most users never touch it.
- **Privacy reassurance is UX** — visible processing/retention note at upload.
- **Mobile-web flawless** — most exports happen on a phone.
- **Re-engagement built in** — "make one for your next trip" + saved clip library.

---

## 7. PRD

**One-liner:** TripReel turns a friend group's exported chat into a beautifully edited, music-scored memory film in minutes — web-first, freemium.

### Success metrics (v1)
- Primary: upload→watched-preview (**activation**); preview→paid (**conversion**).
- North-star: clips **shared** (every watermarked share = growth).
- Targets to validate: ≥60% upload→preview, ≥8% preview→paid, ≥30% finished clips shared.
- Quality gate: Phase-0 hand-made clip judged "clearly better than any auto-movie" — else stop & fix.

### Users
- Primary: the "group historian" (organizes photos post-trip; will do the export).
- Secondary: group recipients who watch the shared clip → next creators (viral loop).

### Scope — IN (v1)
| Area | Requirement |
|---|---|
| Import | WhatsApp `.zip` (with media); locale-tolerant `_chat.txt` parse; media↔message match; EXIF/time order |
| Quality gate | Auto-drop blurry / duplicate / screenshot media |
| Story Engine | Single strong multimodal model → curation + editorial direction → `EditPlan` |
| Render | Remotion: 3 templates (Cinematic / Fun / Nostalgic), variable pacing, Ken Burns, beat-locked cuts, kinetic real-message captions |
| Music | Licensed catalog (server, beat-mapped) + BYO (client-side beat analysis + client-side mux) |
| Lengths | Free ~60 s watermarked; paid up to 3 min HD, no watermark |
| Customize | AI pre-fills; optional swap template/music/length; light card-based moment edit |
| Preview | Auto-playing watermarked clip before payment |
| Pay | Stripe one-time unlock per clip |
| Share | Download MP4 + share link + WhatsApp deep-link |
| Privacy | Visible policy; auto-delete source media after N days; account + delete-my-data |
| Account | Lightweight (email/Google); saved clip library |

### Scope — OUT (deferred)
Native mobile apps · Telegram import (fast-follow #1, near-automatic via bot API) · multi-model panel / "Director's Cut" (Pro) · AI-generated music · generative elements (voiceover/title art/B-roll) · multi-contributor editing · direct WhatsApp API connection (blocked — stays export-based).

### Non-functional
- Mobile-web flawless (phone export flow).
- Preview ready < ~2 min typical (playful progress).
- Privacy by design: process-for-clip-only, encrypted at rest, time-boxed retention, real deletion.
- Provider-agnostic Story Engine.
- Cost guardrail: GPU HD render once, on unlock.

### Risks → mitigations
1. Quality is slop → Phase-0 spike first; craft in templates.
2. Export friction → guided animated platform-specific instructions; Telegram fast-follow.
3. Music licensing → cleared catalog + client-side BYO; lawyer sign-off.
4. Privacy hesitation → trust UX + real deletion + on-device handling where possible.
5. Thin moat → editorial-direction creativity + taste flywheel + Pro panel.

---

## 8. Monetization

### Core: freemium → pay-per-clip
Watermarked 60-s preview free (growth engine); pay once to keep the real thing. Matches one-off, high-emotion, infrequent intent (subscription would churn).

| Tier | Price (validate) | Includes |
|---|---|---|
| Free | $0 | 60-s cut, 480/720p, watermark, catalog music, 1 director's cut |
| Unlock this clip | **$7** (test $5–9) | HD 1080p, no watermark, full 3-min, BYO music, all templates |
| Clip + extras (bump) | +$3 | 5-min, 4K, vertical+square exports |

One-tap Stripe right after preview.

### Growth loop = the marketing budget
Free watermarked clip shared → recipients see "made with TripReel" → become creators → share again. Never gate preview; tasteful-but-present watermark; "make your own" CTA on every shared clip's landing page.

### A/B from day one
Price ($5/$7/$9); watermark-removal as #1 driver; free length (45/60/90 s); +$3 export bump.

### Future revenue (don't build yet)
Pro "Director's Cut" (multi-model panel) · AI custom score · events/organizer tier (one payer, many contributors; B2B2C) · credits/bundles · print/physical keepsakes.

### Unit economics
HD GPU render only on paying users; free previews cheap low-res; LLM director = pennies (JSON step). $7 clip clears render + LLM + music-amortization + Stripe fees with margin.

---

## 9. Build phasing (high level — detailed plan next)

0. **Phase-0 quality spike** (go/no-go) — hand-built Remotion edit on a real trip; prove the ceiling. No AI, no pipeline. ✅ DONE (Paros trip; Aharon approved).
1. **Render engine** — `EditPlan` schema + templates + beat-mapping + preview/HD modes. ✅ built in Phase-0 (Remotion engine, 21 tests).
2. **Music analysis (MIR)** — librosa: tracked beats (no drift), downbeat phase, kick/snare onsets, drop, atmosphere. ✅ built in Phase-0.
3. **Ingest** — WhatsApp `.zip` parse + media match (filename↔message **proximity** mapping; see §3 honest-limit) + media-type detection (image/video/voice-note) + EXIF/filename/message time placement (+ **user-added camera-roll photos** merged by EXIF; solo v1, collab-ready) + quality gate (incl. video + audio gating) → `Timeline`. ✅ built (`src/ingest/`, locale-tolerant parser, deterministic gate, reply-proximity; tested).
4. **Story Intelligence** — `StoryBrief` generator (trip window+exclusions, time-clustered places, events, proximity-ranked crowd favorites, message→photo captions w/ provenance, **media catalog + "voice worth sounding" verdicts**) + face *clustering* (no names) for fair screen-time. ✅ built (`src/storybrief/`, swappable `BriefProvider`, deterministic heuristic default; full-pipeline integration test `.zip→Timeline→StoryBrief→EditPlan→film`). Validated Phase-0 on Paros (`poc-samples/story-brief-paros.*`).
5. **Story Engine** — `LLMProvider` abstraction; `StoryBrief` → curation/editorial-direction (`Curation`) → `EditPlan`; **media-type + nat-sound aware**; golden tests. ✅ built (`src/story/`, deterministic `RulesProvider` default, golden test on the Paros brief).
6. **App shell** — upload→customize→preview→pay→share; jobs/state machine; accounts; privacy/deletion.
7. **Advanced selection (Pro)** — manual include/exclude/pin/reorder/caption override; engine re-flows `EditPlan`. Optional opt-in "tag & feature your crew" (named, consent-gated, on-device, no template storage).
8. **BYO music** — in-browser beat analysis + client-side mux.
9. **Monetization + analytics** — Stripe, watermark gating, funnel + share metrics, price A/B.
10. **Fast-follows** — Telegram import; Pro "Director's Cut" panel; AI score.

> Legal pre-launch gate: media/IP lawyer sign-off on catalog license + BYO posture + privacy/retention policy.
