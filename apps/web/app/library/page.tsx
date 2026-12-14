import { redirect } from "next/navigation";

// Your films live in ONE place now: /reels (works signed out, merges the server list when signed
// in). This was the old 'my clips' list from before that existed — kept as a redirect so
// old links and bookmarks still land somewhere sensible.
export default function Page() {
  redirect("/reels");
}
