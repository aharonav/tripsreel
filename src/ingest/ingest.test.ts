import { describe, it, expect } from "vitest";
import { ingest, RawMedia, placedTimes } from "./ingest";
import { includedMedia, unplacedMedia, mergeAddedMedia, MediaItem } from "./timeline";

// A small but representative WhatsApp export: photos with reactions, a video, a voice
// note, a screenshot (junk), a duplicate, and a blurry shot.
const chat = [
  "[02/06/2026, 18:00:00] שירלי: ‎<attached: IMG-20260602-WA0001.jpg>",
  "[02/06/2026, 18:01:00] שרון מנחם: פשששש איזה יפים",
  "[02/06/2026, 18:02:00] איריס: תענוג",
  "[03/06/2026, 09:00:00] דני: ‎<attached: IMG-20260603-WA0002.jpg>",
  "[03/06/2026, 12:00:00] דני: ‎<attached: VID-20260603-WA0003.mp4>",
  "[03/06/2026, 12:30:00] שירלי: ‎<attached: PTT-20260603-WA0004.opus>",
  "[03/06/2026, 13:00:00] דני: ‎<attached: Screenshot_20260603-1300.png>",
  "[03/06/2026, 14:00:00] דני: ‎<attached: IMG-20260603-WA0005.jpg>",
  "[03/06/2026, 14:05:00] דני: ‎<attached: IMG-20260603-WA0006.jpg>",
].join("\n");

const media: RawMedia[] = [
  { file: "IMG-20260602-WA0001.jpg", hash: "h1", quality: {} },
  { file: "IMG-20260603-WA0002.jpg", hash: "h2", quality: {} },
  { file: "VID-20260603-WA0003.mp4", hash: "h3", durationSec: 12, voiceWorthSounding: true, quality: { shakyScore: 0.2 } },
  { file: "PTT-20260603-WA0004.opus", hash: "h4", durationSec: 6, voiceWorthSounding: true },
  { file: "Screenshot_20260603-1300.png", hash: "h5" },               // screenshot → dropped
  { file: "IMG-20260603-WA0005.jpg", hash: "h6", quality: { blurScore: 0.02 } }, // blurry → dropped
  { file: "IMG-20260603-WA0006.jpg", hash: "h6", quality: {} },        // duplicate hash → dropped
];

describe("ingest → Timeline", () => {
  const { timeline, replyCounts } = ingest(chat, media, { chatName: "פארוס💙" });

  it("classifies media types from the archive", () => {
    const byFile = Object.fromEntries(timeline.media.map((m) => [m.file, m.type]));
    expect(byFile["IMG-20260602-WA0001.jpg"]).toBe("image");
    expect(byFile["VID-20260603-WA0003.mp4"]).toBe("video");
    expect(byFile["PTT-20260603-WA0004.opus"]).toBe("audio");
  });

  it("quality-gates screenshots, blurry shots and duplicates", () => {
    const dropped = timeline.media.filter((m) => !m.included).map((m) => [m.file, m.dropReason]);
    expect(dropped).toEqual(
      expect.arrayContaining([
        ["Screenshot_20260603-1300.png", "screenshot"],
        ["IMG-20260603-WA0005.jpg", "blurry"],
        ["IMG-20260603-WA0006.jpg", "duplicate"],
      ]),
    );
    expect(includedMedia(timeline)).toHaveLength(4); // 2 photos + video + voice note
  });

  it("places WhatsApp media by attaching-message time (EXIF stripped; filename is date-only)", () => {
    const first = timeline.media.find((m) => m.file === "IMG-20260602-WA0001.jpg")!;
    // The WhatsApp filename has only a date, so the message time wins (precise intra-day).
    expect(first.placement).toBe("message");
    expect(first.timestamp).toBe("2026-06-02T18:00:00");
    expect(first.source).toBe("whatsapp");
  });

  it("derives reaction counts via time-proximity (the crowd-favourite signal)", () => {
    const firstPhoto = timeline.media.find((m) => m.file === "IMG-20260602-WA0001.jpg")!;
    // two replies ("פשששש איזה יפים", "תענוג") shortly after the first photo
    expect(replyCounts.get(firstPhoto.id)).toBe(2);
    const reply = timeline.messages.find((m) => m.text === "תענוג")!;
    expect(reply.repliesToMediaId).toBe(firstPhoto.id);
    expect(reply.replyMatch).toBe("proximity");
  });

  it("flags voice-worth-sounding media for nat-sound", () => {
    const vid = timeline.media.find((m) => m.file === "VID-20260603-WA0003.mp4")!;
    expect(vid.voiceWorthSounding).toBe(true);
  });
});

