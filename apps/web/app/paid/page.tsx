"use client";
import { useEffect, useState } from "react";

// Gumroad's post-purchase redirect lands here. We stashed the reel id in localStorage before
// checkout (ExportView.pay), so we can send the buyer straight to THEIR reel's download.
export default function Paid() {
  const [jobId, setJobId] = useState<string | null | undefined>(undefined);

  useEffect(() => {
    // Prefer a job id passed in the URL (works on any device if Gumroad forwards it); fall back to
    // the one we stashed before checkout (same browser).
    const q = new URLSearchParams(window.location.search);
    let id: string | null = q.get("job_id") || q.get("job");
    if (!id) { try { id = localStorage.getItem("tr_paid_job"); } catch { /* private mode */ } }
    if (id) { window.location.replace(`/create?job=${id}&paid=1`); return; }
    setJobId(null);
  }, []);

  return (
    <div style={{ maxWidth: 460, margin: "80px auto", textAlign: "center", padding: "0 20px" }}>
      <div style={{ fontSize: 40, marginBottom: 14 }}>✅</div>
      <h2 style={{ fontSize: 24, marginBottom: 10 }}>Payment received — thank you!</h2>
      {jobId === undefined ? (
        <p className="muted">Taking you to your HD reel…</p>
      ) : (
        <>
          <p className="muted" style={{ marginBottom: 20, lineHeight: 1.5 }}>
            Your HD reel is unlocking. A download link is also in your email receipt. If this doesn’t
            open automatically, head back to the tab where you made it, or:
          </p>
          <a href="/projects" style={{ display: "inline-block", background: "var(--teal)", color: "#04221d", fontWeight: 700, padding: "11px 22px", borderRadius: 10, textDecoration: "none" }}>
            Go to my reels →
          </a>
        </>
      )}
    </div>
  );
}
