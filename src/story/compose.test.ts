import { describe, it, expect } from "vitest";
import { composeEditPlan } from "./compose";
import { Curation } from "./provider";

const base: Curation = {
  title: "Trip 2026",
  template: "cinematic",
  music: "music/track.mp3",
  moments: [
    { mediaId: "m1", role: "hook", energy: "high" },
    { mediaId: "m2", role: "journey", energy: "high" },
    { mediaId: "m3", role: "journey", energy: "warm",
      caption: { media: "m3", text: "תענוג", sender: "Shirley", reacted_to: true } },
    { mediaId: "m4", role: "journey", energy: "high", isBuildup: true },
    { mediaId: "m5", role: "peak", energy: "calm", isDrop: true,
      caption: { media: "m5", text: "happy birthday!" } },
    { mediaId: "m6", role: "send_off", energy: "warm",
      caption: { media: "m6", text: "it was perfect", role: "send_off" } },
  ],
  endTitle: { title: "Trip 2026", url: "https://tripreel.app" },
};

describe("composeEditPlan", () => {
  const plan = composeEditPlan(base);

  it("maps every curated moment to an EditPlan moment", () => {
    expect(plan.moments).toHaveLength(base.moments.length);
    expect(plan.moments.map((m) => m.mediaId)).toEqual(["m1", "m2", "m3", "m4", "m5", "m6"]);
  });

  it("lands the drop as a boom with a zoom-punch", () => {
    const drop = plan.moments[4];
    expect(drop.transition).toBe("boom");
    expect(drop.kenBurns).toBe("zoom_in");
  });

  it("flags the build-up ramp", () => {
    expect(plan.moments[3].buildup).toBe(true);
  });

  it("rotates Ken Burns so no two consecutive shots share a move", () => {
    for (let i = 1; i < plan.moments.length; i++) {
      expect(plan.moments[i].kenBurns).not.toBe(plan.moments[i - 1].kenBurns);
    }
  });

  it("keeps captions sparse — a few lines, not one slapped on every shot", () => {
    const caps = plan.moments.map((m) => m.caption).filter(Boolean);
    expect(caps.length).toBeGreaterThan(0);
    expect(caps.length).toBeLessThanOrEqual(Math.ceil(plan.moments.length / 2));
  });

  it("promotes the send-off line to the closing card and clears it from the last shot", () => {
    // With no typed sign-off, the group's own send-off message becomes the closing card — and is
    // removed from the final shot so the same words never appear twice.
    expect(plan.closingLine).toBe("it was perfect");
    expect(plan.moments[5].caption).toBeUndefined();
  });

  it("uses a typed sign-off over the chat's send-off line", () => {
    const p = composeEditPlan(base, { closingLine: "next year again 🥂" });
    expect(p.closingLine).toBe("next year again 🥂");
  });

  it("carries the closing card with its viral CTA url", () => {
    expect(plan.endTitle?.url).toBe("https://tripreel.app");
  });

  it("respects the nostalgic template (fades everywhere)", () => {
    const soft = composeEditPlan({ ...base, template: "nostalgic" });
    // non-drop transitions are all fades
    const nonDrop = soft.moments.filter((m) => m.transition !== "boom");
    expect(nonDrop.every((m) => m.transition === "fade")).toBe(true);
  });
});

describe("composeEditPlan — media types & nat-sound", () => {
  it("holds video frames steady (no Ken Burns) and mutes montage video", () => {
    const plan = composeEditPlan({
      ...base,
      moments: [{ mediaId: "v1", role: "journey", energy: "high", mediaType: "video", trimStartSec: 3 }],
    });
    expect(plan.moments[0].mediaType).toBe("video");
    expect(plan.moments[0].kenBurns).toBe("still");
    expect(plan.moments[0].trimStartSec).toBe(3);
    expect(plan.moments[0].mute).toBe(true);
  });

  it("features a video's own audio and ducks the music when nat-sound is set", () => {
    const plan = composeEditPlan({
      ...base,
      moments: [{ mediaId: "v1", role: "peak", energy: "calm", isDrop: true, mediaType: "video", natSound: {} }],
    });
    const m = plan.moments[0];
    expect(m.mute).toBe(false);
    expect(m.natSound?.duckMusicTo).toBe(0.2);
    expect(m.natSound?.gain).toBe(1);
    expect(m.transition).toBe("boom");
  });

  it("overlays a voice note (audio media) via natSound.mediaId", () => {
    const plan = composeEditPlan({
      ...base,
      moments: [{ mediaId: "p1", role: "journey", energy: "warm", natSound: { mediaId: "vn1" } }],
    });
    expect(plan.moments[0].natSound?.mediaId).toBe("vn1");
    expect(plan.moments[0].natSound?.duckMusicTo).toBe(0.2);
  });

  it("leaves a plain image moment with no media-type/audio fields", () => {
    const plan = composeEditPlan(base);
    expect(plan.moments[0].mediaType).toBeUndefined();
    expect(plan.moments[0].natSound).toBeUndefined();
    expect(plan.moments[0].mute).toBeUndefined();
  });
});
