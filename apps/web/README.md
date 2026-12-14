# TripReel web client

Next.js (App Router) consumer flow: **LAND → export → upload → add photos → customize →
preview → unlock → share** (design spec §6). AI pre-fills everything; the preview is never
gated; the shared clip carries a "make your own" CTA (the viral loop).

## Structure
- `app/page.tsx` — landing (auto-playing example clip = #1 conversion lever)
- `app/create/page.tsx` — the wizard orchestrator (`src/lib/wizard.ts` holds the pure step logic)
- `app/clip/[id]/page.tsx` — shared clip landing + "make your own"
- `app/library/page.tsx` — saved clips
- `app/components/*` — UploadDropzone, ExportInstructions, **AddPhotos** (add-photos-after-zip), CustomizePanel, PreviewPlayer, Paywall, ShareBar
- `src/lib/api.ts` — typed REST client; `src/lib/types.ts` — mirrors the API schemas; `src/lib/useJob.ts` — status polling

## Run
```bash
npm install
cp .env.example .env.local   # set NEXT_PUBLIC_API_BASE
npm run dev                  # http://localhost:3000
npm test                    # vitest (api client + wizard logic)
```

Talks to the FastAPI backend (`services/api`) over REST; uploads go straight to S3 via
presigned PUTs. The whole stack runs via `docker compose up` from the repo root.
