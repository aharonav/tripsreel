import type { ReactNode } from "react";

// THE LINK PREVIEW OF A SHARED REEL. The page itself is a client component, so without this it
// inherited the site's pitch — a friend's trip landed in WhatsApp as "your group chat is a whole
// movie · Drop your trip's WhatsApp export". This is the friend's film, not our ad: say what it is.
const TITLE = "Our trip, cut like a movie 🎬";
const DESCRIPTION = "Tap to watch the reel — made from our trip photos.";

export const metadata = {
  title: TITLE,
  description: DESCRIPTION,
  openGraph: { title: TITLE, description: DESCRIPTION, type: "video.other", images: ["/icon-512.png"] },
  twitter: { card: "summary", title: TITLE, description: DESCRIPTION },
};

export default function ClipLayout({ children }: { children: ReactNode }) {
  return children;
}
