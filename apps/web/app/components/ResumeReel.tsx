"use client";
// YOUR LIBRARY, as a thumbnail — not a notification.
//
// This started as a banner announcing "Your HD reel is ready 🎬" across the top of the start
// screen. That's a status message shouting on a page whose job is to start a NEW reel, and it
// only ever described one film. Instagram, YouTube and Photos all solve this the same quiet way:
// a small round thumbnail of your own stuff in the corner. Tap it to get to everything you've
// made; ignore it and the page is still about making the next one.
//
// A dot appears only when something genuinely needs you (an HD file finished, a reel is ready to
// watch for the first time) — the elegance is that state is a dot, not a sentence.
import { useEffect, useState } from "react";
import Link from "next/link";
import { api, myReels } from "@/lib/api";
import { useUser } from "@/lib/useUser";
import type { Job, Project } from "@/lib/types";

const A = "#5CE6C0";
// Most recently EDITED first — a re-cut reel is "the latest" (falls back to creation time).
const at = (r: Project) => Date.parse(r.edited_at || r.created_at || "") || 0;

export function ResumeReel({ variant = "chip", fallback = null }: { variant?: "chip" | "inline"; fallback?: React.ReactNode }) {
  const { user, loading } = useUser();
  const [latest, setLatest] = useState<Project | null>(null);
  const [count, setCount] = useState(0);

  // Two sources, because a reel can exist without an account: `tr-reels` is what THIS browser made,
  // /projects is what this ACCOUNT owns. Signed in on a new phone, localStorage is empty and only
  // the server knows — so wait for /auth/me to answer before deciding there's nothing to show.
  useEffect(() => {
    if (loading) return;
    (async () => {
      const local = myReels();
      const owned = user ? await api.listProjects().catch(() => [] as Project[]) : [];
      const known = new Set(owned.map((p) => p.id));
      // Only the local ids the server didn't already describe need a round-trip of their own.
      const extra = await Promise.all(
        local.filter((id) => !known.has(id)).slice(0, 8)
          .map((id) => api.getJob(id).catch(() => null)),
      );
      const all: Project[] = [...owned, ...extra.filter((j): j is Job => !!j)]
        .filter((r) => r.state !== "failed")
        .sort((a, b) => at(b) - at(a));
      setCount(all.length);
      setLatest(all[0] ?? null);
    })();
  }, [user, loading]);

  if (!latest) return <>{fallback}</>;
  const done = latest.state === "rendered" || latest.state === "paid" || latest.state === "previewed";

  // Desktop landing: a quiet text link rather than a floating thumbnail.
  if (variant === "inline") {
    return (
      <Link href="/reels" data-testid="resume-reel" style={{ display: "inline-flex", alignItems: "center", gap: 7, marginBottom: 14, fontSize: 12.5, color: "rgba(255,255,255,.6)", textDecoration: "none" }}>
        <span style={{ width: 6, height: 6, borderRadius: "50%", background: done ? A : "rgba(255,255,255,.35)" }} />
        {count > 1 ? `Your reels (${count})` : "Your reel"} →
      </Link>
    );
  }

  return (
    <Link href="/reels" data-testid="resume-reel" aria-label="Your reels" style={{ position: "relative", display: "block", width: 34, height: 34, flex: "none", textDecoration: "none" }}>
      <span style={{ position: "absolute", inset: 0, borderRadius: "50%", overflow: "hidden", background: "#12151b", border: "1.5px solid rgba(255,255,255,.35)", display: "flex", alignItems: "center", justifyContent: "center" }}>
        {latest.preview_url
          ? <video src={latest.preview_url} muted playsInline preload="metadata" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
          : <span style={{ fontSize: 14 }}>🎬</span>}
      </span>
      {done && (
        <span style={{ position: "absolute", top: -1, right: -1, width: 9, height: 9, borderRadius: "50%", background: A, border: "2px solid #07080a" }} />
      )}
      {count > 1 && (
        <span style={{ position: "absolute", bottom: -3, right: -3, minWidth: 15, height: 15, padding: "0 3px", borderRadius: 99, background: "#07080a", border: "1px solid rgba(255,255,255,.25)", color: "#fff", fontFamily: "var(--mono)", fontSize: 8.5, fontWeight: 700, display: "flex", alignItems: "center", justifyContent: "center" }}>{count}</span>
      )}
    </Link>
  );
}
