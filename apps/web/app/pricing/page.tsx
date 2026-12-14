"use client";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import Link from "next/link";

// Pricing (pay-per-film): free watermarked preview, $9 one-time to unlock the finished film.
export default function PricingPage() {
  const [price, setPrice] = useState("$9");
  useEffect(() => { api.config().then((c) => c.price_label && setPrice(c.price_label)).catch(() => {}); }, []);
  return (
    <div style={{ maxWidth: 880, margin: "0 auto", padding: "40px clamp(16px,5vw,40px) 64px" }}>
      <section style={{ textAlign: "center", background: "transparent", border: "none", boxShadow: "none", margin: 0, paddingTop: 12 }}>
        <span className="eyebrow">Simple, pay-as-you-go</span>
        <h1 style={{ marginTop: 16 }}>Pay only for films you love.</h1>
        <p className="muted" style={{ fontSize: 18, maxWidth: 560, margin: "0 auto 8px" }}>
          Make and preview as many as you like for free. Pay once, per film, only when you want the
          full-quality version to keep and share.
        </p>
      </section>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 18, marginTop: 8 }}>
        {/* Free */}
        <section style={{ display: "flex", flexDirection: "column" }}>
          <h2>Preview</h2>
          <div style={{ fontSize: 40, fontWeight: 800, margin: "6px 0" }}>Free</div>
          <p className="muted" style={{ marginTop: 0 }}>See your film before you pay.</p>
          <ul style={{ listStyle: "none", padding: 0, margin: "10px 0 20px", display: "grid", gap: 8 }}>
            <li>✓ AI-edited, music-scored cut</li>
            <li>✓ Cut to the beat &amp; chorus</li>
            <li>✓ Fine-tune which shots make it</li>
            <li className="muted">• ~60s, watermarked, lower-res</li>
          </ul>
          <Link href="/create" style={{ marginTop: "auto" }}><button style={{ width: "100%" }}>Start free →</button></Link>
        </section>

        {/* Paid unlock — highlighted */}
        <section style={{ display: "flex", flexDirection: "column", borderColor: "var(--gold)", boxShadow: "0 0 0 1px var(--gold), var(--shadow)" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <h2>Full film</h2>
            <span className="eyebrow">Most popular</span>
          </div>
          {/* The price comes from the API, exactly like the unlock button — a second hardcoded
              number here is how the app came to advertise a price the checkout didn't charge. */}
          <div style={{ fontSize: 40, fontWeight: 800, margin: "6px 0" }}>{price} <span className="muted" style={{ fontSize: 16, fontWeight: 500 }}>/ reel</span></div>
          <p className="muted" style={{ marginTop: 0 }}>One-time. No subscription.</p>
          <ul style={{ listStyle: "none", padding: 0, margin: "10px 0 20px", display: "grid", gap: 8 }}>
            <li>✓ <strong>No watermark</strong></li>
            <li>✓ <strong>Full HD</strong> (1080p)</li>
            <li>✓ Full length (up to 3 min)</li>
            <li>✓ Download &amp; share anywhere</li>
          </ul>
          <Link href="/create" style={{ marginTop: "auto" }}><button className="btn-primary" style={{ width: "100%" }}>Make a film →</button></Link>
        </section>
      </div>

      <p className="muted" style={{ textAlign: "center", marginTop: 24, fontSize: 14 }}>
        Sign in to keep your films in one place. Your source media is auto-deleted after 14 days.
      </p>
    </div>
  );
}
