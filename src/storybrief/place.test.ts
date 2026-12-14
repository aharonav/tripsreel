import { describe, it, expect } from "vitest";
import { sampleTrip, placeAddedPhotos } from "./place";

const day = (d: string, n: number) => ({ file: `${d}-${n}.jpg`, timestamp: `2026-06-${d}T1${n}:00:00Z` });

describe("sampling the trip for placement candidates", () => {
  it("never loses a day, even a one-photo day", () => {
    const trip = [day("02", 1), ...Array.from({ length: 40 }, (_, i) => day("03", i % 9)), day("04", 2)];
    const out = sampleTrip(trip, 6);
    const days = new Set(out.map((t) => t.timestamp!.slice(0, 10)));
    expect(days).toContain("2026-06-02");
    expect(days).toContain("2026-06-04");
  });

  it("returns everything when the trip is smaller than the sample", () => {
    const trip = [day("02", 1), day("03", 2)];
    expect(sampleTrip(trip, 24)).toHaveLength(2);
  });

  it("stays in chronological order", () => {
    const trip = Array.from({ length: 30 }, (_, i) => day(String(2 + (i % 5)).padStart(2, "0"), i % 9));
    const out = sampleTrip(trip, 8).map((t) => t.timestamp!);
    expect([...out].sort()).toEqual(out);
  });
});

describe("placing added photos", () => {
  const opts = { apiKey: "k", mediaDir: "/nope" };

  it("returns nothing rather than throwing when the photos can't be read", async () => {
    const out = await placeAddedPhotos([{ file: "a.jpg" }], [day("02", 1)], opts);
    expect(out.size).toBe(0);          // caller falls back to the end of the trip
  });

  it("is a no-op with no key, no uploads, or no trip", async () => {
    expect((await placeAddedPhotos([{ file: "a.jpg" }], [day("02", 1)], { ...opts, apiKey: "" })).size).toBe(0);
    expect((await placeAddedPhotos([], [day("02", 1)], opts)).size).toBe(0);
    expect((await placeAddedPhotos([{ file: "a.jpg" }], [], opts)).size).toBe(0);
  });
});
