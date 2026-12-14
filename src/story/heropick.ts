// WHICH MOMENT IS THE DROP — for any trip, not just a birthday.
//
// The old rule gated on celebration words (`מזל טוב | happy birthday | 🎂…`), so it only fired for
// a party, and only in two languages. Everything else fell through to a vision model guessing the
// climax from pixels. But the group already told us which moment mattered — they talked about it.
// A summit, a proposal, a first swim, someone falling in the pool: whatever the occasion and
// whatever the language, the chat lights up. That signal (`replyCounts`, computed at ingest) is
// occasion-agnostic and language-agnostic, so it is now the RULE, and the birthday words and the
// cake/toast vision flag are boosters that break near-ties rather than gates that decide.
//
// Honest limits, both visible in the score: a WhatsApp export has no real threading, so a "reply"
// is a text that arrived shortly after a photo (ingest/reply.ts) — which also catches logistics
// chatter that happens to follow a photo. So questions score nothing ("what time is dinner?" is a
// conversation, not applause) and short exclamations score extra (that IS applause).

export interface HeroSignals {
  /** Texts attributed to this photo, in chat order. */
  replies: string[];
  /** cake_candles | toast | none — describe.ts's deliberately strict flag. */
  celebrationFlag?: string;
  /** The vision model's own pick for the trip's climax. */
  aiPick?: boolean;
  /** When it was posted in the chat (ms) — deterministic tie-break, so re-rolls don't wobble. */
  postedAt?: number;
}

const CELEBRATION = /מזל טוב|יום הולדת|happy\s*birthday|🎂|🎉|🥳|🥂|🍾|🎁/i;
const EMOJI_ONLY = /^[\p{Extended_Pictographic}\p{Emoji_Component}\s!?.…]+$/u;

export const WEIGHTS = {
  reaction: 1,        // an ordinary reply
  applause: 1.5,      // emoji-only or a few words — the shape of a reaction, not a conversation
  question: 0,        // logistics that merely followed a photo
  celebration: 2,     // the reply says mazal tov / happy birthday / 🎉
  cake: 2,            // the eyes saw candles
  toast: 1,           // glasses go up all trip — weaker
  aiPick: 1.5,        // the vision model's climax pick
};

/** What one reply is worth. Exported for the tests that pin these shapes down. */
export function replyWeight(text: string): number {
  const t = text.trim();
  if (!t) return 0;
  if (t.includes("?") || t.includes("？")) return WEIGHTS.question;
  const words = t.split(/\s+/).length;
  if (EMOJI_ONLY.test(t) || words <= 3) return WEIGHTS.applause;
  return WEIGHTS.reaction;
}

export function scoreHero(s: HeroSignals): number {
  let score = 0;
  for (const r of s.replies) {
    score += replyWeight(r);
    if (CELEBRATION.test(r)) score += WEIGHTS.celebration;
  }
  if (s.celebrationFlag === "cake_candles") score += WEIGHTS.cake;
  else if (s.celebrationFlag === "toast") score += WEIGHTS.toast;
  if (s.aiPick) score += WEIGHTS.aiPick;
  return score;
}

export interface HeroChoice { mediaId: string; score: number; why: string }

/**
 * The trip's peak, or null when nothing stands out at all (a silent chat with no vision pick —
 * the curation's own peak then stays, rather than anointing an arbitrary photo).
 */
export function pickHero(candidates: Map<string, HeroSignals>): HeroChoice | null {
  let best: HeroChoice | null = null;
  let bestAt = -Infinity;
  for (const [mediaId, s] of candidates) {
    const score = scoreHero(s);
    if (score <= 0) continue;
    const at = s.postedAt ?? 0;
    // Deterministic: higher score wins, then the EARLIER moment — a re-roll must not wobble.
    if (!best || score > best.score || (score === best.score && at < bestAt)) {
      best = { mediaId, score, why: why(s) };
      bestAt = at;
    }
  }
  return best;
}

function why(s: HeroSignals): string {
  const bits: string[] = [];
  const talked = s.replies.filter((r) => replyWeight(r) > 0).length;
  if (talked) bits.push(`${talked} reaction${talked > 1 ? "s" : ""}`);
  if (s.replies.some((r) => CELEBRATION.test(r))) bits.push("celebration words");
  if (s.celebrationFlag && s.celebrationFlag !== "none") bits.push(s.celebrationFlag);
  if (s.aiPick) bits.push("AI visual pick");
  return bits.join(" + ") || "no signal";
}
