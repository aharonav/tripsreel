"use client";
// THE REEL'S LENGTH, chosen up front — it decides how many shots get pre-picked. It used to be a
// row of small grey "30s 60s 90s" text that people missed (and desktop had none at all), so a
// 90-second trip came out as a 30-second reel without anyone deciding that. Now it's a labelled
// control with the shot count each length buys — the same numbers the shot picker shows.
const A = "#5CE6C0";
const OPTIONS = [
  { v: 30, shots: 12, note: "quick" },
  { v: 60, shots: 24, note: "" },
  { v: 90, shots: 36, note: "max" },
];

export function LengthPicker({ value, onChange, light = false }: { value: number; onChange: (v: number) => void; light?: boolean }) {
  return (
    <div data-testid="start-length">
      <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", marginBottom: 7 }}>
        <span style={{ fontSize: 11.5, fontWeight: 700, letterSpacing: ".06em", textTransform: "uppercase", color: light ? "var(--text)" : "#fff" }}>Reel length</span>
        <span style={{ fontSize: 10.5, color: light ? "var(--muted)" : "rgba(255,255,255,.5)" }}>you can change it later</span>
      </div>
      <div style={{ display: "flex", gap: 8 }}>
        {OPTIONS.map((o) => {
          const on = value === o.v;
          return (
            <div key={o.v} data-testid={`len-${o.v}`} onClick={() => onChange(o.v)} role="radio" aria-checked={on}
              style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", gap: 1, padding: "9px 4px", borderRadius: 12, cursor: "pointer", transition: ".16s", userSelect: "none", WebkitTapHighlightColor: "transparent",
                ...(on ? { background: "rgba(92,230,192,.16)", border: `1.5px solid ${A}`, color: A }
                  : { background: "rgba(255,255,255,.06)", border: "1.5px solid rgba(255,255,255,.12)", color: light ? "var(--text)" : "rgba(255,255,255,.8)" }) }}>
              <span style={{ fontSize: 19, fontWeight: 800, letterSpacing: "-.02em", lineHeight: 1.1 }}>{o.v}s</span>
              <span style={{ fontSize: 10, fontWeight: 600, opacity: on ? 0.9 : 0.6 }}>{o.shots} shots{o.note ? ` · ${o.note}` : ""}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
