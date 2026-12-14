"use client";
// MY REELS — the home for more than one film. The app used to remember exactly ONE reel (the
// "Continue your reel" chip), so starting a second felt like it replaced the first. Every reel
// this browser made is listed here, newest first, each opening straight onto its reel screen.
//
// No sign-in required: the list lives locally. Signing in adds the durable, cross-device copy
// from the server and merges the two — said plainly on the page rather than assumed.
import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api, myReels, forgetReel } from "@/lib/api";
import { useUser } from "@/lib/useUser";
import type { Job } from "@/lib/types";

const A = "#5CE6C0";

// "3 Aug" tells you nothing when you made four reels the same afternoon. Relative time does.
function ago(iso?: string | null): string {
  if (!iso) return "";
  const m = (Date.now() - Date.parse(iso)) / 60000;
  if (!Number.isFinite(m)) return "";
  if (m < 2) return "just now";
  if (m < 60) return `${Math.round(m)} min ago`;
  if (m < 60 * 24) return `${Math.round(m / 60)}h ago`;
  if (m < 60 * 48) return "yesterday";
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

const LABEL: Record<string, { t: string; c: string }> = {
  uploaded: { t: "Uploading…", c: "rgba(255,255,255,.5)" },
  ingested: { t: "Reading your chat…", c: "rgba(255,255,255,.5)" },
  planned: { t: "Editing…", c: "rgba(255,255,255,.5)" },
  previewed: { t: "Ready to watch", c: A },
  paid: { t: "Rendering HD…", c: "#F5B85C" },
  rendered: { t: "HD ready", c: A },
  failed: { t: "Didn’t finish", c: "#ff8080" },
};

const lastTouched = (j: Job) => j.edited_at || j.created_at || "";
const fmtDur = (sec: number) => { const s = Math.round(sec); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };

export default function ReelsPage() {
  const router = useRouter();
  const { user } = useUser();
  const [reels, setReels] = useState<Job[] | null>(null);

  useEffect(() => {
    (async () => {
      const local = myReels();
      // Server list (signed in) ∪ local list — a reel made before signing in still shows up.
      let ids = local;
      if (user) {
        try {
          const projects = await api.listProjects();
          const owned = new Set(projects.map((p) => p.id));
          // ADOPT the anonymous ones. A reel made before signing in belongs to nobody on the
          // server, so it lives only in this browser's localStorage — clear the site data or open
          // the account on another phone and it's gone. Claiming here (the one place we know both
          // lists) is what makes "sign in and they follow you" actually true.
          await Promise.all(local.filter((id) => !owned.has(id)).map((id) => api.claimJob(id).catch(() => null)));
          ids = [...new Set([...projects.map((p) => p.id), ...local])];
        } catch { /* offline — local only */ }
      }
      const jobs = await Promise.all(ids.map((id) => api.getJob(id).catch(() => null)));
      const alive: Job[] = [];
      jobs.forEach((j, i) => { if (j) alive.push(j); else forgetReel(ids[i]); });  // prune dead ids
      // MOST RECENTLY EDITED FIRST. Sorting by creation left a reel you re-cut a minute ago (new
      // song, new length) buried under a newer trip — "the latest is not the latest". Every
      // finished cut stamps edited_at; a reel never re-cut falls back to when it was made.
      alive.sort((a, b) => Date.parse(lastTouched(b)) - Date.parse(lastTouched(a)));
      setReels(alive);
    })();
  }, [user]);

  return (
    <div style={{ position: "fixed", inset: 0, zIndex: 60, background: "#07080a", display: "flex", justifyContent: "center", overflowY: "auto" }}>
      <div style={{ width: "100%", maxWidth: 480, minHeight: "100dvh", display: "flex", flexDirection: "column", padding: "calc(16px + env(safe-area-inset-top)) 18px calc(20px + env(safe-area-inset-bottom))" }}>

        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 16 }}>
          <Link href="/" style={{ display: "flex", alignItems: "center", gap: 8, textDecoration: "none" }}>
            <span style={{ width: 24, height: 24, borderRadius: 7, background: `linear-gradient(135deg,${A},#56D6F5)`, display: "flex", alignItems: "center", justifyContent: "center" }}>
              <span style={{ width: 0, height: 0, borderLeft: "6px solid #04221d", borderTop: "4.5px solid transparent", borderBottom: "4.5px solid transparent", marginLeft: 2 }} />
            </span>
            <span style={{ fontWeight: 700, fontSize: 15.5, letterSpacing: "-.02em", color: "#fff" }}>Trips<span style={{ color: A }}>Reel</span></span>
          </Link>
          {!user && <Link href="/api/auth/google/login?next=/reels" style={{ fontSize: 11.5, color: "rgba(255,255,255,.55)", textDecoration: "none" }}>Sign in to keep them →</Link>}
        </div>

        <h1 style={{ fontSize: 22, fontWeight: 700, letterSpacing: "-.02em", color: "#fff", margin: "0 0 14px" }}>Your reels</h1>

        {reels === null && (
          <div style={{ color: "rgba(255,255,255,.5)", fontSize: 13 }}>
            <span style={{ display: "inline-block", width: 14, height: 14, border: "2px solid rgba(255,255,255,.18)", borderTopColor: A, borderRadius: "50%", animation: "tr-spin .8s linear infinite", verticalAlign: "-2px", marginRight: 8 }} />
            Loading…
          </div>
        )}

        {reels && (
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            {/* Start another one — the whole point of this page. */}
            <div onClick={() => router.push("/")} style={{ aspectRatio: "9 / 14", borderRadius: 14, border: `1.5px dashed rgba(92,230,192,.45)`, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 6, cursor: "pointer", color: A }}>
              <span style={{ fontSize: 26, lineHeight: 1 }}>+</span>
              <span style={{ fontSize: 12, fontWeight: 700 }}>New reel</span>
            </div>

            {reels.map((r, i) => {
              const lab = LABEL[r.state] ?? { t: r.state, c: "rgba(255,255,255,.5)" };
              return (
                <Link key={r.id} href={`/create?job=${r.id}`} style={{ textDecoration: "none" }}>
                  <div style={{ position: "relative", aspectRatio: "9 / 14", borderRadius: 14, overflow: "hidden", background: "#12151b", border: "1px solid rgba(255,255,255,.08)" }}>
                    {r.preview_url
                      ? <video src={r.preview_url} muted loop playsInline autoPlay style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                      : <div style={{ width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 22, opacity: 0.35 }}>🎬</div>}
                    <div style={{ position: "absolute", inset: 0, background: "linear-gradient(180deg,transparent 55%,rgba(5,6,8,.9))", pointerEvents: "none" }} />
                    {i === 0 && (
                      <span style={{ position: "absolute", top: 7, left: 7, fontFamily: "var(--mono)", fontSize: 8.5, fontWeight: 700, letterSpacing: ".05em", color: "#04221d", background: A, padding: "2px 6px", borderRadius: 5 }}>LATEST</span>
                    )}
                    {/* The REAL length of the cut that plays here — a hand-picked 36-shot reel runs
                        84s whatever preset it started from. The preset only until it's rendered. */}
                    {(r.duration_sec || r.length_sec) && (
                      <span data-testid="reel-duration" style={{ position: "absolute", top: 7, right: 7, fontFamily: "var(--mono)", fontSize: 9, fontWeight: 700, color: "#fff", background: "rgba(0,0,0,.55)", padding: "2px 6px", borderRadius: 5 }}>{r.duration_sec ? fmtDur(r.duration_sec) : `${r.length_sec}s`}</span>
                    )}
                    <div style={{ position: "absolute", left: 9, right: 9, bottom: 8 }}>
                      <div style={{ fontSize: 10.5, fontWeight: 700, color: lab.c }}>{lab.t}</div>
                      {r.music_title && (
                        <div data-testid="reel-music" style={{ fontSize: 9.5, color: "rgba(255,255,255,.75)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>♪ {r.music_title}</div>
                      )}
                      <div style={{ fontFamily: "var(--mono)", fontSize: 9, color: "rgba(255,255,255,.4)" }}>{r.edited_at ? `edited ${ago(r.edited_at)}` : ago(r.created_at)}</div>
                    </div>
                  </div>
                </Link>
              );
            })}
          </div>
        )}

        {reels?.length === 0 && (
          <p style={{ color: "rgba(255,255,255,.45)", fontSize: 12.5, marginTop: 14, lineHeight: 1.5 }}>
            No reels yet on this device. Tap <b style={{ color: A, fontWeight: 700 }}>New reel</b> to make one.
          </p>
        )}

        {reels && reels.length > 0 && !user && (
          <p style={{ color: "rgba(255,255,255,.32)", fontSize: 10.5, marginTop: 16, lineHeight: 1.5 }}>
            These are remembered on this device. Sign in and they’ll follow you to any phone or laptop.
          </p>
        )}
      </div>
    </div>
  );
}
