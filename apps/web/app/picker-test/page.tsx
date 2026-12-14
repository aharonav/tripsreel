"use client";
// HIDDEN DIAGNOSTIC — which `accept` value makes THIS phone open Gallery / a WhatsApp folder?
// Android decides the picker from the request, and it varies by Android, Chrome and maker (Samsung
// vs Pixel), so we measure on the real phone instead of guessing. Not linked from anywhere.
import { useEffect, useState } from "react";

const VARIANTS: { id: string; accept?: string; what: string }[] = [
  { id: "A", accept: "image/*", what: "images only (today's main button)" },
  { id: "B", accept: "image/*,video/*,application/zip", what: "images + other (today's Browse folders)" },
  { id: "C", accept: "image/jpeg,image/png,image/heic,image/webp", what: "exact photo formats" },
  { id: "D", accept: undefined, what: "no type at all" },
  { id: "E", accept: "image/*,video/*", what: "images + videos" },
  { id: "F", accept: ".jpg,.jpeg,.png,.heic", what: "file extensions only" },
  { id: "G", accept: "image/*,.heic", what: "images + an extension" },
];

export default function PickerTest() {
  const [got, setGot] = useState<Record<string, string>>({});
  const [ua, setUa] = useState("");
  useEffect(() => { setUa(navigator.userAgent); }, []);

  return (
    <div style={{ minHeight: "100dvh", background: "#0a0c0f", color: "#fff", padding: "calc(20px + env(safe-area-inset-top)) 18px 40px", fontFamily: "system-ui, sans-serif" }}>
      <meta name="robots" content="noindex" />
      <h1 style={{ fontSize: 20, margin: "0 0 6px" }}>Picker test · בדיקת בחירת תמונות</h1>
      <p style={{ fontSize: 13, color: "rgba(255,255,255,.65)", lineHeight: 1.5, margin: "0 0 18px" }}>
        Tap each button. Note which one opens <b>Gallery (גלריה)</b> or shows a <b>WhatsApp</b> folder. Pick any photo (or press back) — nothing is uploaded.
        <br />
        <span dir="rtl" style={{ display: "block", marginTop: 6 }}>לחצי על כל כפתור ובדקי איזה פותח את <b>הגלריה</b> או מראה תיקיית <b>WhatsApp</b>. אפשר לבחור תמונה או לחזור אחורה — שום דבר לא עולה לשרת.</span>
      </p>
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        {VARIANTS.map((v) => (
          <label key={v.id} data-testid={`variant-${v.id}`} style={{ display: "flex", alignItems: "center", gap: 14, padding: "14px 16px", borderRadius: 14, background: "rgba(255,255,255,.07)", border: "1px solid rgba(255,255,255,.14)", cursor: "pointer" }}>
            <span style={{ flex: "none", width: 44, height: 44, borderRadius: 12, background: "#5CE6C0", color: "#04221d", fontSize: 22, fontWeight: 800, display: "flex", alignItems: "center", justifyContent: "center" }}>{v.id}</span>
            <span style={{ flex: 1, minWidth: 0 }}>
              <span style={{ display: "block", fontSize: 14, fontWeight: 600 }}>Test {v.id}</span>
              <span style={{ display: "block", fontSize: 11, color: "rgba(255,255,255,.5)" }}>{v.what}</span>
              {got[v.id] && <span data-testid={`result-${v.id}`} style={{ display: "block", fontSize: 11.5, color: "#5CE6C0", marginTop: 3 }}>{got[v.id]}</span>}
            </span>
            <input type="file" multiple hidden {...(v.accept ? { accept: v.accept } : {})}
              onChange={(e) => {
                const fs = Array.from(e.target.files || []);
                setGot((g) => ({ ...g, [v.id]: fs.length ? `✓ ${fs.length} picked · ${fs[0].name}` : "nothing picked" }));
                e.currentTarget.value = "";
              }} />
          </label>
        ))}
      </div>
      <p style={{ fontSize: 10, color: "rgba(255,255,255,.35)", marginTop: 22, wordBreak: "break-all" }}>{ua}</p>
    </div>
  );
}
