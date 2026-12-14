// The Story Engine (design spec §3, build phase 5): StoryBrief → EditPlan, with the
// LLM provider hidden behind a swappable boundary. This barrel is the public surface.

export { StoryEngine } from "./engine";
export type { PlanOptions } from "./engine";

export { loadStoryBrief } from "./brief";
export type {
  StoryBrief, Trip, TripWindow, AtmosphereMatch, Exclusions,
  Place, BriefEvent, EventAudio, CrowdFavorite, BriefCaption, EventType, PlaceOn,
  MediaAsset, CaptionMatch,
} from "./brief";

export type {
  LLMProvider, Curation, CuratedMoment, CurateOptions, Length, NatSoundIntent,
} from "./provider";

export { RulesProvider } from "./providers/rules";

export { composeEditPlan } from "./compose";
export type { ComposeOptions } from "./compose";

export { scheduleToMusic } from "./schedule";

export { TEMPLATES, templateForVibe } from "./templates";
export type { Template, TemplateName } from "./templates";
