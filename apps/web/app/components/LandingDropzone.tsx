"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, claimLastJob } from "@/lib/api";
import { LengthPicker } from "./LengthPicker";
import { looksLikeZip } from "@/lib/zip";

const A = "#5CE6C0", GREEN = "#25D366";

// WhatsApp glyph — makes the chat-export door instantly recognizable.
const WA = ({ size = 16, color = "currentColor" }: { size?: number; color?: string }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill={color} style={{ flex: "none" }} aria-hidden>
    <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51l-.57-.01c-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.71.306 1.263.489 1.695.625.712.227 1.36.195 1.872.118.571-.085 1.758-.719 2.006-1.413.247-.694.247-1.289.173-1.413-.074-.124-.272-.198-.57-.347M12.05 21.785h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.885-9.885 9.885M20.52 3.449C18.24 1.245 15.24 0 12.045 0 5.463 0 .103 5.36.1 11.948c0 2.096.547 4.142 1.588 5.945L0 24l6.335-1.652a11.93 11.93 0 005.71 1.448h.005c6.582 0 11.946-5.361 11.949-11.949 0-3.192-1.243-6.192-3.503-8.398" />
  </svg>
);

// Two front doors into the same engine: 📸 Photos (low-friction default) and 💬 Chat export (.zip,
// richer — reads messages). Both upload to storage then hand off to the auto-generating create flow.
export function LandingDropzone() {
  const router = useRouter();
  // PHOTOS FIRST HERE TOO. Same reasoning as the mobile start screen: the chat export is a
  // multi-step detour through WhatsApp, and it shouldn't be the thing every visitor sees first.
  const [mode, setMode] = useState<"photos" | "zip">("photos");
  const [length, setLength] = useState(30);   // the reel length — sizes the pre-picked shots
  const [pct, setPct] = useState<number | null>(null);
  const [count, setCount] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [plat, setPlat] = useState<"android" | "ios" | "desktop" | null>(null);
  const busy = pct !== null;
  const isZip = mode === "zip";

  // Detect platform after mount (avoids SSR/hydration mismatch) so the chat-export help can give
  // exact, per-OS steps — getting a WhatsApp export in is the #1 confusion point. Also note whether
  // this is the visitor's first time, so we surface the install tip once instead of nagging.
  useEffect(() => {
    const ua = navigator.userAgent || "";
    setPlat(/android/i.test(ua) ? "android" : /iphone|ipad|ipod/i.test(ua) ? "ios" : "desktop");
  }, []);

  async function handleZip(file: File) {
    setError(null); setCount(0); setPct(0);
    // Reject a non-zip HERE, by MAGIC BYTES (name/MIME are unreliable on iOS — a real export can
    // arrive as "application/octet-stream" with no extension). R2 accepts any bytes, so without this
    // a wrong file uploads happily and the job dies in the pipeline minutes later saying nothing.
    if (!(await looksLikeZip(file))) {
      setError("That doesn't look like a chat export. In WhatsApp: open the chat → Export Chat → Include media, then pick the .zip file it creates.");
      setPct(null);
      return;
    }
    try {
      let job_id: string;
      if (file.size > 20 * 1024 * 1024) {
        // Big group export → chunked, resumable multipart upload (each piece retries on a drop).
        job_id = await api.uploadZipMultipart(file, setPct, length);
      } else {
        const created = await api.createUpload(length);
        claimLastJob(created.job_id);
        let lastErr: unknown = null;
        for (let attempt = 0; attempt < 3; attempt++) {
          try { setPct(0); await api.putToS3WithProgress(created.upload_url, file, "application/zip", setPct); lastErr = null; break; }
          catch (e) { lastErr = e; await new Promise((r) => setTimeout(r, 900)); }
        }
        if (lastErr) throw lastErr;
        job_id = created.job_id;
      }
      router.push(`/create?job=${job_id}`);
    } catch (e) {
      setError(`${e instanceof Error ? e.message : "upload failed"} — please try again.`);
      setPct(null);
    }
  }
  async function handlePhotos(files: File[]) {
    const pics = files.filter((f) => f.type.startsWith("image/") || f.type.startsWith("video/") || /\.(jpe?g|png|heic|webp|mp4|mov)$/i.test(f.name));
    if (!pics.length) { setError("Pick some photos or videos."); return; }
    setError(null); setCount(pics.length); setPct(0);
    try {
      const { job_id, uploads } = await api.createPhotosUpload(pics.map((f) => f.name), length);
      claimLastJob(job_id);
      // Parallel + timed + resilient — see api.putAllToS3. A sequential, untimed loop is what left
      // a real upload hung forever on one stalled file out of 48.
      const { succeeded, failed } = await api.putAllToS3(
        uploads, (name) => pics.find((x) => x.name === name),
        { concurrency: 4, onProgress: (done, total) => setPct(Math.round((done / total) * 100)) },
      );
      if (!succeeded.length) throw new Error("None of your photos made it — check your connection and try again");
      if (failed.length) console.warn(`${failed.length}/${uploads.length} photos failed to upload`, failed);
      router.push(`/create?job=${job_id}`);
    } catch (e) { setError(e instanceof Error ? e.message : "upload failed"); setPct(null); }
  }


  return (
    <div style={{ maxWidth: 460, margin: "0 auto", padding: "0 16px", textAlign: "left" }}>
      {!busy && <div style={{ marginBottom: 14 }}><LengthPicker value={length} onChange={setLength} light /></div>}

      {busy ? (
        <div style={{ border: "1.5px solid rgba(92,230,192,.35)", borderRadius: 18, background: "rgba(92,230,192,.05)", padding: "30px 22px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 11, marginBottom: 16 }}>
            <div style={{ width: 34, height: 34, borderRadius: "50%", border: "2.5px solid rgba(92,230,192,.25)", borderTopColor: A, animation: "tr-spin .8s linear infinite" }} />
            <div style={{ fontSize: 14, fontWeight: 600 }}>{isZip ? `Uploading chat.zip — ${pct}%` : `Uploading ${count} photos — ${pct}%`}</div>
          </div>
          <div style={{ height: 8, borderRadius: 99, background: "rgba(255,255,255,.08)", overflow: "hidden" }}>
            <div style={{ height: "100%", borderRadius: 99, background: "linear-gradient(90deg,#5CE6C0,#56D6F5)", width: `${pct}%`, transition: "width .15s" }} />
          </div>
        </div>
      ) : isZip ? (
        // WhatsApp door: lead with what to do (per OS); the .zip file-picker is a secondary fallback.
        <div
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => { e.preventDefault(); const z = Array.from(e.dataTransfer.files || []).find((f) => f.name.toLowerCase().endsWith(".zip")); if (z) handleZip(z); }}
          style={{ borderRadius: 18, padding: "20px 18px", border: "1px solid rgba(37,211,102,.3)", background: "linear-gradient(180deg,rgba(37,211,102,.09),rgba(255,255,255,.012))" }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 15 }}>
            <div style={{ width: 46, height: 46, borderRadius: "50%", flex: "none", background: GREEN, boxShadow: "0 0 22px rgba(37,211,102,.4)", display: "flex", alignItems: "center", justifyContent: "center" }}><WA size={24} color="#fff" /></div>
            <div>
              <div style={{ fontSize: 15.5, fontWeight: 700 }}>Reel from your WhatsApp chat</div>
              <div style={{ fontSize: 12, color: "var(--muted)" }}>Reads your messages → smart captions. The richest reel.</div>
            </div>
          </div>

          {/* ONE coherent path per OS: export → save → Select chat file. No share-target/install branches. */}
          <div style={{ fontWeight: 700, color: "#7ee9a4", margin: "0 0 11px", fontFamily: "var(--mono)", fontSize: 10.5, letterSpacing: ".06em" }}>3 STEPS</div>
          <ol style={{ margin: "0 0 16px", padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: 12 }}>
            {(plat === "ios"
              ? ["In WhatsApp, open the chat → Export Chat → Include media", "Tap Save to Files", "Come back here → tap Select chat file → pick it from Files"]
              : plat === "desktop"
              ? ["On your phone: WhatsApp → chat → Export chat → Include media", "Send the .zip file to this computer", "Tap Select .zip file below (or drag it here)"]
              : ["In WhatsApp, open the group → ⋮ → More → Export chat → Include media", "Save it to Drive (or Files)", "Come back here → tap Select chat file → pick it from Drive"]
            ).map((t, i) => (
              <li key={i} style={{ display: "flex", gap: 11, fontSize: 13, lineHeight: 1.5, color: "#dfeee4" }}>
                <span style={{ flex: "none", width: 22, height: 22, borderRadius: "50%", background: GREEN, color: "#04221d", fontSize: 12, fontWeight: 700, display: "flex", alignItems: "center", justifyContent: "center" }}>{i + 1}</span>
                <span>{t}</span>
              </li>
            ))}
          </ol>

          <label className="btn-primary" style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 8, fontSize: 14.5, padding: 14, borderRadius: 12, cursor: "pointer" }}>
            <WA size={16} color="#04221d" /> {plat === "desktop" ? "Select .zip file" : "Select chat file"}
            <input type="file" accept=".zip,application/zip,application/x-zip-compressed,application/octet-stream,multipart/x-zip" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) handleZip(f); }} />
          </label>
          <div style={{ fontSize: 11, color: "var(--muted)", textAlign: "center", marginTop: 9, lineHeight: 1.5 }}>Uploads with a progress bar — works for big trips. No export? Your trip photos work great on their own.</div>
        </div>
      ) : (
        <label
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => { e.preventDefault(); handlePhotos(Array.from(e.dataTransfer.files || [])); }}
          style={{ cursor: "pointer", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", minHeight: 184, borderRadius: 18, padding: "26px 22px", transition: ".2s", textAlign: "center", border: "1.5px dashed rgba(92,230,192,.45)", background: "linear-gradient(180deg,rgba(92,230,192,.07),rgba(255,255,255,.012))" }}
        >
          <div style={{ width: 56, height: 56, borderRadius: 15, marginBottom: 15, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 26, animation: "tr-float 4s ease-in-out infinite", background: "linear-gradient(135deg,rgba(92,230,192,.2),rgba(86,214,245,.12))", border: "1px solid rgba(92,230,192,.3)" }}>📸</div>
          <div style={{ fontSize: 16.5, fontWeight: 600, color: "var(--text)", marginBottom: 5 }}>New reel from your trip photos</div>
          <div style={{ fontSize: 12.5, color: "var(--muted)", lineHeight: 1.5, maxWidth: 250 }}>Pick the best from your camera roll — we find the moments worth keeping. Photos only for now — videos are left out of the film.</div>
          <span className="btn-primary" style={{ display: "inline-flex", alignItems: "center", gap: 7, fontSize: 14, padding: "12px 22px", marginTop: 18 }}>Add trip photos</span>
          <input type="file" accept="image/*" multiple hidden onChange={(e) => handlePhotos(Array.from(e.target.files || []))} />
        </label>
      )}

      {error && <p className="error" style={{ marginTop: 12 }}>{error}</p>}

      {/* The full chat export is a link now — photos (+ pasted messages in the wizard) lead. */}
      {!busy && (
        <div data-testid="chat-export-link" onClick={() => setMode(isZip ? "photos" : "zip")}
          style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 6, marginTop: 14, fontSize: 12.5, color: "var(--muted)", cursor: "pointer" }}>
          {isZip
            ? <>← Back to <span style={{ color: A, fontWeight: 600 }}>trip photos</span></>
            : <><WA size={13} /> Have a <span style={{ color: GREEN, fontWeight: 600 }}>WhatsApp chat export</span>?</>}
        </div>
      )}
    </div>
  );
}
