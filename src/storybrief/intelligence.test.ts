import { describe, it, expect } from "vitest";
import { StoryIntelligence } from "./intelligence";
import { clusterPlaces } from "./heuristic";
import { ingest, RawMedia } from "../ingest/ingest";
import { MediaItem } from "../ingest/timeline";
import { StoryEngine } from "../story/engine";
import { compileEditPlan } from "../editplan/compile";

// A 2-day synthetic trip: photos with reactions + a birthday video flagged
// "voice worth sounding" (the singing) + a loved closing shot.
const chat = [
  "[02/06/2026, 18:00:00] A: ‎<attached: IMG-20260602-WA0001.jpg>",
  "[02/06/2026, 18:01:00] B: wow amazing",
  "[02/06/2026, 18:02:00] C: love it",
  "[02/06/2026, 19:00:00] A: ‎<attached: IMG-20260602-WA0002.jpg>",
  "[03/06/2026, 10:00:00] A: ‎<attached: IMG-20260603-WA0003.jpg>",
  "[03/06/2026, 20:00:00] A: ‎<attached: VID-20260603-WA0004.mp4>",
  "[03/06/2026, 20:01:00] B: happy birthday!!",
  "[03/06/2026, 20:02:00] C: mazal tov",
  "[03/06/2026, 20:03:00] D: best night",
  "[03/06/2026, 21:00:00] A: ‎<attached: IMG-20260603-WA0005.jpg>",
  "[03/06/2026, 21:01:00] B: perfect ending",
].join("\n");

const media: RawMedia[] = [
  { file: "IMG-20260602-WA0001.jpg", hash: "a" },
  { file: "IMG-20260602-WA0002.jpg", hash: "b" },
  { file: "IMG-20260603-WA0003.jpg", hash: "c" },
  { file: "VID-20260603-WA0004.mp4", hash: "d", durationSec: 12, voiceWorthSounding: true },
  { file: "IMG-20260603-WA0005.jpg", hash: "e" },
];

const beats = Array.from({ length: 400 }, (_, i) => +(i * (60 / 120)).toFixed(4));
const idOf = (t: ReturnType<typeof ingest>["timeline"], file: string) =>
  t.media.find((m) => m.file === file)!.id;

describe("clusterPlaces", () => {
  it("splits visuals into time-gap clusters", () => {
    const v: MediaItem[] = [
      { id: "m0", file: "a.jpg", type: "image", source: "whatsapp", placement: "message", included: true, timestamp: "2026-06-02T18:00:00" },
      { id: "m1", file: "b.jpg", type: "image", source: "whatsapp", placement: "message", included: true, timestamp: "2026-06-02T19:00:00" },
      { id: "m2", file: "c.jpg", type: "image", source: "whatsapp", placement: "message", included: true, timestamp: "2026-06-03T20:00:00" },
    ];
    const places = clusterPlaces(v, 6);
    expect(places).toHaveLength(2);
    expect(places[0].media).toEqual(["m0", "m1"]);
    expect(places[1].media).toEqual(["m2"]);
  });
});

describe("StoryIntelligence (Timeline → StoryBrief)", () => {
  it("builds a validated brief with window, places, favourites, captions, drop", async () => {
    const { timeline, replyCounts } = ingest(chat, media);
    const si = new StoryIntelligence();
    expect(si.providerName).toBe("heuristic");
    const brief = await si.brief(timeline, { replyCounts, destination: "Paros" });

    expect(brief.trip.window).toEqual({ start: "2026-06-02", end: "2026-06-03" });
    expect(brief.places.length).toBe(3);                 // 18-19h, 10h, 20-21h clusters

    const vid = idOf(timeline, "VID-20260603-WA0004.mp4");
    const drop = brief.events.find((e) => e.place_on === "drop")!;
    expect(drop.media).toEqual([vid]);                   // birthday video = the drop
    expect(drop.audio).toBeTruthy();                     // flagged worth-sounding → nat-sound

    const fav = brief.crowd_favorites.find((c) => c.media === vid)!;
    expect(fav.reactions).toBe(3);
    expect(fav.must_include).toBe(true);

    const sendOff = brief.captions.find((c) => c.role === "send_off");
    expect(sendOff?.text).toBe("perfect ending");
    expect(brief.media?.find((a) => a.id === vid)?.type).toBe("video");
  });
});

describe("FULL PIPELINE — .zip → Timeline → StoryBrief → EditPlan → CompiledFilm", () => {
  it("turns a raw chat export into a beat-locked film with the birthday on the drop", async () => {
    const { timeline, replyCounts } = ingest(chat, media, { chatName: "the crew" });
    const brief = await new StoryIntelligence().brief(timeline, { replyCounts, destination: "Paros" });
    const plan = await new StoryEngine().plan(brief, { ctaUrl: "https://tripreel.app/x" });
    const film = compileEditPlan(plan, beats);

    const vid = idOf(timeline, "VID-20260603-WA0004.mp4");
    const boom = plan.moments.find((m) => m.transition === "boom")!;
    expect(boom.mediaId).toBe(vid);                       // birthday video lands on the drop
    expect(boom.mediaType).toBe("video");
    expect(boom.natSound?.duckMusicTo).toBe(0.2);         // its singing ducks the music
    expect(plan.endTitle?.url).toBe("https://tripreel.app/x");
    expect(film.segments.filter((s) => s.boom)).toHaveLength(1);
    expect(film.totalFrames).toBeGreaterThan(0);
  });
});
