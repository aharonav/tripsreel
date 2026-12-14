// Story Intelligence (build phase 4): Timeline → StoryBrief, with the AI provider hidden
// behind a swappable boundary. Public surface.

export { StoryIntelligence } from "./intelligence";
export { HeuristicBriefProvider, clusterPlaces, DEFAULT_HEURISTIC } from "./heuristic";
export type { HeuristicConfig } from "./heuristic";
export type { BriefProvider, BriefSignals } from "./provider";

export { GeminiBriefProvider, selectCandidateImages, parseBriefResponse } from "./providers/gemini";
export type { GeminiOptions } from "./providers/gemini";

export { HybridBriefProvider, mergeBriefs } from "./providers/hybrid";
export type { HybridOptions } from "./providers/hybrid";
