# TripsReel Edit Grammar — Design Doc

**Status:** Draft for review · **Date:** 2026-06-23
**Author:** engine team · supersedes the ad-hoc cut-tuning in `src/editplan/compile.ts` + `src/cli/plan.ts`

---

## 1. Problem & goal

We've been tuning the cut one knob at a time — beat budget, then "1-2-3-4 switch," then length floor — and each fix fought the last. The root cause: there is **no edit grammar**. The pipeline hard-codes one cutting strategy and one arc, so every taste change is a code change, and "good on this track/trip" doesn't generalize.

**Goal:** a small, composable system of edit *patterns* that an AI (Gemini) + deterministic rules **select and assemble** per film — varying by story, length, music, and section — instead of one hardcoded recipe. This is the product moat: a principled edit engine, not a template pack.

**Non-goal:** a library of hand-authored full templates (`Adventure-30s-EDM`, …). That explodes combinatorially (archetypes × lengths × tracks × open × climax × end). We build orthogonal *layers* that compose.

---

## 2. Architecture — 4 composable layers

A film is produced by resolving four orthogonal layers in order. Each is a small enum + data, not code branches.

```
 CONTENT (chat + media + faces + reactions)        TRACK (BPM, beats, downbeats, sections)
            │                                                  │
            ▼                                                  │
 ┌─────────────────────┐                                       │
 │ L1  STORY ARCHETYPE │  → a BEAT SHEET (ordered slots,       │
 │     (Gemini picks)  │     each with role + intended energy) │
 └─────────────────────┘                                       │
            │                                                  │
            ▼                                                  │
 ┌─────────────────────┐                                       │
 │ L2  LENGTH TIER     │  → PRUNES the beat sheet to a shot     │
 │     (user / AI)     │     budget (which slots survive)       │
 └─────────────────────┘                                       │
            │                                                  ▼
            │                                   ┌──────────────────────────┐
            └──────────────────────────────────│ L3  MUSIC PROFILE         │
                                                │     maps slots → time:    │
                                                │   cadence per section +   │
                                                │   climax anchor (the drop)│
                                                └──────────────────────────┘
            ┌──────────────────────────────────────────┘
            ▼
 ┌─────────────────────┐
 │ L4  SECTION         │  → renders the OPEN / CLIMAX / END slots
 │     TREATMENTS      │     with a swappable pattern each
 └─────────────────────┘
            │
            ▼
        EDIT PLAN (segments, transitions, treatments) → render
```

**Key principle:** L1 decides *what story*, L2 decides *how much*, L3 decides *when each cut lands*, L4 decides *how the bookends & peak feel*. Coverage ("everyone featured") is a **soft constraint satisfied inside slots**, not a layer.

---

## 3. Layer 1 — Story archetypes

Gemini classifies the chat+media into one archetype (with a confidence; fall back to Diary). Each archetype is a **beat sheet**: ordered slots with a role and intended energy (▁low ▂build ▇peak ▃wind-down).

| # | Archetype | Choose when | Beat sheet (slot · energy) |
|---|---|---|---|
| 1 | **Travel Journey** | multi-day trip, geographic/temporal progression | hook▂ · establisher▁ · exploration▂ · **peak▇** · detail▃ · farewell▁ |
| 2 | **Celebration/Event** | one bounded event (birthday, party) | hook▂ · gather▁ · build▂ · **the-moment▇** · celebration▂ · afterglow▃ |
| 3 | **Crew/Bonding** | strong recurring cast, reaction-heavy | hook▂ · roll-call▂ · together▂ · **peak-shared▇** · send-off▃ |
| 4 | **Mood/Aesthetic** | visual coherence, weak timeline | drop-in▂ · theme-blocks▂ · **crescendo▇** · resolve▃ |
| 5 | **Diary** (default) | sprawling, no single peak | day-chapters in order, each a mini-arc, even pacing |
| 6 | **Trip-in-Review** | long span, "greatest hits" | cold-open▂ · themed chapters▂ · **escalating top-moments▇** · finish-card▃ |

