# TripReel

Turn a friend group's exported WhatsApp chat into a beautifully edited, music-scored **memory film** — web-first, freemium, pay-per-clip.

> Full product design: [`docs/superpowers/specs/2026-06-18-tripreel-design.md`](docs/superpowers/specs/2026-06-18-tripreel-design.md)

## The pipeline (each stage is an isolated, independently-testable contract)

```
 .zip ─▶ [Ingest] ─▶ Timeline ─▶ [Story Intelligence] ─▶ StoryBrief ─▶ [Story Engine] ─▶ EditPlan ─▶ [Render] ─▶ MP4
         parse,                   AI understanding         the trip's      curation +        deterministic   Remotion
         media-match,             (swappable provider)     understanding   craft rules       render contract  frame-by-frame
         EXIF place,                                                       (swappable LLM)
         quality-gate
```

The **`EditPlan` is the contract** between AI and rendering: AI decides *what* (which moments, order, captions, energy, vibe); code decides *how* (timings, transitions, Ken Burns, beat-syncs, the drop). Either side is swappable without touching the other. The LLM provider is hidden behind the `StoryEngine`/`StoryIntelligence` boundary (the moat — never "powered by <vendor>").

## Repository layout

| Path | What | Status |
|---|---|---|
| `src/editplan/` | `EditPlan` schema + validate + beat-locked `compile` (media-type & nat-sound aware) | ✅ built + tested |
| `src/ingest/` | WhatsApp `.zip` → `Timeline`: locale-tolerant parser, media-type, EXIF/filename/message placement, quality gate, reply-proximity, **add-photos merge** | ✅ built + tested |
| `src/storybrief/` | Story Intelligence: `Timeline` → `StoryBrief` (swappable `BriefProvider`, deterministic heuristic default) | ✅ built + tested |
| `src/story/` | Story Engine: `StoryBrief` → `Curation` → `EditPlan` (swappable `LLMProvider`, deterministic `RulesProvider` default) | ✅ built + tested |
| `src/render/` | Remotion composition: Ken Burns, captions, the drop, **video (`OffthreadVideo`) + nat-sound audio mixing** | 🟡 wiring |
| `apps/web/` | Next.js client: upload → customize → preview → unlock → share | 🟡 scaffold |
| `services/api/` | FastAPI + workers: job state machine, Stripe, Postgres, Redis/ARQ, S3 | 🟡 scaffold |
| `scripts/` | librosa MIR (beats/onsets/drop), beat-map + audio tooling | ✅ Phase-0 |

## Key product decisions baked in

- **Media types:** photos **and** video **and** voice. Video holds steady (no Ken Burns), plays muted under the bed by default. **Nat-sound** (a clip's own audio / a voice note — the birthday singing, a toast) is featured on a layer that **ducks the music**, most powerfully on the drop.
- **Add more photos after the `.zip`:** the best shots sit unsent in camera rolls. Users add their own (v1, instant); the data model is **collab-ready** for a future "drop your photos" collection link. Photos place by **EXIF** — and counterintuitively, added camera-roll photos place *better* than chat media, because **WhatsApp strips EXIF on send**.
- **Honest "reactions":** WhatsApp text exports have **no** real replies/reactions/forwards — those are inferred by **time-proximity**, and every caption records its provenance (`matchedBy`).

## Develop

```bash
npm install
npx vitest run        # full test suite (engine + ingest + storybrief)
npx tsc --noEmit      # typecheck
```

Per-app setup lives in each app's README (`apps/web/README.md`, `services/api/README.md`).

## Quality gate

`npx tsc --noEmit` and `npx vitest run` must both pass before any change is considered done. Safe build/test commands are pre-approved in `.claude/settings.json`.
