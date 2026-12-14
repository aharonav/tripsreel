import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FIXTURES } from "./helpers";

// The reel-quality gate: generate a rendered reel through the REAL pipeline, then verify the
// properties users have actually complained about — on the mp4 itself, not on compile math
// (compile math once said everything was fine while cuts rendered mid-bar):
//   cuts on the beat grid AND on downbeats · no frozen holds · captions present · proper ending.
// Tagged @slow: one full pipeline run (~90s + a Gemini call).

const API = process.env.E2E_API_BASE || "http://127.0.0.1:8000";

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API}${path}`, { ...init, headers: { "Content-Type": "application/json" } });
  if (!res.ok) throw new Error(`${path} → ${res.status}`);
  return (await res.json()) as T;
}

test.describe("reel quality @slow", () => {
  test("a fresh reel passes every quality gate", async () => {
    test.setTimeout(8 * 60_000);

    // Generate through the real pipeline (API, not UI — the UI journey has its own spec).
    const { job_id, upload_url } = await api<{ job_id: string; upload_url: string }>("/uploads", { method: "POST" });
    const zip = readFileSync(join(FIXTURES, "paros-full.zip"));
    const put = await fetch(upload_url, { method: "PUT", body: zip, headers: { "Content-Type": "application/zip" } });
    expect(put.ok).toBe(true);
    await api(`/jobs/${job_id}/ingest`, { method: "POST" });

    // The canvas flow parks at `ingested` with a shots grid and waits to be asked — so ask, the
    // way the picker does, with the pre-selection the free prepare pass made.
    const deadline = Date.now() + 6 * 60_000;
    let state = "";
    let created = false;
    while (Date.now() < deadline) {
      const j = await api<{ state: string; error?: string }>(`/jobs/${job_id}`);
      state = j.state;
      if (state === "failed") throw new Error(`pipeline failed: ${j.error}`);
      if (["previewed", "paid", "rendered"].includes(state)) break;
      if (state === "ingested" && !created) {
        created = true;
        const grid = await api<{ mediaId: string; included: boolean }[]>(`/jobs/${job_id}/grid`);
        await api(`/jobs/${job_id}/create`, {
          method: "POST",
          body: JSON.stringify({ exclude: [], pin: grid.filter((g) => g.included).map((g) => g.mediaId) }),
        });
      }
      await new Promise((r) => setTimeout(r, 4000));
    }
    expect(state, "pipeline should produce a preview").toMatch(/previewed|paid|rendered/);

    // Pull the render + plan and run the quality gate on the actual artifact.
    const work = join("/tmp", `reelq-${job_id.slice(0, 8)}`);
    mkdirSync(work, { recursive: true });
    const { url } = await api<{ url: string }>(`/jobs/${job_id}/preview`);
    const mp4 = await fetch(url);
    writeFileSync(join(work, "preview.mp4"), Buffer.from(await mp4.arrayBuffer()));
    for (const n of ["editplan.json", "musicmap.json"]) {
      // Plans aren't served over the API; fetch via a signed URL is not exposed either — so this
      // spec runs on the box and reads the worker's R2 mirror through the python helper.
      const out = execFileSync("bash", ["-c",
        `cd /home/ubuntu/tripreel/services/api && set -a && source /home/ubuntu/tripreel/.env.prod && set +a && python3 -c "import sys; sys.path.insert(0,'.'); from app.services import storage; storage.download('plans/${job_id}/${n}','${join(work, n)}')"`,
      ]).toString();
      void out;
    }

    // The verifier prints a readable report and exits non-zero on any failure.
    const report = execFileSync("node", ["/home/ubuntu/tripreel/scripts/verify-reel.mjs", work]).toString();
    console.log(report);
    expect(report).toContain("ALL CHECKS PASSED");
  });
});
