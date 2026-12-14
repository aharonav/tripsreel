"use client";
// Advanced selection (Pro, design §3): the grid of every shot with the AI's include/exclude
// + must-includes pre-marked. The user toggles shots in/out, pins must-keeps, and edits
// captions; "Apply" submits the edits and the engine re-flows the cut (no extra LLM call).
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import type { GridItem, SelectionEdits } from "@/lib/types";

export function SelectionGrid({ jobId, onApplied }: { jobId: string; onApplied: () => void }) {
  const [items, setItems] = useState<GridItem[] | null>(null);
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [pinned, setPinned] = useState<Set<string>>(new Set());
  const [captions, setCaptions] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    api.getGrid(jobId)
      .then((g) => { setItems(g); setExcluded(new Set(g.filter((x) => !x.included && !x.greyed).map((x) => x.mediaId))); })
      .catch((e) => setErr(String(e)));
  }, [jobId]);

  if (err) return <p role="alert">Couldn’t load the grid: {err}</p>;
  if (!items) return <p>Loading your shots…</p>;

  // A shot is in the cut if it started included and wasn't excluded, or was pinned back in.
  const inCut = (it: GridItem) => pinned.has(it.mediaId) || (it.included && !excluded.has(it.mediaId));

  function toggle(it: GridItem) {
    const id = it.mediaId;
    if (inCut(it)) { // drop it
      setPinned((p) => { const n = new Set(p); n.delete(id); return n; });
      if (it.included) setExcluded((e) => new Set(e).add(id));
    } else { // bring it back
      setExcluded((e) => { const n = new Set(e); n.delete(id); return n; });
      if (!it.included) setPinned((p) => new Set(p).add(id)); // re-add a quality-dropped/extra shot
    }
  }

  function togglePin(id: string) {
    setPinned((p) => { const n = new Set(p); n.has(id) ? n.delete(id) : n.add(id); return n; });
  }

  async function apply() {
    setBusy(true);
    try {
      const edits: SelectionEdits = {
        exclude: [...excluded],
        pin: [...pinned],
        captions: Object.fromEntries(Object.entries(captions).map(([k, v]) => [k, v.trim() === "" ? null : v])),
      };
      await api.select(jobId, edits);
      onApplied();
    } catch (e) { setErr(String(e)); }
    finally { setBusy(false); }
  }

  const keptCount = items.filter(inCut).length;

  return (
    <section aria-label="Advanced selection">
      <h2>Fine-tune your cut <small style={{ color: "#888" }}>(Pro — {keptCount} shots in the film)</small></h2>
      <p style={{ color: "#888", fontSize: 13 }}>
        The AI pre-picked the best shots. Tap to add/remove, ★ to lock a must-keep, or edit a caption.
      </p>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(160px, 1fr))", gap: 10 }}>
        {items.map((it) => {
          const kept = inCut(it);
          return (
            <div key={it.mediaId} style={{
              border: `2px solid ${kept ? "#5ad1b0" : "#333"}`, borderRadius: 10, padding: 8,
              opacity: it.greyed && !kept ? 0.5 : 1, background: "#111", color: "#eee", fontSize: 12,
            }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <button onClick={() => toggle(it)} aria-pressed={kept}
                  style={{ fontSize: 12, padding: "5px 12px", background: kept ? "rgba(90,209,176,0.15)" : undefined, borderColor: kept ? "var(--teal)" : undefined, color: kept ? "var(--teal)" : undefined }}>
                  {kept ? "✓ In" : "+ Add"}
                </button>
                <button onClick={() => togglePin(it.mediaId)} aria-label="must-keep"
                  title="Lock as a must-keep"
                  style={{ color: pinned.has(it.mediaId) || it.mustInclude ? "#ffd43b" : "#666", background: "none", border: "none", fontSize: 16, cursor: "pointer" }}>★</button>
              </div>
              <div style={{ margin: "6px 0", height: 90, display: "flex", alignItems: "center", justifyContent: "center", background: "#000", borderRadius: 6, overflow: "hidden", textAlign: "center", padding: 4 }}>
                {it.thumb_url ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={it.thumb_url} alt={it.file ?? it.mediaId} loading="lazy"
                    onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = "none"; }}
                    style={{ maxHeight: "100%", maxWidth: "100%", objectFit: "cover", filter: kept ? "none" : "grayscale(1)" }} />
                ) : (
                  <span style={{ wordBreak: "break-all" }}>{it.file ?? it.mediaId}</span>
                )}
              </div>
              {it.role && <span style={{ color: "#5ad1b0" }}>{it.role}</span>}
              {it.greyed && <span style={{ color: "#e06" }}> · {it.dropReason}</span>}
              <input
                placeholder="caption…"
                defaultValue={it.caption ?? ""}
                onChange={(e) => setCaptions((c) => ({ ...c, [it.mediaId]: e.target.value }))}
                style={{ width: "100%", marginTop: 6, fontSize: 12, padding: 4, background: "#000", color: "#eee", border: "1px solid #333", borderRadius: 4 }}
              />
            </div>
          );
        })}
      </div>

      <button className="btn-primary" onClick={apply} disabled={busy} style={{ marginTop: 14 }}>
        {busy ? "Re-cutting…" : "Apply & re-cut →"}
      </button>
    </section>
  );
}
