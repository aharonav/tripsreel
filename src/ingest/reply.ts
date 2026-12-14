import { MediaItem, Message, ReplyMatch } from "./timeline";

// Reaction→photo mapping, made HONEST. A WhatsApp text export has no real reply
// threading or emoji reactions (design §3 honest-limit), so we infer which message is a
// "reaction" to which photo by TIME PROXIMITY: a text message shortly after a photo,
// before the next photo, is treated as a reply to it. Each link records how it was
// derived (`replyMatch`) so nothing pretends to be ground truth. Pure + deterministic.

export interface ReplyConfig {
  windowSec: number; // a text within this many seconds of a photo counts as a reply
}
export const DEFAULT_REPLY: ReplyConfig = { windowSec: 600 }; // 10 minutes

// Annotates messages in place with repliesToMediaId / replyMatch, and returns a
// per-media reply count (the data-driven "crowd favourite" signal).
export function mapReplies(
  media: MediaItem[],
  messages: Message[],
  cfg: ReplyConfig = DEFAULT_REPLY,
): Map<string, number> {
  const counts = new Map<string, number>();

  // Anchor each photo at the time it was POSTED in the chat (its attaching message),
  // NOT its capture time — replies are relative to when it appeared in the conversation.
  // (A camera-roll photo's EXIF can be hours off from when it was shared.) Voice notes
  // and dropped/junk media can't be "reacted to", so they're not anchors.
  const type = new Map(media.map((m) => [m.id, m]));
  const anchors: { mediaId: string; t: number; sender: string }[] = [];
  for (const msg of messages) {
    const item = msg.attachesMediaId ? type.get(msg.attachesMediaId) : undefined;
    if (!item || item.type === "audio" || !item.included || !msg.timestamp) continue;
    anchors.push({ mediaId: item.id, t: Date.parse(msg.timestamp), sender: msg.sender });
  }
  anchors.sort((a, b) => a.t - b.t);

  for (const msg of messages) {
    if (msg.attachesMediaId || !msg.text.trim() || !msg.timestamp) continue;
    const t = Date.parse(msg.timestamp);
    // The most recently posted photo at/just before this message.
    let cand: { mediaId: string; t: number; sender: string } | undefined;
    for (const a of anchors) {
      if (a.t <= t) cand = a; else break;
    }
    if (!cand) continue;
    if ((t - cand.t) / 1000 > cfg.windowSec) continue;
    const match: ReplyMatch = msg.sender === cand.sender ? "sender" : "proximity";
    msg.repliesToMediaId = cand.mediaId;
    msg.replyMatch = match;
    counts.set(cand.mediaId, (counts.get(cand.mediaId) ?? 0) + 1);
  }
  return counts;
}
