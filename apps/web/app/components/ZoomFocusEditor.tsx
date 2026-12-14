"use client";
// TAP-TO-FOCUS — zoom in on a subject the AI's own framing has no way to find.
//
// focusX/focusY (elsewhere in this app) come from face detection: there's a face, so there's
// something to center on. That has nothing to say about a kitesurfer who's a dot on the water —
// no face to detect, just a small figure a long way from the lens. This is the manual answer: tap
// the photo where the subject is, and the render crops in on exactly that point.
//
// One fixed zoom level, not a slider — see ZOOM_FOCUS_LEVEL in src/story/edits.ts, verified on a
// real photo (a kitesurfer at ~8% of the frame came out sharp and centered at this exact value).
//
// The tap math has to account for letterboxing: the photo is shown with `object-fit: contain` (so
// the whole thing is visible to tap on, nothing pre-cropped), which pillar/letterboxes unless the
// photo happens to exactly match the screen's aspect ratio — a raw click fraction of the IMAGE
// ELEMENT's box would be wrong by exactly that letterbox margin.
import { useRef, useState } from "react";

const A = "#5CE6C0";

function tapToFraction(e: { clientX: number; clientY: number }, img: HTMLImageElement): { x: number; y: number } | null {
  const rect = img.getBoundingClientRect();
  const iw = img.naturalWidth, ih = img.naturalHeight;
  if (!iw || !ih || !rect.width || !rect.height) return null;
  const boxAspect = rect.width / rect.height;
  const imgAspect = iw / ih;
  let contentW = rect.width, contentH = rect.height, offX = 0, offY = 0;
  if (imgAspect > boxAspect) { contentH = rect.width / imgAspect; offY = (rect.height - contentH) / 2; }
  else { contentW = rect.height * imgAspect; offX = (rect.width - contentW) / 2; }
  const px = e.clientX - rect.left - offX;
  const py = e.clientY - rect.top - offY;
  if (px < 0 || py < 0 || px > contentW || py > contentH) return null;   // tapped the letterbox bar
  return { x: px / contentW, y: py / contentH };
}

export function ZoomFocusEditor({ src, fallbackSrc, initial, onDone, onCancel }: {
  src: string;
  /** thumb_url — shown if the higher-res preview 404s (a job planned before previews/ existed). */
  fallbackSrc?: string;
  initial?: { x: number; y: number } | null;
  onDone: (focus: { x: number; y: number } | null) => void;
  onCancel: () => void;
}) {
  const [point, setPoint] = useState<{ x: number; y: number } | null>(initial ?? null);
  const [imgSrc, setImgSrc] = useState(src);
  const imgRef = useRef<HTMLImageElement>(null);

  const tap = (e: React.PointerEvent<HTMLImageElement>) => {
    const f = tapToFraction(e, e.currentTarget);
    if (f) setPoint(f);
  };

  return (
    <div style={{ position: "fixed", inset: 0, zIndex: 70, background: "#07080a", display: "flex", flexDirection: "column" }}>
      <div style={{ flex: "none", display: "flex", alignItems: "center", justifyContent: "space-between", padding: "calc(16px + env(safe-area-inset-top)) 18px 10px" }}>
        <span onClick={onCancel} style={{ fontSize: 13, color: "rgba(255,255,255,.6)", cursor: "pointer" }}>Cancel</span>
        <span style={{ fontSize: 14.5, fontWeight: 700, color: "#fff" }}>Zoom in on…</span>
        <span onClick={() => onDone(point)} data-testid="zoom-focus-done" style={{ fontSize: 13, fontWeight: 700, color: A, cursor: "pointer" }}>Done</span>
      </div>

      <div style={{ flex: "none", padding: "0 18px 12px", fontSize: 11.5, color: "rgba(255,255,255,.55)", textAlign: "center" }}>
        Tap the photo where the subject is — the reel will crop in and center on that spot.
      </div>

      <div style={{ flex: 1, position: "relative", minHeight: 0, display: "flex", alignItems: "center", justifyContent: "center", background: "#000" }}>
        {/* eslint-disable-next-line @next/next/no-img-element -- a plain click target, not a Next.js page image */}
        <img
          ref={imgRef}
          src={imgSrc}
          alt=""
          data-testid="zoom-focus-image"
          onError={() => { if (fallbackSrc && imgSrc !== fallbackSrc) setImgSrc(fallbackSrc); }}
          onClick={tap}
          style={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain", cursor: "crosshair", touchAction: "manipulation" }}
        />
        {point && (
          <div
            data-testid="zoom-focus-marker"
            style={{
              position: "absolute", left: `${point.x * 100}%`, top: `${point.y * 100}%`,
              transform: "translate(-50%,-50%)", width: 46, height: 46, borderRadius: "50%",
              border: `2px solid ${A}`, boxShadow: "0 0 16px rgba(92,230,192,.6)",
              pointerEvents: "none",
            }}
          >
            <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center" }}>
              <span style={{ width: 6, height: 6, borderRadius: "50%", background: A }} />
            </div>
          </div>
        )}
      </div>

      <div style={{ flex: "none", display: "flex", gap: 10, padding: "14px 18px calc(16px + env(safe-area-inset-bottom))" }}>
        {initial && (
          <div
            data-testid="zoom-focus-remove"
            onClick={() => onDone(null)}
            style={{ flex: 1, textAlign: "center", cursor: "pointer", padding: 14, borderRadius: 13, fontWeight: 600, fontSize: 13.5, color: "rgba(255,255,255,.7)", background: "rgba(255,255,255,.06)", border: "1px solid rgba(255,255,255,.14)" }}
          >
            Remove zoom
          </div>
        )}
        <div
          data-testid="zoom-focus-apply"
          onClick={() => point && onDone(point)}
          style={{ flex: 1, textAlign: "center", cursor: point ? "pointer" : "default", padding: 14, borderRadius: 13, fontWeight: 700, fontSize: 14, color: "#04221d", background: `linear-gradient(135deg,${A},#56D6F5)`, opacity: point ? 1 : 0.45 }}
        >
          {point ? "Apply zoom here" : "Tap the photo first"}
        </div>
      </div>
    </div>
  );
}
