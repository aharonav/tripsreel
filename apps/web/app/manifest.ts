import type { MetadataRoute } from "next";

// PWA manifest. The `share_target` is the whole point: once TripsReel is installed (added to
// the home screen) on Android, it appears in the system share sheet — so WhatsApp "Export chat"
// (or the Photos app) can send the file straight into the app, which POSTs to /share-target.
// iOS doesn't support share_target, so there it's just a normal installable web app.
export default function manifest(): MetadataRoute.Manifest {
  return {
    // Distinct app identity. Chrome keys its post-uninstall reinstall cooldown on the app id
    // (defaults to start_url), so giving an explicit id lets a stuck reinstall go through cleanly.
    id: "/?app=tripsreel",
    name: "TripsReel",
    short_name: "TripsReel",
    description: "Turn your group trip into a beat-synced memory reel.",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#08090c",
    theme_color: "#08090c",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
    // Not in Next's Manifest type yet, but Next serializes the returned object verbatim.
    // Lets the start page ask Chrome whether TripsReel is already installed (getInstalledRelatedApps),
    // so the "Pick from WhatsApp" guide skips the add-to-home-screen step for people who have it.
    related_applications: [{ platform: "webapp", url: "https://tripsreel.com/manifest.webmanifest" }],
    share_target: {
      action: "/share-target",
      method: "POST",
      enctype: "multipart/form-data",
      params: {
        title: "title",
        text: "text",
        url: "url",
        files: [
          { name: "file", accept: ["application/zip", "application/x-zip-compressed", "text/plain", "image/*", "video/*", ".zip", ".txt"] },
        ],
      },
    },
  } as MetadataRoute.Manifest & { share_target: unknown };
}
