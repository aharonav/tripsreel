"use client";
// Share the finished clip: download + share link + "send back to the group" (WhatsApp
// deep-link) — the viral loop (design §6/§8).
import { waShareLink, clipUrl } from "@/lib/wizard";

export function ShareBar({ clipId, downloadUrl }: { clipId: string; downloadUrl?: string | null }) {
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const link = clipUrl(origin, clipId);
  return (
    <section aria-label="Share" style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
      {downloadUrl && <a href={downloadUrl} download><button>⬇️ Download MP4</button></a>}
      <button onClick={() => navigator.clipboard?.writeText(link)}>🔗 Copy share link</button>
      <a href={waShareLink(link)} target="_blank" rel="noreferrer"><button>💬 Send to the group</button></a>
    </section>
  );
}