describe("adding camera-roll photos after the zip", () => {
  it("merges user uploads by EXIF time into the right place, with better provenance", () => {
    const { timeline } = ingest(chat, media);
    const added: MediaItem[] = [
      {
        id: "u1", file: "IMG_4821.HEIC", type: "image", source: "upload",
        timestamp: "2026-06-03T10:30:00", placement: "exif", included: true,
      },
    ];
    const merged = mergeAddedMedia(timeline, added);
    const ids = includedMedia(merged).map((m) => m.id);
    const idx = ids.indexOf("u1");
    // Slots between the 09:00 and 12:00 WhatsApp media by its EXIF time.
    expect(idx).toBeGreaterThan(0);
    expect(merged.media.find((m) => m.id === "u1")?.source).toBe("upload");
    expect(merged.media.find((m) => m.id === "u1")?.placement).toBe("exif");
  });

  it("keeps unreadable-time photos in the unplaced tray (never guessed)", () => {
    const { timeline } = ingest(chat, media);
    const added: MediaItem[] = [
      { id: "u2", file: "random.jpg", type: "image", source: "upload", placement: "unknown", included: true },
    ];
    const merged = mergeAddedMedia(timeline, added);
    expect(unplacedMedia(merged).some((m) => m.id === "u2")).toBe(true);
  });
});

