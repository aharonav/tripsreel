"use client";
// "Add more photos" — the critical feature: the best shots sit unsent in camera rolls.
// User picks photos/videos; we get a presigned PUT per file and upload them. They're
// EXIF-merged into the timeline server-side (added camera-roll photos keep EXIF, so they
// place *better* than chat media). Optional + skippable — never blocks the preview.
import { useState } from "react";
import { api } from "@/lib/api";

export function AddPhotos({ jobId, onDone }: { jobId: string; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [count, setCount] = useState(0);
  const [error, setError] = useState<string | null>(null);

  async function handle(files: FileList) {
    setBusy(true); setError(null);
    try {
      const names = Array.from(files).map((f) => f.name);
      const { uploads } = await api.addMedia(jobId, names);
      await Promise.all(
        Array.from(files).map((file) => {
          const u = uploads.find((x) => x.filename === file.name);
          return u ? api.putToS3(u.upload_url, file, file.type || "application/octet-stream") : Promise.resolve();
        }),
      );
      setCount((c) => c + files.length);
    } catch (e) {
      setError(e instanceof Error ? e.message : "couldn't add photos");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Add more photos">
      <h2>Add the photos that never made the group chat</h2>
      <p className="muted">
        The best shots are usually still on your phone. Add them — we’ll slot each into the
        right moment by its date &amp; time.
      </p>
      <label className="btn" style={{ display: "inline-flex" }}>
        {busy ? "Adding…" : "📷 Choose photos / videos"}
        <input type="file" accept="image/*" multiple hidden
          onChange={(e) => { if (e.target.files?.length) handle(e.target.files); }} />
      </label>
      {count > 0 && <p style={{ color: "var(--teal)" }}>✅ Added {count} item{count === 1 ? "" : "s"} — placed by EXIF time.</p>}
      {error && <p className="error">{error}</p>}
      <div style={{ marginTop: 16 }}>
        <button className={count > 0 ? "btn-primary" : ""} onClick={onDone}>{count > 0 ? "Continue →" : "Skip — use the chat photos"}</button>
      </div>
    </section>
  );
}