**Ordering:** chronological when there's a passage-of-time payoff (1, 5); thematic/grouped when contrast/vibe drives it (3, 4, 6). Hybrid is normal — chronological skeleton, thematic micro-clusters within a slot. We get chronology free from timestamps.

**Coverage:** a fast **roll-call beat** early (one person per beat on hits) guarantees inclusion without breaking the arc; reserve **group shots** for hook + send-off so everyone bookends; each person gets ≥1 dedicated moment (highest-reaction photo). For short tiers, coverage yields to length (can't fit 14 people in 12 shots).

---

## 4. Layer 2 — Length tiers

Length prunes the beat sheet to a shot budget. It does **not** add patterns.

| Tier | Shots | Avg shot | Structure that fits | Coverage |
|---|---|---|---|---|
| **15s teaser** | 8–15 | 0.8–1.5s | cold-open hook → fast beat montage → 1 mini-peak → loop-back/group-hold. No standalone title card. | bookend group shots only |
| **30s reel** (default) | 12–22 | 1.0–2.0s | hook → short build → climax → group-photo end. One clean arc. | partial — top people |
| **60s story** | 20–35 | 1.5–3.0s | title/establisher → 2 chapters → built climax → fade/freeze end. | most people |
| **90s keepsake** | 30–50 | 1.5–3.0s+ | multi-chapter; can hold quiet shots 3–4s. establisher → day chapters → climax → names/date freeze. | everyone |

Rule of thumb: change shot every 1.5–3s; static >4s is a scroll-danger zone (allow only in 60/90s quiet beats). **Two products from one timeline:** a 15–30s *shareable* cut and a 60–90s *keepsake* cut.

---

## 5. Layer 3 — Music profile → time

> ### ⛔ INVARIANT 0 — ALWAYS ON THE BEAT (non-negotiable, user-critical)
> **Every cut, in every grammar, at every length, on every track, lands exactly on the beat grid. No off-beat cuts, ever.** This overrides all cadence/climax/treatment choices below — a pattern may only choose *which* beats to cut on (every beat / every bar / every phrase), never *between* beats. The fastest legal cadence is therefore **one cut per beat**; sub-beat effects (an accelerating snare-roll ramp) are **quantized up to whole beats**. Enforced today in `compile.ts` via `onBeat()` (snaps every emitted end-frame to the nearest advancing beat) and guarded by the test *"HARD INVARIANT: every cut lands on the beat grid."* Every cadence pattern in §5 cuts on beat/bar/phrase boundaries, all of which are beats — so the grammar satisfies this by construction; `onBeat()` is the belt-and-suspenders guarantee for the ramp/freeze/duration paths.



The track analysis (we already have madmom beats/downbeats + librosa sections/energy) yields a **profile** that sets cadence per section and the climax anchor. Cadence scales with section energy.

### Cadence patterns (encodable rules)

| Pattern | Trigger (section/energy) | Rule |
|---|---|---|
| **Phrase hold** | intro / calm / lo-fi verse | hold one shot across a 4-bar phrase (8-bar for arc shifts) |
| **Downbeat cut** (default) | normal-energy 4/4 (verse, mid pop/hip-hop) | cut on the bar downbeat (every 4 beats) — "1-2-3-4 → switch" |
| **Half-bar cut** | steady groove, rising energy | cut every 2 beats |
| **On-beat burst** | chorus / drop / peak | cut every beat — only in 4–8 beat bursts, then fall back |
| **Energy-tier mapping** | always | downbeats → major cuts + dynamic footage; off-beats → micro-accents (zoom/flash), not cuts; static/slow-mo on quiet beats |

### Climax patterns (land the peak on the drop)

| Pattern | Rule |
|---|---|
| **Accelerating-cut ramp** | through the build, shorten shots 4→2→1→½ beat toward the drop (mirrors the riser) |
| **Beat-freeze + gap** | hold/freeze through the pre-drop silence, then hard-cut to the boldest shot on the drop downbeat |
| **Drop hit-point** | land the single strongest visual on the drop frame (scene change / zoom-punch / white-flash) |

### Genre grammars (which cadence+climax set to use)

- **EDM (hard drop):** phrase-hold intro → accelerating ramp → freeze-gap → on-beat/zoom-punch on drop.
- **Lo-fi/chill (no drop):** phrase-level cuts, L-cuts/dissolves, no climax — sustain mood. *(No drop hit-point — this is the case our current code doesn't handle.)*
- **Cinematic/orchestral:** cut on dynamic swells not metronome; long holds → accelerate into crescendo.
- **Hip-hop/trap:** cut on kick+snare; half-time feel with hi-hat-roll bursts as accents.
- **Pop:** downbeat in verse, tighten to on-beat in chorus.

### Outro rules
- **Boundary-lock:** never end mid-phrase — snap final cut to the last strong downbeat / final note.
- **Decelerating outro:** lengthen shots, slow cadence, slow-mo + audio fade for a clean resolve.

### Global polish
- **Anticipation offset:** place cuts 1–2 frames *before* the beat so they *feel* on-beat (global negative phase offset on the grid).

---

## 6. Layer 4 — Section treatments (swappable slots)

Open / Climax / End are slots; each takes one pattern. Gemini/rules pick per archetype+length.

**OPEN** (hook must fire in 1.7–2.0s; reels play muted → text in frame 1):
- Cold open (best-shot-first) · Title card (name+dates) · Location/establisher reveal · **Animated WhatsApp message** (native to our data — strong, novel hook) · Countdown · Freeze-then-go (turn a photo kinetic).

**CLIMAX:** Drop-synced reveal (~60–70% in) · Build-then-burst · Speed-ramp/slow-mo hero · Quick-cut beat montage.

**END:** Group-photo hold + caption (default for memory) · Freeze-frame + names/date · Slow fade · "Made with" CTA card (~1.5s) · Loop-back-to-start (15s, drives replays) · "To be continued" (series).

---

## 7. Pattern schema (data model)

```ts
// A grammar = a resolved selection across the 4 layers. Stored, inspectable, overridable.
interface EditGrammar {
  archetype: "travel" | "celebration" | "crew" | "mood" | "diary" | "review";
  ordering: "chronological" | "thematic" | "hybrid";
  lengthTier: 15 | 30 | 60 | 90;          // seconds
  music: {
    profile: "edm" | "lofi" | "cinematic" | "hiphop" | "pop";
    cadenceBySection: Record<SectionKind, CadencePattern>; // intro→phrase_hold, chorus→on_beat_burst…
    climaxPattern: "ramp_hit" | "freeze_gap" | "speed_ramp" | "beat_montage" | "none";
    outro: "boundary_lock" | "decelerate";
    anticipationFrames: number;            // global cut phase offset (e.g. 2)
  };
  open: OpenPattern;
  end: EndPattern;
}

interface BeatSlot {
  role: "hook" | "establisher" | "rising" | "roll_call" | "peak" | "resolution" | "send_off" | "chapter";
  energy: "low" | "build" | "peak" | "winddown";
  mustCover?: string[];   // person ids this slot should feature (coverage as soft constraint)
}
type BeatSheet = BeatSlot[];   // produced by L1, pruned by L2
type CadencePattern = "phrase_hold" | "downbeat" | "half_bar" | "on_beat_burst";
```

**Selection flow:** `content → Gemini(archetype, ordering, open/end/climax suggestions) → rules(lengthTier prunes beat sheet; music analysis fills cadenceBySection + profile) → EditGrammar → deterministic compile → EditPlan`. The grammar is persisted so the editor can show/override each choice.

---

## 8. Three reference grammars (worked examples)

**A. Paros birthday, 30s, EDM** *(our current test trip)*
`archetype=celebration, ordering=chronological, tier=30`
beat sheet pruned to: hook(group) · gather · build · **the-moment(birthday)** · celebration · send-off(group) → ~12 shots.
music: intro=phrase_hold, verse=downbeat, build=ramp, drop=on_beat_burst; climax=ramp_hit on the birthday at the drop; outro=boundary_lock.
open=animated WhatsApp message; end=group-photo hold + names. ← *this is essentially what we hand-built, now expressed as a grammar.*

**B. Weekend city trip, 15s, pop**
`archetype=travel, ordering=chronological, tier=15`
hook(best shot) · 6× downbeat montage · 1 mini-peak · loop-back. No title card. open=cold; end=loop-back-to-start. climax=drop-synced reveal at ~70%.

**C. Long road trip, 90s, lo-fi**
`archetype=diary, ordering=hybrid, tier=90`
establisher → day chapters (each: chapter-title · moments · button) → soft crescendo → names/date freeze. music profile=lofi → **no drop hit-point**, phrase holds + dissolves, quiet shots held 3–4s. end=freeze-frame + date.

---

## 9. Open issues (must resolve in design, before build)

1. **Short-reel climax window** *(live bug — failing test `engine.test`):* on a short cut the music window is small and the drop can fall *outside* it, so there's no drop to land on. Rule needed: for 15s, prefer climax at ~60–70% of the cut (drop-synced reveal) rather than the track's literal drop; for 30s+, window must *include* the drop. → an L3 × L2 interaction.
2. **No-drop tracks (lo-fi/cinematic):** climaxPattern must support `none`/crescendo. Current code assumes a `boom`/drop exists.
3. **Coverage vs length conflict:** formal rule for who gets dropped when shots < people (priority: reaction score, recency, group shots bookend).
4. **Archetype mis-classification:** confidence threshold + safe fallback (Diary). How much does the editor let users override?
5. **Track catalog:** do we tag each catalog track with its profile (BPM/genre/sections) offline, so L3 is a lookup not a runtime analysis? (Probably yes.)
6. **"Two cuts from one timeline":** generate both a 15–30s shareable and a 60–90s keepsake by default?

---

## 10. Impact on current code (keep vs revert)

The in-flight changes are **validated by the research** and should be *kept as the seed of L3/L4*, not reverted — but generalized:

- ✅ **On-beat invariant** (`compile.ts` `onBeat()` + test) = Invariant 0. **Live now.** Keep permanently — all layers build on top of it.
- ✅ **Downbeat cutting** (`compile.ts`) = the "Downbeat cut" default pattern. Keep, but make cadence **per-section** (phrase-hold in intro, on-beat-burst in chorus), not one global rule.
- ✅ **Build-up stretches to the drop** = "accelerating ramp + drop hit-point." Keep; add the freeze-gap variant.
- ✅ **Short ~30s default, adjustable** = L2. Keep.
- ⚠️ **estSec window sizing** caused open-issue #1. Needs the L2×L3 climax rule before it's correct.
- 🔜 **Real progress feed** (worker `progress.json` + `/progress` + GeneratingView) — orthogonal to the grammar, already shipped, keep.

---

## 11. Proposed build phases (after this doc is approved)

1. **Schema + selection skeleton** — `EditGrammar` types, Gemini archetype classifier, rules engine; persist the grammar.
2. **L3 cadence engine** — per-section cadence + climax patterns + outro + anticipation offset (generalize current compile).
3. **L4 treatments** — open/climax/end pattern library.
4. **Track profiling** — offline-tag the catalog with music profiles.
5. **Reference grammars A/B/C** as integration tests on real exports.

---

### Sources
Music sync: beat2cut, bitcut, filmdaft, epikton (trailer pacing), nofilmschool glossary, premiumbeat (endings).
Short-form/length: opus.pro, inro.social, shortimize, we3media, vidpros, capcut, becreatives, envato.
Story arcs: motionedits, awaylands, animoto, shortgenius, examplesweb, driveeditor.