describe("added-photo dedup — the user's copy wins", () => {
  const chat2 = [
    "[02/06/2026, 18:00:00] שירלי: \u200E<attached: IMG-20260602-WA0001.jpg>",
    "[03/06/2026, 09:00:00] דני: \u200E<attached: IMG-20260603-WA0002.jpg>",
  ].join("\n");
  // One real (information-bearing) hash shared by the chat copy AND the added original,
  // plus the same added file picked twice (identical hash).
  const P = "1100101001011010110010100101101011001010010110101100101001011010";
  const media2: RawMedia[] = [
    { file: "IMG-20260602-WA0001.jpg", hash: "c1", phash: P, quality: {} },     // chat copy of the added shot
    { file: "IMG-20260603-WA0002.jpg", hash: "c2", phash: "0011010110100101001101011010010100110101101001010011010110100101", quality: {} },
    { file: "my-photo-1.jpg", hash: "u1", phash: P, quality: {} },              // added original (near-dup of WA0001)
    { file: "my-photo-1-copy.jpg", hash: "u1", phash: P, quality: {} },         // same file added twice
  ];
  const protect = new Set(["my-photo-1.jpg", "my-photo-1-copy.jpg"]);
  const { timeline } = ingest(chat2, media2, { chatName: "t", protectFiles: protect });
  const state = Object.fromEntries(timeline.media.map((m) => [m.file, m.included]));

  it("drops the chat copy of a shot the user added (added quality wins)", () => {
    expect(state["my-photo-1.jpg"]).toBe(true);
    expect(state["IMG-20260602-WA0001.jpg"]).toBe(false);
  });
  it("keeps only one copy of the same file added twice", () => {
    expect(state["my-photo-1-copy.jpg"]).toBe(false);
  });
  it("leaves unrelated chat photos alone", () => {
    expect(state["IMG-20260603-WA0002.jpg"]).toBe(true);
  });

  it("places an undated added photo at the END OF THE TRIP, not on upload day", () => {
    const m4: RawMedia[] = [
      { file: "IMG-20260602-WA0001.jpg", hash: "c1", quality: {} },
      { file: "IMG-20260603-WA0002.jpg", hash: "c2", quality: {} },
      // camera-roll photo, EXIF stripped, numeric name → falls through to mtime (upload day)
      { file: "1000167571.jpg", hash: "u9", mtime: "2027-01-01T10:00:00.000Z", quality: {} },
      // one that DOES carry a capture time — trusted, dropped into the middle of the trip
      { file: "dated.jpg", hash: "u8", exifTimestamp: "2026-06-02T19:30:00.000Z", quality: {} },
    ];
    const { timeline } = ingest(chat2, m4, {
      chatName: "t", protectFiles: new Set(["1000167571.jpg", "dated.jpg"]),
    });
    const at = Object.fromEntries(timeline.media.map((m) => [m.file, m.timestamp || ""]));
    const tripEnd = Math.max(...["IMG-20260602-WA0001.jpg", "IMG-20260603-WA0002.jpg"].map((f) => Date.parse(at[f])));
    const undated = Date.parse(at["1000167571.jpg"]);
    expect(undated).toBeGreaterThan(tripEnd);              // still last…
    expect(undated).toBeLessThan(tripEnd + 60_000);        // …but inside the trip, not in 2027
    expect(at["dated.jpg"]).toBe("2026-06-02T19:30:00.000Z");   // EXIF is never overridden
  });

  // CHANGED 2026-09-24: among the user's OWN uploads, only byte-identical files collapse. The
  // perceptual hash matched a family selfie to an empty beach at distance 1 on a real upload, so it
  // may not overrule a photo someone deliberately picked. Same shot, different bytes = both kept.
  it("keeps look-alike uploads (the user picked both); drops only identical bytes", () => {
    const P2 = "1111000011110000111100001111000011110000111100001111000011110000";
    const m3: RawMedia[] = [
      { file: "IMG-20260602-WA0001.jpg", hash: "c1", phash: "0011010110100101001101011010010100110101101001010011010110100101", quality: {} },
      { file: "new-a.jpg", hash: "n1", phash: P2, quality: {} },
      { file: "new-b.jpg", hash: "n2", phash: P2, quality: {} },   // same shot, different bytes
      { file: "new-c.jpg", hash: "n3", phash: "0000111100001111000011110000111100001111000011110000111100001111", quality: {} },
    ];
    const { timeline } = ingest(chat2, m3, {
      chatName: "t", protectFiles: new Set(["new-a.jpg", "new-b.jpg", "new-c.jpg"]),
    });
    const st = Object.fromEntries(timeline.media.map((m) => [m.file, m.included]));
    expect(st["new-a.jpg"]).toBe(true);
    expect(st["new-b.jpg"]).toBe(true);    // same-looking, different bytes: the user's call
    expect(st["new-c.jpg"]).toBe(true);    // genuinely different
  });
});

describe("media ids are STABLE across re-plans", () => {
  // The user's saved selection is a list of media ids. Ids used to be positional (m0, m1, … in
  // directory order), so a re-plan that added photos — or merely listed the directory in a
  // different order — handed the same id to a DIFFERENT photo, and the reel came back with shots
  // they never chose ("no it is not what i selected"). Ids are derived from the FILENAME now.
  const base: RawMedia[] = [
    { file: "IMG-20260602-WA0001.jpg", hash: "a", quality: {} },
    { file: "IMG-20260603-WA0002.jpg", hash: "b", quality: {} },
    { file: "IMG-20260604-WA0003.jpg", hash: "c", quality: {} },
  ];
  const idsOf = (raw: RawMedia[]) =>
    Object.fromEntries(ingest("", raw, { chatName: "t" }).timeline.media.map((m) => [m.file, m.id]));

  it("keeps every id when a new photo is added", () => {
    const before = idsOf(base);
    const after = idsOf([{ file: "my-new.jpg", hash: "z", quality: {} }, ...base]);
    for (const f of Object.keys(before)) expect(after[f]).toBe(before[f]);
  });

  it("keeps every id when the directory order changes", () => {
    const before = idsOf(base);
    const after = idsOf([...base].reverse());
    for (const f of Object.keys(before)) expect(after[f]).toBe(before[f]);
  });

  it("never gives two files the same id", () => {
    const ids = Object.values(idsOf(base));
    expect(new Set(ids).size).toBe(ids.length);
  });
});

