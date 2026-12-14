"use client";
// Gemini-style live progress while the job runs the pipeline. Driven by the polled job state
// (uploaded → ingested → planned → previewed); the active step spins and cycles status lines.
import { useEffect, useState } from "react";
import type { JobState } from "@/lib/types";

const STEPS = [
  { label: "Reading your chat", subs: ["parsing messages…", "finding your photos…", "laying out a timeline…"] },
  { label: "Directing the edit", subs: ["picking your best moments…", "finding the emotional peak…", "writing captions from real messages…", "choosing the soundtrack…"] },
  { label: "Rendering your film", subs: ["cutting to the beat…", "landing the drop on your highlight…", "transitions, titles & color…", "almost there…"] },
];

// state → how many steps are complete.
const PROGRESS: Record<string, number> = { uploaded: 0, ingested: 1, planned: 2, previewed: 3, paid: 3, rendered: 3 };

export function ProcessingStatus({ state }: { state?: JobState }) {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), 2500);
    return () => clearInterval(id);
  }, []);

  if (state === "failed") {
    return (
      <div>
        <h2>Something went wrong</h2>
        <p className="muted">We couldn’t finish this film. Try again, or use fewer / different photos.</p>
      </div>
    );
  }

  const progress = state ? (PROGRESS[state] ?? 0) : 0;
  return (
    <div>
      <h2>Making your film… <span className="spinner" style={{ marginLeft: 6, verticalAlign: "middle" }} /></h2>
      <p className="muted" style={{ marginTop: 0 }}>This usually takes under a minute. You can keep this tab open.</p>
      <div style={{ display: "grid", gap: 16, marginTop: 16 }}>
        {STEPS.map((s, i) => {
          const status = progress > i ? "done" : progress === i ? "active" : "pending";
          return (
            <div key={i} style={{ display: "flex", gap: 12, alignItems: "flex-start", opacity: status === "pending" ? 0.45 : 1 }}>
              <div className={`step-icon ${status}`}>
                {status === "done" ? "✓" : status === "active" ? <span className="spinner" /> : i + 1}
              </div>
              <div>
                <div style={{ fontWeight: 600 }}>{s.label}</div>
                {status === "active" && <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>{s.subs[tick % s.subs.length]}</div>}
                {status === "done" && <div style={{ fontSize: 13, color: "var(--teal)", marginTop: 2 }}>done</div>}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
