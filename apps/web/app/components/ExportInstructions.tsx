"use client";
// The export step — the #1 drop-off point, so it gets loving, platform-specific steps.
// WhatsApp first (the beachhead). Animated highlight on the active step.
import { useState } from "react";

const PLATFORMS = {
  whatsapp: {
    label: "WhatsApp",
    steps: [
      "Open the group chat",
      "Tap the group name → Export Chat",
      'Choose "Attach Media"',
      "Save the .zip and upload it here",
    ],
  },
  telegram: {
    label: "Telegram (soon)",
    steps: ["Coming soon — Telegram import is a fast-follow."],
  },
} as const;

export function ExportInstructions({ onDone }: { onDone: () => void }) {
  const [platform, setPlatform] = useState<keyof typeof PLATFORMS>("whatsapp");
  const p = PLATFORMS[platform];
  return (
    <section aria-label="Export your chat">
      <h2>Export your chat (with media)</h2>
      <div role="tablist" style={{ display: "flex", gap: 8, marginBottom: 12 }}>
        {Object.entries(PLATFORMS).map(([k, v]) => (
          <button key={k} role="tab" aria-selected={platform === k}
            onClick={() => setPlatform(k as keyof typeof PLATFORMS)}>{v.label}</button>
        ))}
      </div>
      <ol>
        {p.steps.map((s, i) => <li key={i} style={{ margin: "8px 0" }}>{s}</li>)}
      </ol>
      <button className="btn-primary" onClick={onDone}>I have my .zip →</button>
    </section>
  );
}
