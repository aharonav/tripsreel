"use client";
// One-tap unlock right after the preview (design §8). Redirects to Stripe Checkout.
import { useState } from "react";
import { api } from "@/lib/api";

export function Paywall({ jobId }: { jobId: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function unlock() {
    setBusy(true); setError(null);
    try {
      const { checkout_url } = await api.checkout(jobId);
      window.location.href = checkout_url;
    } catch (e) {
      setError(e instanceof Error ? e.message : "checkout failed");
      setBusy(false);
    }
  }

  return (
    <section aria-label="Unlock HD" style={{ textAlign: "center" }}>
      <h2>Remove watermark · HD · full 3-min</h2>
      <p className="muted" style={{ marginTop: 0 }}>Your film is ready — unlock the full-quality download.</p>
      <button className="btn-primary btn-lg" onClick={unlock} disabled={busy}>
        {busy ? "Opening checkout…" : "Unlock for ₪34"}
      </button>
      {error && <p className="error">{error}</p>}
    </section>
  );
}
