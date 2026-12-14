import { Timeline } from "../ingest/timeline";
import { StoryBrief } from "../story/brief";

// The Story Intelligence boundary (design spec §3, build phase 4): read the Timeline +
// signals and emit a StoryBrief — the trip's *understanding*. Like the Story Engine's
// LLMProvider, this is the swappable AI seam: the provider name never leaks past it, and
// the default adapter is deterministic + offline so the whole pipeline is testable. A
// real multimodal model (which also SEES the photos for places/events/destination)
// implements the same method and drops in behind this interface.

export interface BriefSignals {
  // Per-media reply count from Ingest's proximity mapping (the crowd-favourite signal).
  replyCounts: Map<string, number>;
  // Optional overrides a real model (or the user) can supply that pixels/text can't give:
  destination?: string;
  vibe?: string;
  bpm?: number;
  // One-line description of EVERY eligible photo (from the parallel Flash describe pass). Lets the
  // brief reference photos it wasn't shown as images — lifting the image-cap ceiling on the journey.
  photoIndex?: string;
}

export interface BriefProvider {
  readonly name: string;
  generate(timeline: Timeline, signals: BriefSignals): Promise<StoryBrief>;
}
