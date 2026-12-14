import { Timeline } from "../ingest/timeline";
import { StoryBrief, loadStoryBrief } from "../story/brief";
import { BriefProvider, BriefSignals } from "./provider";
import { HeuristicBriefProvider } from "./heuristic";

// StoryIntelligence — the Story Intelligence phase orchestrator (build phase 4). Wraps a
// swappable BriefProvider (default: deterministic HeuristicBriefProvider) and always
// returns a VALIDATED StoryBrief, so a buggy provider can't poison the Story Engine.
//
//   Timeline ──[BriefProvider.generate]──▶ StoryBrief (validated)
//
// Pairs with StoryEngine (StoryBrief → EditPlan) to form the full AI pipeline; the
// provider name is hidden here (the moat boundary).
export class StoryIntelligence {
  private readonly provider: BriefProvider;
  constructor(provider: BriefProvider = new HeuristicBriefProvider()) {
    this.provider = provider;
  }

  get providerName(): string {
    return this.provider.name;
  }

  async brief(timeline: Timeline, signals: BriefSignals): Promise<StoryBrief> {
    const raw = await this.provider.generate(timeline, signals);
    return loadStoryBrief(raw);
  }
}
