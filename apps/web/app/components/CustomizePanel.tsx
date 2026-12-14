"use client";
// 3 pre-filled, skippable choices (design §6 step 5): vibe/template · music · length.
// The AI already chose; this just lets the user override.
import { useState } from "react";
import { api } from "@/lib/api";
import type { Template, Length } from "@/lib/types";

const TEMPLATES: { id: Template; label: string }[] = [
  { id: "cinematic", label: "Cinematic" },
  { id: "fun", label: "Fun" },
  { id: "nostalgic", label: "Nostalgic" },
];

export function CustomizePanel({ jobId, onDone }: { jobId: string; onDone: () => void }) {
  const [template, setTemplate] = useState<Template>("cinematic");
  const [length, setLength] = useState<Length>("short");
  const [busy, setBusy] = useState(false);

  async function apply() {
    setBusy(true);
    try { await api.customize(jobId, { template, length }); onDone(); }
    finally { setBusy(false); }
  }

  return (
    <section aria-label="Customize">
      <h2>Make it yours <small style={{ color: "#888" }}>(optional — already pre-filled)</small></h2>

      <fieldset>
        <legend>Vibe</legend>
        {TEMPLATES.map((t) => (
          <label key={t.id} style={{ marginRight: 12 }}>
            <input type="radio" name="tpl" checked={template === t.id} onChange={() => setTemplate(t.id)} /> {t.label}
          </label>
        ))}
      </fieldset>

      <fieldset>
        <legend>Length</legend>
        <label style={{ marginRight: 12 }}>
          <input type="radio" name="len" checked={length === "short"} onChange={() => setLength("short")} /> ~60s (free)
        </label>
        <label>
          <input type="radio" name="len" checked={length === "long"} onChange={() => setLength("long")} /> Up to 3 min (paid)
        </label>
      </fieldset>

      <button className="btn-primary" onClick={apply} disabled={busy}>{busy ? "Updating…" : "See my film →"}</button>
    </section>
  );
}
