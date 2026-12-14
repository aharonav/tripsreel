/** @type {import('next').NextConfig} */
const BACKEND = process.env.BACKEND_ORIGIN || "http://localhost:8000";

const nextConfig = {
  reactStrictMode: true,
  // Builds go to a SEPARATE dir (scripts/deploy-web.sh sets NEXT_DIST_DIR) and are swapped in only
  // when they succeed — a failed `next build` into the live .next took the site down (502) once.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // The live preview imports the ENGINE's Remotion composition (../../src/render) so the
  // in-editor player and the final mp4 are the same pixels — allow imports outside the app dir.
  experimental: { externalDir: true },
  // Preview/render assets are served from S3/CloudFront; allow remote video posters.
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "**" },
    ],
  },
  // Proxy API calls through Next so the browser only talks to one origin (this app) — no
  // second forwarded port, no CORS. The client uses a relative "/api" base (see lib/api.ts).
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${BACKEND}/:path*` }];
  },
};

module.exports = nextConfig;
