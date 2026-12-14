import { describe, it, expect, vi, beforeEach } from "vitest";
import { api } from "./api";

// Mock global fetch to assert the client builds the right requests and parses responses.
const fetchMock = vi.fn();
beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

function ok(body: unknown) {
  return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) } as Response);
}

describe("api client", () => {
  it("creates an upload (POST /uploads)", async () => {
    fetchMock.mockReturnValueOnce(ok({ job_id: "j1", upload_url: "https://s3/put" }));
    const r = await api.createUpload();
    expect(r.job_id).toBe("j1");
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toMatch(/\/uploads$/);
    expect(init.method).toBe("POST");
  });

  it("requests presigned PUTs for added photos (POST /jobs/:id/media)", async () => {
    fetchMock.mockReturnValueOnce(ok({ job_id: "j1", uploads: [{ filename: "a.jpg", upload_url: "u" }] }));
    const r = await api.addMedia("j1", ["a.jpg"]);
    expect(r.uploads[0].filename).toBe("a.jpg");
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toMatch(/\/jobs\/j1\/media$/);
    expect(JSON.parse(init.body)).toEqual(["a.jpg"]);
  });

  it("PUTs a file straight to S3", async () => {
    fetchMock.mockReturnValueOnce(Promise.resolve({ ok: true, status: 200 } as Response));
    await api.putToS3("https://s3/put", new Blob(["x"]), "application/zip");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://s3/put");
    expect(init.method).toBe("PUT");
  });

  it("fetches the selection grid items (GET /jobs/:id/grid)", async () => {
    fetchMock.mockReturnValueOnce(ok([{ mediaId: "m1", included: true, mustInclude: false, greyed: false, thumb_url: "https://s3/t.jpg" }]));
    const grid = await api.getGrid("j1");
    expect(grid[0].mediaId).toBe("m1");
    expect(grid[0].thumb_url).toBe("https://s3/t.jpg");
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/jobs\/j1\/grid$/);
  });

  it("submits selection edits (POST /jobs/:id/select)", async () => {
    fetchMock.mockReturnValueOnce(ok({ id: "j1", state: "planned", length: "short" }));
    await api.select("j1", { exclude: ["m4"], pin: ["m9"] });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toMatch(/\/jobs\/j1\/select$/);
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({ exclude: ["m4"], pin: ["m9"] });
  });

  it("throws on a non-ok response", async () => {
    fetchMock.mockReturnValueOnce(Promise.resolve({ ok: false, status: 500, text: () => Promise.resolve("boom") } as Response));
    await expect(api.getJob("j1")).rejects.toThrow(/500/);
  });
});
