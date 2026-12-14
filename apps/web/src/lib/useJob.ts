"use client";
import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import { PREVIEW_READY, type Job } from "./types";

// Poll a job until the preview is ready (or it fails). Playful status copy is derived from
// job.state by the caller via statusCopy(). Stops polling at a terminal/preview state.
export function useJob(jobId: string | null, intervalMs = 2500) {
  const [job, setJob] = useState<Job | null>(null);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    if (!jobId) return;
    let stopped = false;
    const tick = async () => {
      try {
        const j = await api.getJob(jobId);
        if (stopped) return;
        setJob(j);
        if (j.state === "failed" || PREVIEW_READY.includes(j.state)) {
          if (timer.current) clearInterval(timer.current);
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : "failed to load job");
      }
    };
    tick();
    timer.current = setInterval(tick, intervalMs);
    return () => {
      stopped = true;
      if (timer.current) clearInterval(timer.current);
    };
  }, [jobId, intervalMs]);

  return { job, error };
}
