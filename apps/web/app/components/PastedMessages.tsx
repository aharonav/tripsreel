"use client";
// PASTE A FEW OF THE GROUP'S MESSAGES — the private alternative to exporting the whole chat. The
// user picks the moments in WhatsApp (long-press, tap more, Copy) and sees every word before it's
// sent; the planner turns them into captions on the photos taken around the same time.
import { useMemo, useState } from "react";
import { parsePasted } from "@/lib/pastedChat";

const A = "#5CE6C0";

export function PastedMessagesSheet({ initial, onSave, onClose }: {
  initial: string;
  onSave: (text: string) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState(initial);
  const msgs = useMemo(() => parsePasted(text), [text]);
  const unreadable = text.trim().length > 0 && msgs.length === 0;

  return (
    <div data-testid="paste-sheet" onClick={onClose} style={{ position: "fixed", inset: 0, zIndex: 80, background: "rgba(4,6,9,.6)", backdropFilter: "blur(6px)", display: "flex", alignItems: "flex-end", justifyContent: "center" }}>
      <div onClick={(e) => e.stopPropagation()} style={{ width: "100%", maxWidth: 480, maxHeight: "92dvh", overflowY: "auto", background: "#0e1116", borderRadius: "20px 20px 0 0", border: "1px solid rgba(255,255,255,.1)", padding: "12px 18px calc(18px + env(safe-area-inset-bottom))", animation: "tr-up .22s ease" }}>
        <div style={{ width: 34, height: 4, borderRadius: 99, background: "rgba(255,255,255,.2)", margin: "0 auto 14px" }} />
        <div style={{ fontSize: 16, fontWeight: 700, color: "#fff", marginBottom: 4 }}>The group&apos;s best messages</div>
        <div style={{ fontSize: 12, color: "rgba(255,255,255,.6)", lineHeight: 1.5, marginBottom: 12 }}>
          In WhatsApp, <b style={{ color: "#fff" }}>long-press</b> a message, tap a few more, then <b style={{ color: "#fff" }}>Copy</b> — and paste here.
          They show up as captions on the photos from that moment. Only what you paste is shared.
        </div>

        <textarea data-testid="paste-text" dir="auto" value={text} onChange={(e) => setText(e.target.value)}
          placeholder={"[13:17, 19/08/2026] Maya: we are actually doing this ✈️\n[13:20, 19/08/2026] Dan: lets goooo"}
          rows={6}
          style={{ width: "100%", boxSizing: "border-box", resize: "vertical", background: "rgba(255,255,255,.05)", border: `1px solid ${unreadable ? "rgba(255,170,80,.5)" : "rgba(255,255,255,.12)"}`, borderRadius: 12, padding: "11px 12px", fontSize: 13, lineHeight: 1.45, color: "#fff", outline: "none", fontFamily: "inherit" }} />

        {unreadable && (
          <div data-testid="paste-unreadable" style={{ fontSize: 11.5, color: "#ffd9a8", marginTop: 8, lineHeight: 1.45 }}>
            We can&apos;t tell when these were sent. Copy <b>two or more messages together</b> — WhatsApp then adds the time and who wrote each one.
          </div>
        )}

        {msgs.length > 0 && (
          <div style={{ marginTop: 12 }}>
            <div data-testid="paste-count" style={{ fontSize: 11, fontWeight: 700, color: A, marginBottom: 7 }}>
              {msgs.length} message{msgs.length > 1 ? "s" : ""} ready
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 5, maxHeight: 168, overflowY: "auto" }}>
              {msgs.slice(0, 30).map((m, i) => (
                <div key={i} dir="auto" style={{ alignSelf: "flex-start", maxWidth: "88%", background: "rgba(255,255,255,.06)", borderRadius: "12px 12px 12px 4px", padding: "6px 10px" }}>
                  <div style={{ fontSize: 10, color: A, fontWeight: 600 }}>{m.sender}</div>
                  <div style={{ fontSize: 12, color: "#eef0f2", whiteSpace: "pre-wrap", lineHeight: 1.35 }}>{m.text}</div>
                </div>
              ))}
            </div>
          </div>
        )}

        <div style={{ display: "flex", gap: 9, marginTop: 16 }}>
          {initial && (
            <div data-testid="paste-remove" onClick={() => onSave("")}
              style={{ flex: "none", cursor: "pointer", padding: "13px 16px", borderRadius: 13, fontSize: 13.5, fontWeight: 600, color: "rgba(255,255,255,.75)", background: "rgba(255,255,255,.06)", border: "1px solid rgba(255,255,255,.14)" }}>
              Remove
            </div>
          )}
          <div data-testid="paste-save" onClick={() => { if (msgs.length) onSave(text.trim()); }}
            style={{ flex: 1, textAlign: "center", cursor: msgs.length ? "pointer" : "default", padding: 13, borderRadius: 13, fontSize: 14, fontWeight: 700, color: "#04221d", background: `linear-gradient(135deg,${A},#56D6F5)`, opacity: msgs.length ? 1 : 0.45 }}>
            {msgs.length ? `Add ${msgs.length} message${msgs.length > 1 ? "s" : ""}` : "Paste messages first"}
          </div>
        </div>
      </div>
    </div>
  );
}
