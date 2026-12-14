import { staticFile } from "remotion";

// One resolver for every asset reference in the composition. In the render CLI, paths are
// relative ("media/x.jpg", "fonts/Heebo.ttf") and resolve against --public-dir via staticFile().
// In the browser, the SAME components run inside @remotion/player and receive absolute URLs
// (signed R2 media, API-streamed music) — those pass through untouched. This is what lets one
// composition be both the final render and the live in-editor preview.
export const asset = (p: string): string =>
  /^(https?:)?\/\//.test(p) || p.startsWith("blob:") || p.startsWith("data:") ? p : staticFile(p);