// ── TAP-TO-PLACE ────────────────────────────────────────────────────────────────────────────
// An added photo carries no EXIF, so it defaults to the end of the trip and every upload clumps
// in the tail. When the user says where it belongs, that IS its time.
describe("added photos go where the user puts them", () => {
  const chat = [
    "02/06/2026, 10:00 - Maya: <Media omitted> IMG-1.jpg",
    "03/06/2026, 10:00 - Maya: <Media omitted> IMG-2.jpg",
    "04/06/2026, 10:00 - Maya: <Media omitted> IMG-3.jpg",
  ].join("\n");
  const media = [
    { file: "IMG-1.jpg", type: "image" as const, timestamp: "2026-06-02T10:00:00Z", placement: "exif" as const },
    { file: "IMG-2.jpg", type: "image" as const, timestamp: "2026-06-03T10:00:00Z", placement: "exif" as const },
    { file: "IMG-3.jpg", type: "image" as const, timestamp: "2026-06-04T10:00:00Z", placement: "exif" as const },
    { file: "added.jpg", type: "image" as const, timestamp: "2026-08-01T09:00:00Z", placement: "mtime" as const },
  ];
  const order = (t: { media: { file: string }[] }) => t.media.map((m) => m.file);

  it("lands at the end of the trip when nobody says otherwise", () => {
    const { timeline } = ingest(chat, media, { protectFiles: new Set(["added.jpg"]) });
    expect(order(timeline).at(-1)).toBe("added.jpg");
  });

  it("sits right after the shot the user picked", () => {
    const { timeline } = ingest(chat, media, {
      protectFiles: new Set(["added.jpg"]),
      placeAfter: new Map([["added.jpg", "IMG-1.jpg"]]),
    });
    expect(order(timeline)).toEqual(["IMG-1.jpg", "added.jpg", "IMG-2.jpg", "IMG-3.jpg"]);
  });

  it("falls back to the trip end when the anchor is gone", () => {
    const { timeline } = ingest(chat, media, {
      protectFiles: new Set(["added.jpg"]),
      placeAfter: new Map([["added.jpg", "DELETED.jpg"]]),
    });
    expect(order(timeline).at(-1)).toBe("added.jpg");
  });
});

// Moving a shot in the reel is the SAME operation as placing an upload — "put it after that one" —
// and it has to work on chat photos too, which have real timestamps. An explicit `order` list can't
// do this: trim.ts sorts chronologically afterwards and would undo it.
describe("a user can move any shot, not just their own uploads", () => {
  const chat = [
    "02/06/2026, 10:00 - Maya: <Media omitted> IMG-1.jpg",
    "03/06/2026, 10:00 - Maya: <Media omitted> IMG-2.jpg",
    "04/06/2026, 10:00 - Maya: <Media omitted> IMG-3.jpg",
  ].join("\n");
  const media = [
    { file: "IMG-1.jpg", type: "image" as const, timestamp: "2026-06-02T10:00:00Z", placement: "exif" as const },
    { file: "IMG-2.jpg", type: "image" as const, timestamp: "2026-06-03T10:00:00Z", placement: "exif" as const },
    { file: "IMG-3.jpg", type: "image" as const, timestamp: "2026-06-04T10:00:00Z", placement: "exif" as const },
  ];
  const order = (t: { media: { file: string }[] }) => t.media.map((m) => m.file);

  it("moves a dated chat photo, overriding its own EXIF", () => {
    const { timeline } = ingest(chat, media, { placeAfter: new Map([["IMG-3.jpg", "IMG-1.jpg"]]) });
    expect(order(timeline)).toEqual(["IMG-1.jpg", "IMG-3.jpg", "IMG-2.jpg"]);
  });

  it("leaves everything alone when nothing was moved", () => {
    const { timeline } = ingest(chat, media, {});
    expect(order(timeline)).toEqual(["IMG-1.jpg", "IMG-2.jpg", "IMG-3.jpg"]);
  });
});

