// WHICH PHOTO IS THE BIRTHDAY.
//
// The chat tells us WHEN the big moment was — someone writes "mazal tov" or "תודה לכולם" and that
// message is the crowd voting. But it can't tell us WHICH photo, because a WhatsApp export has no
// real reply threading: a text is attributed to the most recently POSTED photo before it (see
// ingest/reply.ts). At a party that is almost never the cake. People post a burst of shots, then
// somebody types the thank-you, so the message lands on whatever was shared last.
//
// Measured on a real reel: the hero came out as IMG-...WA0037.jpg — the photo under
// "תודה לכולם... באמת מרגש" — and the drop fired on a thank-you snapshot instead of the candles.
// The user's verdict, twice: "the drop was not on the birthday".
//
// So use both signals for what each is good at: the message votes for the MOMENT, and the vision
// notes (describe.ts already flags cake_candles / toast, deliberately strictly) pick the PHOTO
// inside it. Never invents a hero — with no flagged photo nearby it returns the chat's choice
// unchanged, and the user's ★ still overrides everything.

/** How far back from the celebration message a photo can be and still be "that moment". */
export const CELEBRATION_LOOKBACK_SEC = 20 * 60;

// cake beats a toast: candles are the singular moment, glasses go up all trip.
const RANK: Record<string, number> = { cake_candles: 2, toast: 1 };

export function pickCelebrationHero(
  target: string,
  postedAt: Map<string, number>,               // mediaId → when it appeared IN THE CHAT (ms)
  celebrationOf: Map<string, string | undefined>,  // mediaId → "cake_candles" | "toast" | "none"
  lookbackSec: number = CELEBRATION_LOOKBACK_SEC,
): string {
  const t = postedAt.get(target);
  if (t == null) return target;
  // The target itself is the moment when it's already the flagged shot.
  if (RANK[celebrationOf.get(target) ?? ""]) return target;

  const from = t - lookbackSec * 1000;
  let best: string | null = null, bestRank = 0, bestT = -Infinity;
  for (const [id, at] of postedAt) {
    if (at > t || at < from) continue;                  // only the run-up to the message
    const rank = RANK[celebrationOf.get(id) ?? ""] ?? 0;
    if (!rank) continue;
    // Highest rank wins; among equals, the one closest to the message (the shot being reacted to).
    if (rank > bestRank || (rank === bestRank && at > bestT)) { best = id; bestRank = rank; bestT = at; }
  }
  return best ?? target;
}
