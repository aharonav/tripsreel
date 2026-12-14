import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";

// Create ONE reel for the whole run and leave its job id in e2e/.job so every editor spec can share
// it. Done over the API rather than the UI because it's the setup, not the thing under test — the
// UI upload journey has its own spec (@slow).
//
// Reuse: pass E2E_JOB=<id> to skip generation entirely and point the suite at an existing reel.
// That turns a 2-minute setup into nothing, which matters when iterating on the specs themselves.

const API = process.env.E2E_API_BASE || "http://127.0.0.1:8000";
const FIXTURE = join(__dirname, "fixtures", process.env.E2E_FIXTURE || "paros-small.zip");
export const JOB_FILE = join(__dirname, ".job");

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API}${path}`, { ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  if (!res.ok) throw new Error(`${path} → ${res.status} ${await res.text().catch(() => "")}`);
  return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
}

export default async function globalSetup() {
  if (process.env.E2E_JOB) {
    writeFileSync(JOB_FILE, process.env.E2E_JOB);
    console.log(`[e2e] reusing job ${process.env.E2E_JOB}`);
    return;
  }
  if (!existsSync(FIXTURE)) throw new Error(`fixture missing: ${FIXTURE} — run scripts/build-e2e-fixtures.mjs`);

  const t0 = Date.now();
  console.log(`[e2e] uploading ${FIXTURE.split("/").pop()} …`);
  const { job_id, upload_url } = await api<{ job_id: string; upload_url: string }>("/uploads", { method: "POST" });
  const body = readFileSync(FIXTURE);
  const put = await fetch(upload_url, { method: "PUT", body, headers: { "Content-Type": "application/zip" } });
  if (!put.ok) throw new Error(`upload PUT failed: ${put.status}`);
  await api(`/jobs/${job_id}/ingest`, { method: "POST" });

  // Poll until the preview exists. The pipeline is ~60s on the small fixture; a generous ceiling
  // here beats a flaky suite, and a stuck job fails with a clear message rather than a timeout.
  //
  // With the canvas flow the job STOPS at `ingested` holding a shots grid, waiting to be told to
  // create — that pause IS the product now, so the setup answers it the way the picker does: take
  // the pre-selection the prepare pass made and press create. Harmless where the pause doesn't
  // happen (SHOTS_FIRST off) — the state simply never appears.
  const deadline = Date.now() + 6 * 60_000;
  let state = "";
  let created = false;
  while (Date.now() < deadline) {
    const job = await api<{ state: string; error?: string }>(`/jobs/${job_id}`);
    state = job.state;
    if (state === "failed") throw new Error(`job ${job_id} failed: ${job.error ?? "(no error)"}`);
    if (["previewed", "paid", "rendered"].includes(state)) break;
    if (state === "ingested" && !created) {
      created = true;
      const grid = await api<{ mediaId: string; included: boolean }[]>(`/jobs/${job_id}/grid`);
      const pin = grid.filter((g) => g.included).map((g) => g.mediaId);
      console.log(`[e2e] picker ready — creating from ${pin.length} pre-picked shots`);
      await api(`/jobs/${job_id}/create`, { method: "POST", body: JSON.stringify({ exclude: [], pin }) });
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  if (!["previewed", "paid", "rendered"].includes(state)) throw new Error(`job ${job_id} stuck in "${state}" after 6 min`);

  writeFileSync(JOB_FILE, job_id);
  console.log(`[e2e] job ${job_id} ready in ${((Date.now() - t0) / 1000).toFixed(0)}s — shared by the suite`);
}