// "why not put it in between the images?" — because the first version stacked every placed photo
// one second after its anchor, which just rebuilt the clump somewhere else.
describe("placed photos land in the gap, not on top of the anchor", () => {
  const timeOf = new Map([
    ["A.jpg", Date.parse("2026-06-03T10:00:00Z")],
    ["B.jpg", Date.parse("2026-06-03T10:40:00Z")],   // 40 minutes after A
    ["x.jpg", Date.parse("2026-08-01T00:00:00Z")],   // an upload, parked at the end
    ["y.jpg", Date.parse("2026-08-01T00:00:01Z")],
    ["z.jpg", Date.parse("2026-08-01T00:00:02Z")],
  ]);

  it("spreads several photos evenly between their anchor and the next shot", () => {
    const out = placedTimes(new Map([["x.jpg", "A.jpg"], ["y.jpg", "A.jpg"], ["z.jpg", "A.jpg"]]), timeOf);
    const mins = ["x.jpg", "y.jpg", "z.jpg"].map((f) => (Date.parse(out.get(f)!) - timeOf.get("A.jpg")!) / 60000);
    expect(mins).toEqual([10, 20, 30]);            // quarters of the 40-minute gap
    expect(Math.max(...mins)).toBeLessThan(40);    // never past the next shot
  });

  it("gives a photo room even when its anchor is the last shot", () => {
    const out = placedTimes(new Map([["x.jpg", "B.jpg"]]), timeOf);
    expect(Date.parse(out.get("x.jpg")!)).toBeGreaterThan(timeOf.get("B.jpg")!);
  });

  it("ignores a placement whose anchor no longer exists", () => {
    expect(placedTimes(new Map([["x.jpg", "GONE.jpg"]]), timeOf).size).toBe(0);
  });

  it("doesn't treat a photo that is itself moving as the 'next' shot", () => {
    // x, y and z sit at the end; placing x after A must measure the gap to B, not to y.
    const out = placedTimes(new Map([["x.jpg", "A.jpg"]]), timeOf);
    expect((Date.parse(out.get("x.jpg")!) - timeOf.get("A.jpg")!) / 60000).toBe(20);
  });
});

// A PHOTOS-ONLY TRIP IS ALL UPLOADS — they must not be near-deduped against each other. The
// added-photo check has a loose perceptual distance (≤5) and no time window, which is right for
// "my upload vs the chat's copy" and wrong for two of the user's own photos: on a real 44-photo
// upload it hid 31 genuinely different shots as "duplicates" (holiday photos sit close in phash —
// sky up, sea down). Only byte-identical uploads collapse; bursts are the time-windowed pass's job.
describe("photos-only upload: the user's own photos are not near-deduped against each other", () => {
  const P = "1100101001011010110010100101101011001010010110101100101001011010";
  const Q = "1100101001011010110010100101101011001010010110101100101001011001";   // distance 2 from P
  const media: RawMedia[] = [
    { file: "kite-1.jpg", hash: "a", phash: P, quality: {} },
    { file: "kite-2.jpg", hash: "b", phash: Q, quality: {} },   // similar-looking, different photo
    { file: "kite-2-again.jpg", hash: "b", phash: Q, quality: {} },   // the SAME file picked twice
  ];
  const protect = new Set(media.map((m) => m.file));
  const { timeline } = ingest("", media, { chatName: "t", protectFiles: protect });
  const state = Object.fromEntries(timeline.media.map((m) => [m.file, m.included]));

  it("keeps two different photos even when their perceptual hashes are close", () => {
    expect(state["kite-1.jpg"]).toBe(true);
    expect(state["kite-2.jpg"]).toBe(true);
  });
  it("still drops a byte-identical second copy", () => {
    expect(state["kite-2-again.jpg"]).toBe(false);
  });
});
