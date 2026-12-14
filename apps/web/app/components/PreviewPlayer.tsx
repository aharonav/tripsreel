"use client";
// Auto-playing watermarked preview (design §6: never gate the preview). Muted autoplay so
// mobile browsers allow it; user taps to unmute.
export function PreviewPlayer({ url }: { url: string }) {
  return (
    <video
      src={url}
      autoPlay
      muted
      loop
      playsInline
      controls
      className="media-frame"
      style={{ maxWidth: 360, margin: "0 auto", aspectRatio: "9 / 16", objectFit: "cover" }}
    />
  );
}
