"use client";
// REAL worker progress, smoothed — the numbers behind whatever surface is showing the wait.
//
// Lifted out of GeneratingView when the standalone progress PAGE was removed: a reel being made is
// something happening to the reel, so the wait belongs on the reel (and the editor), not on a
// screen of its own. The behaviour is unchanged, and it was worth keeping every bit of it:
//
//   · the displayed number ONLY ever eases toward a target — nothing writes it directly, so it can
//     never snap (the old "1→40 fast, then a leap to 50" that read as broken),
//   · the target drifts up on its own to cover the dead air between worker stages, capped below
//     100 so it never claims done early,
//   · progress and start time are persisted, because Android Chrome discards backgrounded tabs and
//     coming back to "1%, 0:00" reads as "it started over" when the worker never stopped.
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import type { Stats } from "@/lib/types";

export const PROGRESS_STAGES = [
  { at: 10, label: "Unpacking your trip" },
  { at: 20, label: "Reading chat & photos" },
  { at: 35, label: "Recognizing friends" },
  { at: 50, label: "Cutting to the beat" },
  { at: 80, label: "Polishing the cut" },
  { at: 90, label: "Rendering your reel" },
];

const genKey = (id?: string | null) => `tr-gen-${id ?? "anon"}`;
function loadGen(id?: string | null): { pct: number; t0: number } | null {
  try {
    const raw = localStorage.getItem(genKey(id));
    if (!raw) return null;
    const v = JSON.parse(raw);
    if (Date.now() - v.t0 > 15 * 60 * 1000) return null;   // stale — resuming an ancient timer read as "53:00, stuck"
    return v;
  } catch { return null; }
}

export interface JobProgress {
  pct: number;
  label: string;
  stats: Stats | null;
  elapsed: number;
  mmss: string;
  /** The stage the WORKER is actually in, for the checklist. Deliberately not derived from the
   *  eased number: that one drifts ahead to cover dead air, which had the list claiming
   *  "polishing" while the label underneath still said "reading your trip". */
  activeAt: number;
}

/** Poll + smooth a job's progress. Inert (and cheap) while `active` is false. */
export function useJobProgress(jobId?: string | null, active = true): JobProgress {
  const saved = typeof window !== "undefined" ? loadGen(jobId) : null;
  const [pct, setPct] = useState(saved?.pct ?? 1);
  const [serverPct, setServerPct] = useState(0);
  const [label, setLabel] = useState("Starting…");
  const [stats, setStats] = useState<Stats | null>(null);
  const startRef = useRef(saved?.t0 ?? Date.now());
  const [elapsed, setElapsed] = useState(() => Math.floor((Date.now() - startRef.current) / 1000));
  const target = useRef(Math.max(10, saved?.pct ?? 0));

  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => setElapsed(Math.floor((Date.now() - startRef.current) / 1000)), 1000);
    return () => clearInterval(id);
  }, [active]);

  useEffect(() => {
    if (!active) return;
    try { localStorage.setItem(genKey(jobId), JSON.stringify({ pct, t0: startRef.current })); } catch { /* private mode */ }
  }, [pct, jobId, active]);

  // The eased display: quick when far from the target, gentle when close, with a floor so it is
  // always visibly ticking.
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => setPct((p) => {
      const t = target.current;
      if (p >= t) return p;
      return +Math.min(t, p + Math.max(0.4, (t - p) * 0.13)).toFixed(1);
    }), 90);
    return () => clearInterval(id);
  }, [active]);

  // Self-drift, faster early to cover the upload→ingest handoff.
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => { target.current = Math.min(93, target.current + (target.current < 45 ? 2.4 : 0.5)); }, 700);
    return () => clearInterval(id);
  }, [active]);

  useEffect(() => {
    if (!jobId || !active) return;
    let stop = false;
    const tick = async () => {
      try {
        const p = await api.progress(jobId);
        if (!stop) { target.current = Math.max(target.current, p.pct); setLabel(p.label); setServerPct(p.pct); }
      } catch { /* keep polling */ }
    };
    tick();
    const id = setInterval(tick, 1500);
    return () => { stop = true; clearInterval(id); };
  }, [jobId, active]);

  useEffect(() => {
    if (!jobId || !active) return;
    let stop = false;
    const tick = () => api.stats(jobId).then((s) => { if (!stop && s.ready) setStats(s); }).catch(() => {});
    tick();
    const id = setInterval(tick, 2500);
    return () => { stop = true; clearInterval(id); };
  }, [jobId, active]);

  return {
    pct, label, stats, elapsed,
    mmss: `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, "0")}`,
    activeAt: ([...PROGRESS_STAGES].reverse().find((s) => s.at <= serverPct) ?? PROGRESS_STAGES[0]).at,
  };
}

/** Clear the persisted timer — call when the reel lands, so the next wait starts at zero. */
export function clearJobProgress(jobId?: string | null) {
  try { localStorage.removeItem(genKey(jobId)); } catch { /* private mode */ }
}
