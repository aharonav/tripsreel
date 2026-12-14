"use client";
// Drag/drop the chat .zip → create a job, PUT to R2 (with live progress), kick off ingest.
import { useState } from "react";
import { api } from "@/lib/api";

type Phase = "idle" | "preparing" | "uploading" | "starting";

export function UploadDropzone({ onUploaded }: { onUploaded: (jobId: string) => void }) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [pct, setPct] = useState(0);
  const [fileName, setFileName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const busy = phase !== "idle";

  async function handle(file: File) {
    setError(null); setFileName(file.name); setPct(0); setPhase("preparing");
    try {
      const { job_id, upload_url } = await api.createUpload();
      setPhase("uploading");
      await api.putToS3WithProgress(upload_url, file, "application/zip", setPct);
      setPhase("starting");
      await api.startIngest(job_id);
      onUploaded(job_id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "upload failed");
      setPhase("idle");
    }
  }

  const sizeMB = (n: number) => (n / 1024 / 1024).toFixed(1);

  return (
    <section aria-label="Upload your chat export">
      <h2>Upload your chat export</h2>

      {!busy ? (
        <label
          className="dropzone"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => { e.preventDefault(); const f = e.dataTransfer.files?.[0]; if (f) handle(f); }}
        >
          <div style={{ fontSize: 30, marginBottom: 8 }}>📦</div>
          <strong style={{ color: "var(--text)" }}>Drop your exported .zip here</strong>
          <div style={{ fontSize: 13, marginTop: 4 }}>or tap to choose a file</div>
          <input type="file" accept=".zip,application/zip" hidden
            onChange={(e) => { const f = e.target.files?.[0]; if (f) handle(f); }} />
        </label>
      ) : (
        <div className="dropzone" style={{ cursor: "default", borderStyle: "solid", borderColor: "var(--gold)" }}>
          <div style={{ fontWeight: 600, color: "var(--text)" }}>
            {phase === "preparing" && "Preparing…"}
            {phase === "uploading" && `Uploading ${fileName}… ${pct}%`}
            {phase === "starting" && "Upload complete — starting your film…"}
          </div>
          {/* progress bar */}
          <div style={{ height: 10, background: "#0c0e14", border: "1px solid var(--border)", borderRadius: 999, overflow: "hidden", margin: "14px 0 6px" }}>
            <div style={{
              height: "100%",
              width: phase === "uploading" ? `${pct}%` : phase === "starting" ? "100%" : "8%",
              background: "linear-gradient(90deg, var(--gold-soft), var(--gold))",
              transition: "width .2s ease",
            }} />
          </div>
          <div className="muted" style={{ fontSize: 12 }}>
            {phase === "uploading" ? "Don’t close this tab while uploading." : "Almost there…"}
          </div>
        </div>
      )}

      <p className="muted" style={{ fontSize: 13 }}>
        🔒 We use your chat only to make your film. Source media is auto-deleted after 14 days.
      </p>
      {error && <p className="error">{error} <button onClick={() => setError(null)} style={{ marginLeft: 8, padding: "4px 10px", fontSize: 12 }}>Try again</button></p>}
    </section>
  );
}
