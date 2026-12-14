import { NextRequest, NextResponse } from "next/server";

// Receives a file shared from the Android system share sheet (WhatsApp "Export chat", Photos, …)
// and routes it into the same engine the website uses: a .zip → chat front door, images/videos →
// photos front door. Then 303-redirects into the auto-generating create flow. Heavily logged +
// crash-proof so a share NEVER shows a blank screen and we can see what the WebAPK actually sent.
const BACKEND = process.env.BACKEND_ORIGIN || "http://127.0.0.1:8000";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const isMedia = (f: File) =>
  f.type.startsWith("image/") || f.type.startsWith("video/") ||
  /\.(jpe?g|png|heic|heif|webp|gif|mp4|mov|m4v|3gp|avi|webm)$/i.test(f.name);

async function putToR2(url: string, body: Blob, contentType: string) {
  const res = await fetch(url, { method: "PUT", headers: { "Content-Type": contentType }, body });
  if (!res.ok) throw new Error(`R2 PUT ${res.status}`);
}

const redirect = (q: string) => new NextResponse(null, { status: 303, headers: { Location: q } });

// If the WebAPK ever sends a GET (wrong method / stale manifest), files can't come through — log it
// and bounce to the chat door instead of a blank screen.
export async function GET(req: NextRequest) {
  console.error(`[share-target] GET received (files impossible) url=${req.url}`);
  return redirect("/?share=getmethod");
}

export async function POST(req: NextRequest) {
  try {
    const form = await req.formData();
    const keys = [...form.keys()];
    // Collect EVERY File entry regardless of field name (the WebAPK's field name can vary).
    const files = [...form.values()].filter((v): v is File => v instanceof File && v.size > 0);
    console.error(`[share-target] POST fields=${JSON.stringify(keys)} files=${files.length} [${files.map((f) => `${f.name}:${f.type}:${f.size}`).join(", ")}]`);
    if (!files.length) return redirect("/?share=empty");

    const zip = files.find((f) => /\.zip$/i.test(f.name) || f.type.includes("zip"));
    if (zip) {
      const r = await fetch(`${BACKEND}/uploads`, { method: "POST" });
      if (!r.ok) throw new Error(`create job ${r.status}`);
      const { job_id, upload_url } = await r.json();
      await putToR2(upload_url, zip, "application/zip");
      console.error(`[share-target] zip → job ${job_id}`);
      return redirect(`/create?job=${job_id}&from=share`);
    }

    // Shared files can repeat a name (some apps send "image.jpg" for every one) — the upload is
    // keyed by filename, so make them unique or all but one would be silently lost.
    const seen = new Map<string, number>();
    const media = files.filter(isMedia).map((f) => {
      const n = seen.get(f.name) ?? 0; seen.set(f.name, n + 1);
      if (!n) return f;
      const dot = f.name.lastIndexOf(".");
      const name = dot > 0 ? `${f.name.slice(0, dot)}-${n}${f.name.slice(dot)}` : `${f.name}-${n}`;
      return new File([f], name, { type: f.type });
    });
    if (media.length) {
      const r = await fetch(`${BACKEND}/uploads/photos`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(media.map((f) => f.name)),
      });
      if (!r.ok) throw new Error(`create photos ${r.status}`);
      const { job_id, uploads } = await r.json();
      // Six at a time (40 photos one by one kept the phone on a blank redirect for ages); one bad
      // file can't sink the rest — the reel is built from what arrived.
      const list = uploads as { filename: string; upload_url: string }[];
      let next = 0, ok = 0;
      await Promise.all(Array.from({ length: Math.min(6, list.length) }, async () => {
        while (next < list.length) {
          const u = list[next++];
          const f = media.find((x) => x.name === u.filename);
          if (!f) continue;
          try { await putToR2(u.upload_url, f, "application/octet-stream"); ok++; }
          catch (e) { console.error(`[share-target] ${u.filename}: ${(e as Error).message}`); }
        }
      }));
      if (!ok) throw new Error("no photo uploaded");
      console.error(`[share-target] photos(${ok}/${media.length}) → job ${job_id}`);
      return redirect(`/create?job=${job_id}&from=share`);
    }

    console.error(`[share-target] files present but none matched zip/media`);
    return redirect("/?share=txtonly");
  } catch (e) {
    console.error(`[share-target] ERROR ${(e as Error)?.stack || e}`);
    return redirect("/?share=error");
  }
}
