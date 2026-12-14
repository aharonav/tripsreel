"use client";
// The mute control, top-right of a reel — always there, so silencing it in a quiet room is one tap
// and never a hunt. The "Tap for sound" nudge appears beside it ONLY when the browser refused
// sound; someone who chose silence deliberately never gets nagged about it.
const A = "#5CE6C0";

export function SoundButton({ muted, blocked, onToggle }: { muted: boolean; blocked: boolean; onToggle: () => void }) {
  return (
    <div style={{ pointerEvents: "auto", display: "flex", alignItems: "center", gap: 8 }}>
      {blocked && (
        <div onClick={onToggle} style={{ display: "flex", alignItems: "center", gap: 5, fontFamily: "var(--mono)", fontSize: 10, fontWeight: 700, color: "#04221d", background: A, padding: "6px 11px", borderRadius: 99, cursor: "pointer", animation: "tr-pulse 1.8s ease-in-out infinite" }}>
          Tap for sound
        </div>
      )}
      <div
        onClick={onToggle}
        data-testid="sound"
        role="button"
        aria-label={muted ? "Unmute" : "Mute"}
        aria-pressed={muted}
        style={{ width: 34, height: 34, borderRadius: "50%", background: "rgba(0,0,0,.4)", backdropFilter: "blur(8px)", border: "1px solid rgba(255,255,255,.15)", display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", flex: "none" }}
      >
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M11 5 6.5 9H3v6h3.5L11 19z" fill="#fff" />
          {muted
            ? <><path d="M16.5 9.5l5 5" /><path d="M21.5 9.5l-5 5" /></>
            : <><path d="M15.5 8.8a4.5 4.5 0 0 1 0 6.4" /><path d="M18.4 6.2a8.5 8.5 0 0 1 0 11.6" /></>}
        </svg>
      </div>
    </div>
  );
}
