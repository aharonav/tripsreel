# TripReel Phase-0 Quality-Spike POC — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Hand-build ONE beautiful, music-scored, beat-synced memory film in Remotion from a real trip's media — no AI, no backend, no upload pipeline — and judge whether the output is "clearly better than any auto-movie." This is the go/no-go gate for the whole product.

**Architecture:** A standalone Remotion (React→MP4) project. A hand-authored `EditPlan` JSON drives a pure `compileEditPlan()` function that resolves moments + a music beat-map into exact frame timings; a `<MemoryFilm>` composition renders the real media frame-by-frame (Ken Burns + kinetic captions + beat-locked cuts + audio). The `EditPlan` is the same contract the future AI will emit — proving the renderer here means later we only need the AI to *generate* good plans.

**Tech Stack:** Node 20+, TypeScript, Remotion 4.x, Vitest (unit tests), `web-audio-beat-detector` or a CLI beat tool for the beat-map, FFmpeg/ffprobe (bundled with Remotion) for render + verification.

## Global Constraints

- Runtime: **Node.js ≥ 20**, package manager **npm**.
- Language: **TypeScript**, strict mode on. All source under `src/`, tests colocated as `*.test.ts`.
- This is a **throwaway quality spike** — NO backend, NO AI calls, NO upload UI, NO auth. If a task tempts you toward pipeline/infra, stop: out of scope.
- Media is **real trip media supplied by the user** (Aharon's own WhatsApp export). Music is **one royalty-free track** (e.g. from Uppbeat/Pixabay free tier) — NOT a commercial pop song, even for a POC.
- Output target: vertical **1080×1920**, **30 fps**. POC renders a ~60 s cut.
- The `EditPlan` types defined in Task 2 are the canonical contract — later tasks MUST use those exact names/types.
- Frequent commits: one per task minimum.

---

### Task 1: Scaffold the Remotion + TypeScript + Vitest project

**Files:**
- Create: `package.json`, `tsconfig.json`, `remotion.config.ts`, `vitest.config.ts`
- Create: `src/Root.tsx` (Remotion composition registry), `src/index.ts` (Remotion entry)
- Create: `.gitignore`

**Interfaces:**
- Produces: a working Remotion project where `npx remotion render` produces an MP4, and `npx vitest run` runs tests.

- [ ] **Step 1: Initialize the project and install deps**

```bash
cd /home/ubuntu/tripreel
npm init -y
npm i react react-dom remotion @remotion/cli @remotion/transitions @remotion/media-utils
npm i -D typescript @types/react @types/react-dom vitest
```

- [ ] **Step 2: Write `tsconfig.json`**

```json
{
  "compilerOptions": {
    "target": "ES2020",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "jsx": "react-jsx",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "lib": ["DOM", "ES2020"]
  },
  "include": ["src"]
}
```

- [ ] **Step 3: Write `vitest.config.ts`**

```ts
import { defineConfig } from "vitest/config";
export default defineConfig({ test: { include: ["src/**/*.test.ts"] } });
```

- [ ] **Step 4: Write a placeholder composition so the toolchain renders**

`src/Root.tsx`:
```tsx
import { Composition } from "remotion";
import { AbsoluteFill } from "remotion";

const Hello: React.FC = () => (
  <AbsoluteFill style={{ backgroundColor: "black", color: "white", justifyContent: "center", alignItems: "center", fontSize: 80 }}>
    TripReel POC
  </AbsoluteFill>
);

export const RemotionRoot: React.FC = () => (
  <Composition id="Hello" component={Hello} durationInFrames={60} fps={30} width={1080} height={1920} />
);
```

`src/index.ts`:
```ts
import { registerRoot } from "remotion";
import { RemotionRoot } from "./Root";
registerRoot(RemotionRoot);
```

- [ ] **Step 5: Add `.gitignore`, render, and verify an MP4 is produced**

`.gitignore`:
```
node_modules/
out/
assets/private/
```

Run:
```bash
npx remotion render src/index.ts Hello out/hello.mp4
ls -la out/hello.mp4
```
Expected: `out/hello.mp4` exists, non-zero size.

- [ ] **Step 6: Commit**

```bash
git add -A && git commit -m "chore: scaffold Remotion + TS + Vitest POC project"
```

---

### Task 2: Define the `EditPlan` schema + validator (TDD)

**Files:**
- Create: `src/editplan/types.ts`
- Create: `src/editplan/validate.ts`
- Test: `src/editplan/validate.test.ts`

**Interfaces:**
- Produces:
  - `type KenBurns = "zoom_in" | "zoom_out" | "pan_left" | "pan_right" | "still"`
  - `type Transition = "hard_cut" | "fade" | "slide"`
  - `interface Moment { mediaId: string; role: "hook"|"journey"|"peak"|"send_off"; energy: "calm"|"warm"|"high"; kenBurns: KenBurns; transition: Transition; caption?: { text: string; style: "kinetic_pop"|"fade" }; snapToBeat?: boolean }`
  - `interface EditPlan { title: string; fps: number; width: number; height: number; music: string; moments: Moment[] }`
  - `function validateEditPlan(input: unknown): EditPlan` — returns the typed plan or throws `Error` with a descriptive message.

- [ ] **Step 1: Write the failing test**

`src/editplan/validate.test.ts`:
```ts
import { describe, it, expect } from "vitest";
import { validateEditPlan } from "./validate";

const valid = {
  title: "Barcelona 2026", fps: 30, width: 1080, height: 1920, music: "track.mp3",
  moments: [
    { mediaId: "m1", role: "hook", energy: "high", kenBurns: "zoom_in", transition: "hard_cut" },
    { mediaId: "m2", role: "peak", energy: "calm", kenBurns: "still", transition: "fade",
      caption: { text: "best day", style: "fade" }, snapToBeat: true },
  ],
};

describe("validateEditPlan", () => {
  it("accepts a well-formed plan", () => {
    const plan = validateEditPlan(valid);
    expect(plan.moments).toHaveLength(2);
    expect(plan.moments[1].caption?.text).toBe("best day");
  });
  it("rejects a plan with no moments", () => {
    expect(() => validateEditPlan({ ...valid, moments: [] })).toThrow(/at least one moment/i);
  });
  it("rejects an unknown kenBurns value", () => {
    const bad = { ...valid, moments: [{ ...valid.moments[0], kenBurns: "spin" }] };
    expect(() => validateEditPlan(bad)).toThrow(/kenBurns/i);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/editplan/validate.test.ts`
Expected: FAIL — cannot find module `./validate`.

- [ ] **Step 3: Write `types.ts` and minimal `validate.ts`**

`src/editplan/types.ts`:
```ts
export type KenBurns = "zoom_in" | "zoom_out" | "pan_left" | "pan_right" | "still";
export type Transition = "hard_cut" | "fade" | "slide";
export type Role = "hook" | "journey" | "peak" | "send_off";
export type Energy = "calm" | "warm" | "high";

export interface Caption { text: string; style: "kinetic_pop" | "fade"; }
export interface Moment {
  mediaId: string; role: Role; energy: Energy;
  kenBurns: KenBurns; transition: Transition;
  caption?: Caption; snapToBeat?: boolean;
}
export interface EditPlan {
  title: string; fps: number; width: number; height: number;
  music: string; moments: Moment[];
}
```

`src/editplan/validate.ts`:
```ts
import { EditPlan, KenBurns, Transition } from "./types";

const KB: KenBurns[] = ["zoom_in", "zoom_out", "pan_left", "pan_right", "still"];
const TR: Transition[] = ["hard_cut", "fade", "slide"];

export function validateEditPlan(input: unknown): EditPlan {
  const p = input as EditPlan;
  if (!p || typeof p !== "object") throw new Error("EditPlan must be an object");
  if (!Array.isArray(p.moments) || p.moments.length === 0)
    throw new Error("EditPlan must have at least one moment");
  for (const [i, m] of p.moments.entries()) {
    if (!m.mediaId) throw new Error(`moment[${i}] missing mediaId`);
    if (!KB.includes(m.kenBurns)) throw new Error(`moment[${i}] invalid kenBurns: ${m.kenBurns}`);
    if (!TR.includes(m.transition)) throw new Error(`moment[${i}] invalid transition: ${m.transition}`);
  }
  return p;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/editplan/validate.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: EditPlan schema + validator with tests"
```

---

### Task 3: Place real media + music, generate the beat-map (TDD on the loader)

**Files:**
- Create: `assets/private/media/` (user drops ~20–25 real trip photos/videos here)
- Create: `assets/private/music/track.mp3` (one royalty-free track)
- Create: `assets/private/beatmap.json` (generated)
- Create: `scripts/gen-beatmap.mjs`
- Create: `src/editplan/beatmap.ts`
- Test: `src/editplan/beatmap.test.ts`

**Interfaces:**
- Produces:
  - `interface BeatMap { durationSec: number; beats: number[] }` (beats = ascending second offsets)
  - `function loadBeatMap(json: unknown): BeatMap` — validates ascending, non-empty beats; throws otherwise.
  - `function nearestBeat(beats: number[], t: number): number` — returns the beat second closest to `t`.

- [ ] **Step 1: User places assets (manual prerequisite)**

Drop 20–25 real photos/short videos into `assets/private/media/` and one royalty-free track at `assets/private/music/track.mp3`. (These are gitignored — never committed.)

- [ ] **Step 2: Generate the beat-map with a script**

`scripts/gen-beatmap.mjs`:
```js
// Minimal beat-map generator. For the POC, if automated detection is unavailable,
// fall back to a fixed-BPM grid (set BPM to the track's tempo from any BPM-finder site).
import { writeFileSync } from "node:fs";
const BPM = Number(process.argv[2] ?? 120);
const DURATION = Number(process.argv[3] ?? 60);
const interval = 60 / BPM;
const beats = [];
for (let t = 0; t < DURATION; t += interval) beats.push(Number(t.toFixed(3)));
writeFileSync("assets/private/beatmap.json", JSON.stringify({ durationSec: DURATION, beats }, null, 2));
console.log(`wrote ${beats.length} beats @ ${BPM} BPM`);
```
Run (replace 120 with the track's real BPM): `node scripts/gen-beatmap.mjs 120 60`
Expected: `assets/private/beatmap.json` written. (A fixed-BPM grid is fine for a quality spike; real per-track detection comes in the product build.)

- [ ] **Step 3: Write the failing test**

`src/editplan/beatmap.test.ts`:
```ts
import { describe, it, expect } from "vitest";
import { loadBeatMap, nearestBeat } from "./beatmap";

describe("loadBeatMap", () => {
  it("loads ascending beats", () => {
    const bm = loadBeatMap({ durationSec: 4, beats: [0, 0.5, 1, 1.5] });
    expect(bm.beats).toHaveLength(4);
  });
  it("rejects non-ascending beats", () => {
    expect(() => loadBeatMap({ durationSec: 4, beats: [0, 1, 0.5] })).toThrow(/ascending/i);
  });
});
describe("nearestBeat", () => {
  it("snaps to the closest beat", () => {
    expect(nearestBeat([0, 0.5, 1, 1.5], 1.1)).toBe(1);
    expect(nearestBeat([0, 0.5, 1, 1.5], 1.3)).toBe(1.5);
  });
});
```

- [ ] **Step 4: Run test to verify it fails**

Run: `npx vitest run src/editplan/beatmap.test.ts`
Expected: FAIL — cannot find module `./beatmap`.

- [ ] **Step 5: Implement `beatmap.ts`**

```ts
export interface BeatMap { durationSec: number; beats: number[]; }

export function loadBeatMap(json: unknown): BeatMap {
  const b = json as BeatMap;
  if (!b || !Array.isArray(b.beats) || b.beats.length === 0)
    throw new Error("BeatMap must have non-empty beats");
  for (let i = 1; i < b.beats.length; i++)
    if (b.beats[i] <= b.beats[i - 1]) throw new Error("BeatMap beats must be strictly ascending");
  return b;
}

export function nearestBeat(beats: number[], t: number): number {
  return beats.reduce((best, cur) => Math.abs(cur - t) < Math.abs(best - t) ? cur : best, beats[0]);
}
```

- [ ] **Step 6: Run test to verify it passes**

Run: `npx vitest run src/editplan/beatmap.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 7: Commit (code only — assets stay gitignored)**

```bash
git add scripts/gen-beatmap.mjs src/editplan/beatmap.ts src/editplan/beatmap.test.ts
git commit -m "feat: beat-map loader + nearestBeat + generator script"
```

---

### Task 4: `compileEditPlan()` — resolve moments + beats into frame timings (TDD, the craft core)

**Files:**
- Create: `src/editplan/compile.ts`
- Test: `src/editplan/compile.test.ts`

**Interfaces:**
- Consumes: `EditPlan` (Task 2), `BeatMap`/`nearestBeat` (Task 3).
- Produces:
  - `interface Segment { mediaId: string; startFrame: number; durationFrames: number; kenBurns: KenBurns; transition: Transition; caption?: Caption }`
  - `interface CompiledFilm { fps: number; totalFrames: number; segments: Segment[] }`
  - `function compileEditPlan(plan: EditPlan, beats: number[]): CompiledFilm`
- Craft rules encoded (from spec §4):
  - base duration by energy: `high`→1.4 s, `warm`→3.0 s, `calm`→4.5 s; `hook`→clamp to 1.2 s; `peak`→min 4.5 s.
  - Segments are laid strictly back-to-back (gapless, no overlap): each `startFrame` = previous `startFrame + durationFrames`. The renderer (Task 7) uses `<Series>`, which sequences purely by `durationFrames` — so **beat-sync must be baked into durations, not into a free-floating `startFrame`.**
  - Beat-snapping (`snapToBeat`): to make the CUT INTO a moment land on a beat, find the next beat **at or after** the current cursor (forward-only — never snap backward, which would overlap), and **extend the PREVIOUS segment's `durationFrames`** to absorb the gap up to that beat. The snapped moment then starts exactly on the beat. A `snapToBeat` on the first moment is ignored (the hook starts at frame 0).

- [ ] **Step 1: Write the failing test**

`src/editplan/compile.test.ts`:
```ts
import { describe, it, expect } from "vitest";
import { compileEditPlan } from "./compile";
import { EditPlan } from "./types";

const plan: EditPlan = {
  title: "t", fps: 30, width: 1080, height: 1920, music: "track.mp3",
  moments: [
    { mediaId: "m1", role: "hook", energy: "high", kenBurns: "zoom_in", transition: "hard_cut" },
    { mediaId: "m2", role: "journey", energy: "warm", kenBurns: "pan_left", transition: "fade" },
    { mediaId: "m3", role: "peak", energy: "calm", kenBurns: "still", transition: "fade", snapToBeat: true,
      caption: { text: "best day", style: "fade" } },
  ],
};
const beats = Array.from({ length: 30 }, (_, i) => i * 0.5); // 0,0.5,1,...

describe("compileEditPlan", () => {
  it("clamps the hook to 1.2s (36 frames)", () => {
    const f = compileEditPlan(plan, beats);
    expect(f.segments[0].durationFrames).toBe(36);
  });
  it("gives the peak at least 4.5s (135 frames)", () => {
    const f = compileEditPlan(plan, beats);
    expect(f.segments[2].durationFrames).toBeGreaterThanOrEqual(135);
  });
  it("snaps the snapToBeat cut FORWARD onto a beat frame (never backward)", () => {
    const f = compileEditPlan(plan, beats);
    // beats every 0.5s = every 15 frames; start lands on a beat
    expect(f.segments[2].startFrame % 15).toBe(0);
    // forward-only: the snapped start is at/after the un-snapped cursor (36 + 90 = 126)
    expect(f.segments[2].startFrame).toBeGreaterThanOrEqual(126);
  });
  it("absorbs the snap gap by extending the PREVIOUS segment (m2 base is 90 frames)", () => {
    const f = compileEditPlan(plan, beats);
    expect(f.segments[1].durationFrames).toBeGreaterThan(90);
  });
  it("lays segments back-to-back with no gaps or overlaps", () => {
    const f = compileEditPlan(plan, beats);
    for (let i = 1; i < f.segments.length; i++) {
      expect(f.segments[i].startFrame).toBe(
        f.segments[i - 1].startFrame + f.segments[i - 1].durationFrames
      );
    }
  });
  it("totalFrames equals the end of the last segment", () => {
    const f = compileEditPlan(plan, beats);
    const last = f.segments[f.segments.length - 1];
    expect(f.totalFrames).toBe(last.startFrame + last.durationFrames);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/editplan/compile.test.ts`
Expected: FAIL — cannot find module `./compile`.

- [ ] **Step 3: Implement `compile.ts`**

```ts
import { EditPlan, Caption, KenBurns, Transition } from "./types";

export interface Segment {
  mediaId: string; startFrame: number; durationFrames: number;
  kenBurns: KenBurns; transition: Transition; caption?: Caption;
}
export interface CompiledFilm { fps: number; totalFrames: number; segments: Segment[]; }

const BASE_SEC: Record<string, number> = { high: 1.4, warm: 3.0, calm: 4.5 };

// First beat at or after time `t` (seconds); null if none. Forward-only — never
// returns a beat before `t`, so a snap can never move a cut backward into overlap.
function nextBeatAtOrAfter(beats: number[], t: number): number | null {
  for (const b of beats) if (b >= t - 1e-9) return b;
  return null;
}

export function compileEditPlan(plan: EditPlan, beats: number[]): CompiledFilm {
  const fps = plan.fps;
  const segments: Segment[] = [];
  let cursor = 0; // frames; always == sum of durations so far (gapless)
  for (const m of plan.moments) {
    // Beat-snap the CUT INTO this moment by extending the PREVIOUS segment so the
    // cursor lands on the next beat (forward only). Series renders by duration, so
    // baking the snap into the prior duration is what actually moves the cut.
    if (m.snapToBeat && segments.length > 0) {
      const beat = nextBeatAtOrAfter(beats, cursor / fps);
      if (beat !== null) {
        const targetFrame = Math.round(beat * fps);
        const extra = targetFrame - cursor;
        if (extra > 0) {
          segments[segments.length - 1].durationFrames += extra;
          cursor = targetFrame;
        }
      }
    }
    let sec = BASE_SEC[m.energy] ?? 3.0;
    if (m.role === "hook") sec = 1.2;
    if (m.role === "peak") sec = Math.max(sec, 4.5);
    const durationFrames = Math.round(sec * fps);
    segments.push({ mediaId: m.mediaId, startFrame: cursor, durationFrames,
      kenBurns: m.kenBurns, transition: m.transition, caption: m.caption });
    cursor += durationFrames;
  }
  const last = segments[segments.length - 1];
  return { fps, totalFrames: last.startFrame + last.durationFrames, segments };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/editplan/compile.test.ts`
Expected: PASS (6 tests).

- [ ] **Step 5: Commit**

```bash
git add src/editplan/compile.ts src/editplan/compile.test.ts
git commit -m "feat: compileEditPlan resolves moments+beats into frame segments"
```

---

### Task 5: Ken Burns transform helper (TDD on the math)

**Files:**
- Create: `src/render/kenburns.ts`
- Test: `src/render/kenburns.test.ts`

**Interfaces:**
- Produces: `function kenBurnsTransform(kind: KenBurns, progress: number): { scale: number; x: number; y: number }` where `progress` ∈ [0,1].

- [ ] **Step 1: Write the failing test**

`src/render/kenburns.test.ts`:
```ts
import { describe, it, expect } from "vitest";
import { kenBurnsTransform } from "./kenburns";

describe("kenBurnsTransform", () => {
  it("zoom_in grows scale from 1.0 to ~1.12", () => {
    expect(kenBurnsTransform("zoom_in", 0).scale).toBeCloseTo(1.0, 2);
    expect(kenBurnsTransform("zoom_in", 1).scale).toBeCloseTo(1.12, 2);
  });
  it("still never moves or scales", () => {
    const a = kenBurnsTransform("still", 0), b = kenBurnsTransform("still", 1);
    expect(a).toEqual(b);
    expect(b).toEqual({ scale: 1, x: 0, y: 0 });
  });
  it("pan_left moves x negative over progress", () => {
    expect(kenBurnsTransform("pan_left", 1).x).toBeLessThan(0);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/render/kenburns.test.ts`
Expected: FAIL — cannot find module `./kenburns`.

- [ ] **Step 3: Implement `kenburns.ts`**

```ts
import { KenBurns } from "../editplan/types";

const PAN = 60; // px of travel
export function kenBurnsTransform(kind: KenBurns, p: number): { scale: number; x: number; y: number } {
  switch (kind) {
    case "zoom_in": return { scale: 1 + 0.12 * p, x: 0, y: 0 };
    case "zoom_out": return { scale: 1.12 - 0.12 * p, x: 0, y: 0 };
    case "pan_left": return { scale: 1.08, x: -PAN * p, y: 0 };
    case "pan_right": return { scale: 1.08, x: PAN * p, y: 0 };
    case "still": default: return { scale: 1, x: 0, y: 0 };
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/render/kenburns.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add src/render/kenburns.ts src/render/kenburns.test.ts
git commit -m "feat: Ken Burns transform helper"
```

---

### Task 6: Render components — `KenBurnsImage` + `Caption`

**Files:**
- Create: `src/render/KenBurnsImage.tsx`
- Create: `src/render/Caption.tsx`

**Interfaces:**
- Consumes: `kenBurnsTransform` (Task 5), Remotion `useCurrentFrame`, `interpolate`, `spring`.
- Produces:
  - `KenBurnsImage: React.FC<{ src: string; kind: KenBurns; durationFrames: number }>`
  - `Caption: React.FC<{ text: string; style: "kinetic_pop" | "fade" }>`
- These are visual components verified by the render in Task 8 (no unit test — Remotion components are validated by rendered output).

- [ ] **Step 1: Implement `KenBurnsImage.tsx`**

```tsx
import { AbsoluteFill, Img, useCurrentFrame } from "remotion";
import { kenBurnsTransform } from "./kenburns";
import { KenBurns } from "../editplan/types";

export const KenBurnsImage: React.FC<{ src: string; kind: KenBurns; durationFrames: number }> = ({ src, kind, durationFrames }) => {
  const frame = useCurrentFrame();
  const p = Math.min(1, frame / Math.max(1, durationFrames));
  const { scale, x, y } = kenBurnsTransform(kind, p);
  return (
    <AbsoluteFill style={{ backgroundColor: "black", overflow: "hidden" }}>
      <Img src={src} style={{ width: "100%", height: "100%", objectFit: "cover",
        transform: `scale(${scale}) translate(${x}px, ${y}px)` }} />
    </AbsoluteFill>
  );
};
```

- [ ] **Step 2: Implement `Caption.tsx`**

```tsx
import { useCurrentFrame, interpolate, spring, useVideoConfig, AbsoluteFill } from "remotion";

export const Caption: React.FC<{ text: string; style: "kinetic_pop" | "fade" }> = ({ text, style }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const enter = style === "kinetic_pop"
    ? spring({ frame, fps, config: { damping: 12 } })
    : interpolate(frame, [0, 15], [0, 1], { extrapolateRight: "clamp" });
  return (
    <AbsoluteFill style={{ justifyContent: "flex-end", alignItems: "center", padding: 120 }}>
      <div style={{
        color: "white", fontSize: 64, fontWeight: 800, textAlign: "center",
        textShadow: "0 4px 24px rgba(0,0,0,0.6)",
        opacity: style === "fade" ? enter : 1,
        transform: style === "kinetic_pop" ? `scale(${enter})` : "none",
      }}>{text}</div>
    </AbsoluteFill>
  );
};
```

- [ ] **Step 3: Type-check and commit**

Run: `npx tsc --noEmit`
Expected: no errors.
```bash
git add src/render/KenBurnsImage.tsx src/render/Caption.tsx
git commit -m "feat: KenBurnsImage + kinetic Caption components"
```

---

### Task 7: `<MemoryFilm>` composition — map compiled segments to Remotion + audio

**Files:**
- Create: `src/render/MemoryFilm.tsx`
- Modify: `src/Root.tsx` (register the real composition; dynamic duration)

**Interfaces:**
- Consumes: `CompiledFilm` (Task 4), `KenBurnsImage` + `Caption` (Task 6), Remotion `Series`, `Audio`, `staticFile`, `@remotion/transitions`.
- Produces: `MemoryFilm: React.FC<{ film: CompiledFilm; mediaMap: Record<string,string>; musicSrc: string; watermark: boolean }>`.
- NOTE on beat-sync: `<Series>` sequences clips purely by each segment's `durationFrames` (it ignores `startFrame`). This is correct here because Task 4 bakes the beat-snap into the durations (it extends the prior segment so the next cut lands on a beat). The compiled `startFrame` values are gapless by construction and used only for `totalFrames`/tests — do not try to position clips by `startFrame`.

- [ ] **Step 1: Implement `MemoryFilm.tsx`**

```tsx
import { AbsoluteFill, Audio, Series, staticFile } from "remotion";
import { CompiledFilm } from "../editplan/compile";
import { KenBurnsImage } from "./KenBurnsImage";
import { Caption } from "./Caption";

export const MemoryFilm: React.FC<{
  film: CompiledFilm; mediaMap: Record<string, string>; musicSrc: string; watermark: boolean;
}> = ({ film, mediaMap, musicSrc, watermark }) => (
  <AbsoluteFill style={{ backgroundColor: "black" }}>
    <Audio src={staticFile(musicSrc)} />
    <Series>
      {film.segments.map((s, i) => (
        <Series.Sequence durationInFrames={s.durationFrames} key={i}>
          <KenBurnsImage src={staticFile(mediaMap[s.mediaId])} kind={s.kenBurns} durationFrames={s.durationFrames} />
          {s.caption && <Caption text={s.caption.text} style={s.caption.style} />}
        </Series.Sequence>
      ))}
    </Series>
    {watermark && (
      <AbsoluteFill style={{ justifyContent: "center", alignItems: "center" }}>
        <div style={{ color: "rgba(255,255,255,0.35)", fontSize: 40, fontWeight: 700 }}>TripReel</div>
      </AbsoluteFill>
    )}
  </AbsoluteFill>
);
```

- [ ] **Step 2: Register the composition in `Root.tsx` with dynamic metadata**

Replace `src/Root.tsx`:
```tsx
import { Composition, staticFile } from "remotion";
import { MemoryFilm } from "./render/MemoryFilm";
import { compileEditPlan } from "./editplan/compile";
import { validateEditPlan } from "./editplan/validate";
import { loadBeatMap } from "./editplan/beatmap";
import plan from "../assets/private/editplan.json";
import beatmapJson from "../assets/private/beatmap.json";
import mediaMap from "../assets/private/mediamap.json";

export const RemotionRoot: React.FC = () => {
  const editPlan = validateEditPlan(plan);
  const beats = loadBeatMap(beatmapJson).beats;
  const film = compileEditPlan(editPlan, beats);
  return (
    <Composition
      id="MemoryFilm"
      component={MemoryFilm}
      durationInFrames={film.totalFrames}
      fps={editPlan.fps}
      width={editPlan.width}
      height={editPlan.height}
      defaultProps={{ film, mediaMap: mediaMap as Record<string,string>, musicSrc: editPlan.music, watermark: true }}
    />
  );
};
```

- [ ] **Step 3: Enable JSON imports + staticFile dir; type-check**

Add to `tsconfig.json` compilerOptions: `"resolveJsonModule": true`.
Ensure `assets/private/` media is reachable by `staticFile` — set Remotion's public dir in `remotion.config.ts`:
```ts
import { Config } from "@remotion/cli/config";
Config.setPublicDir("assets/private");
```
(Then `mediamap.json` values and `music` are paths relative to `assets/private/`.)

Run: `npx tsc --noEmit`
Expected: no errors (will error if `editplan.json` / `mediamap.json` absent — created in Task 8).

- [ ] **Step 4: Commit**

```bash
git add src/render/MemoryFilm.tsx src/Root.tsx tsconfig.json remotion.config.ts
git commit -m "feat: MemoryFilm composition wired to compiled EditPlan + audio + watermark"
```

---

### Task 8: Hand-author the EditPlan for the real trip (the creative act)

**Files:**
- Create: `assets/private/mediamap.json` (mediaId → filename)
- Create: `assets/private/editplan.json` (the hand-crafted edit)

**Interfaces:**
- Consumes: media in `assets/private/media/`, `EditPlan` shape (Task 2).
- Produces: a concrete `editplan.json` that the composition renders.

- [ ] **Step 1: Build the media map**

Fastest path — run the export helper on your WhatsApp `.zip`; it extracts media into `assets/private/media/` (chronological), copies `_chat.txt` to `assets/private/chat.txt`, and writes a full `mediamap.json` stub:
```bash
node scripts/unzip-export.mjs /path/to/WhatsApp-export.zip
```
Then **trim `assets/private/mediamap.json` to your ~20–25 best moments** (delete the rest; renumber `m1..mN` if you like). It looks like (paths relative to `assets/private/`):
```json
{ "m1": "media/IMG-20260602-WA0001.jpg", "m2": "media/VID-20260602-WA0003.mp4", "m3": "media/IMG-20260603-WA0005.jpg" }
```

- [ ] **Step 2: Hand-craft the edit applying the craft rules (spec §4)**

`assets/private/editplan.json` — author the arc deliberately: **open on the strongest moment (hook)**, build through the journey, land the **emotional peak with a caption snapped to a beat**, end on a **send-off**. Vary kenBurns; add 3–6 captions using real chat lines; mark 1–3 key cuts `snapToBeat`. Example skeleton (expand to ~20–25 moments to fill ~60 s):
```json
{
  "title": "Our Trip",
  "fps": 30, "width": 1080, "height": 1920,
  "music": "music/track.mp3",
  "moments": [
    { "mediaId": "m1", "role": "hook", "energy": "high", "kenBurns": "zoom_in", "transition": "hard_cut" },
    { "mediaId": "m2", "role": "journey", "energy": "warm", "kenBurns": "pan_left", "transition": "fade",
      "caption": { "text": "day one and already chaos", "style": "kinetic_pop" }, "snapToBeat": true },
    { "mediaId": "m3", "role": "peak", "energy": "calm", "kenBurns": "still", "transition": "fade",
      "caption": { "text": "never leaving this place", "style": "fade" }, "snapToBeat": true }
  ]
}
```

- [ ] **Step 3: Validate the plan compiles cleanly**

Run: `npx tsc --noEmit && npx vitest run`
Expected: type-check clean; all unit tests still PASS.

- [ ] **Step 4: Commit (plan + mediamap are gitignored under assets/private; commit a sanitized copy instead)**

```bash
mkdir -p docs/superpowers/poc-samples
cp assets/private/editplan.json docs/superpowers/poc-samples/editplan.example.json
git add docs/superpowers/poc-samples/editplan.example.json
git commit -m "docs: sample hand-authored EditPlan for the POC trip"
```

---

### Task 9: Render preview (watermarked, low-res) + HD, and verify outputs

**Files:**
- Create: `out/preview.mp4`, `out/hd.mp4` (gitignored)

**Interfaces:**
- Consumes: the registered `MemoryFilm` composition.
- Produces: two MP4s; verified with ffprobe for resolution/duration.

- [ ] **Step 1: Render the watermarked preview (low-res)**

Run:
```bash
npx remotion render src/index.ts MemoryFilm out/preview.mp4 --scale=0.5 --crf=28
```
Expected: `out/preview.mp4` produced.

- [ ] **Step 2: Render the HD version (no watermark)**

Temporarily set `watermark: false` in `Root.tsx` defaultProps, then:
```bash
npx remotion render src/index.ts MemoryFilm out/hd.mp4 --crf=18
```
Expected: `out/hd.mp4` produced.

- [ ] **Step 3: Verify resolution and duration with ffprobe**

Run:
```bash
npx remotion ffprobe out/hd.mp4 2>&1 | grep -E "width|height|duration" || ffprobe -v error -show_entries stream=width,height -show_entries format=duration out/hd.mp4
```
Expected: width=1080, height=1920, duration ≈ your total (~45–75 s).

- [ ] **Step 4: Commit the render commands as a script (not the videos)**

`scripts/render.sh`:
```bash
#!/usr/bin/env bash
set -euo pipefail
npx remotion render src/index.ts MemoryFilm out/preview.mp4 --scale=0.5 --crf=28
npx remotion render src/index.ts MemoryFilm out/hd.mp4 --crf=18
```
```bash
chmod +x scripts/render.sh
git add scripts/render.sh
git commit -m "chore: render script for preview + HD"
```

---

### Task 10: Quality judgment gate (go/no-go — the whole point)

**Files:**
- Create: `docs/superpowers/poc-samples/VERDICT.md`

**Interfaces:**
- Consumes: `out/hd.mp4`, `out/preview.mp4`.
- Produces: a written go/no-go verdict against the spec's quality bar.

- [ ] **Step 1: Watch both renders end-to-end (ideally on a phone, since that's the target)**

Open `out/hd.mp4` and `out/preview.mp4`. Watch fully, with sound.

- [ ] **Step 2: Score against the spec's quality bar and failure-mode checklist (spec §4)**

For each, mark pass/fail and a note:
- Hook lands in first 5–6 s (opens on a strong moment, not a title card)?
- Pacing varies (not metronomic)? Hero/peak shots breathe?
- Cuts feel locked to the music on the marked beats?
- Captions (real chat lines) feel meaningful, not redundant?
- No junk media (blur/dupes/screenshots) on screen?
- Overall: **"clearly better than any auto-movie / on par with a competent editor's first draft"?**

- [ ] **Step 3: Get 2–3 other people to watch and react (taste is subjective — don't self-grade alone)**

Note their unprompted reactions ("whoa" vs. "meh").

- [ ] **Step 4: Write the verdict**

`docs/superpowers/poc-samples/VERDICT.md`:
```markdown
# Phase-0 POC Verdict — <date>

**Quality bar:** clearly better than any auto-movie / competent editor's first draft.

## Checklist
- Hook: <pass/fail> — <note>
- Pacing variety: <pass/fail> — <note>
- Beat-locked cuts: <pass/fail> — <note>
- Captions meaningful: <pass/fail> — <note>
- No junk media: <pass/fail> — <note>

## Outside reactions
- <person>: <reaction>

## Decision
- [ ] GO — ceiling proven; proceed to build the engine (spec §9 phase 1). The AI's only job is to approximate plans like this.
- [ ] NO-GO — output not beautiful. Fix templates/music/craft and re-spike BEFORE building the pipeline. Specific gaps: <...>
```

- [ ] **Step 5: Commit the verdict**

```bash
git add docs/superpowers/poc-samples/VERDICT.md
git commit -m "docs: Phase-0 POC quality verdict + go/no-go decision"
```

---

## Self-Review

**Spec coverage (against design §4 Phase-0 + §3 EditPlan contract):**
- Hand-built Remotion edit, no AI/backend → Tasks 1,6–9 ✓
- `EditPlan` as the canonical contract → Task 2 (same types the AI will later emit) ✓
- Beat-synced cuts → Tasks 3,4 ✓
- Variable pacing / hook / peak craft rules → Task 4 ✓
- Ken Burns + kinetic real-message captions → Tasks 5,6 ✓
- Watermarked preview + HD, vertical 1080×1920 → Tasks 7,9 ✓
- Real media + royalty-free (non-commercial) music → Task 3 + Global Constraints ✓
- Quality go/no-go judgment → Task 10 ✓
- Out of scope (no pipeline/AI/upload) → Global Constraints ✓

**Placeholder scan:** No "TBD/TODO/handle edge cases" — every code step has real code; the only intentionally-user-supplied items (real media, real BPM, the hand-authored edit) are flagged as manual prerequisites, which is correct for a creative spike.

**Type consistency:** `EditPlan`/`Moment`/`Caption`/`KenBurns`/`Transition` (Task 2) used verbatim in Tasks 4–7. `CompiledFilm`/`Segment` (Task 4) consumed by Task 7. `BeatMap`/`nearestBeat` (Task 3) consumed by Task 4. `kenBurnsTransform` (Task 5) consumed by Task 6. Consistent.
