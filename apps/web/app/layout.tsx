import type { ReactNode } from "react";
import Link from "next/link";
import Script from "next/script";
import { SiteNav } from "./components/SiteNav";
import "./globals.css";

// Capture Chrome's install prompt BEFORE it renders, so the automatic banner never interrupts a
// first-time visitor. We stash the event and let the UI offer install as a contextual button
// (see useInstallPrompt) only where it's useful — the WhatsApp chat door.
const SUPPRESS_AUTOINSTALL = `(function(){
  window.__bip = null;
  window.addEventListener('beforeinstallprompt', function(e){ e.preventDefault(); window.__bip = e; window.dispatchEvent(new Event('bip-change')); });
  window.addEventListener('appinstalled', function(){ window.__bip = null; window.dispatchEvent(new Event('bip-change')); });
})();`;

// Photos-first since the product review: the link preview (WhatsApp / iMessage / Instagram read
// these) must not pitch a WhatsApp export to someone who just has a camera roll.
export const metadata = {
  metadataBase: new URL("https://tripsreel.com"),
  title: "TripsReel — your trip photos, cut into a reel",
  description: "Add your trip photos. AI picks the best moments and cuts a beat-synced vertical reel, ready to share.",
  openGraph: {
    title: "TripsReel — your trip photos, cut into a reel",
    description: "Add your trip photos. AI picks the best moments and cuts a beat-synced vertical reel, ready to share.",
    images: ["/icon-512.png"],
  },
};

// Mobile-first: scale to the device width (the reel is vertical 9:16 — a phone product).
// viewportFit "cover" is REQUIRED for env(safe-area-inset-*) to resolve — the immersive full-screen
// flow uses those insets to clear the notch / Dynamic Island and the home-indicator / gesture bar.
export const viewport = { width: "device-width", initialScale: 1, viewportFit: "cover" as const, themeColor: "#08090c" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <Script id="suppress-autoinstall" strategy="beforeInteractive" dangerouslySetInnerHTML={{ __html: SUPPRESS_AUTOINSTALL }} />
      </head>
      <body>
        <div className="bg-grid" />
        <div style={{ position: "relative", zIndex: 2, minHeight: "100vh" }}>
          <nav className="nav">
            <Link href="/" className="brand">
              <span className="brand-mark">
                <span style={{ width: 0, height: 0, borderLeft: "9px solid #08090c", borderTop: "6px solid transparent", borderBottom: "6px solid transparent", marginLeft: 3 }} />
              </span>
              <span className="brand-name">Trips<span style={{ color: "var(--teal)" }}>Reel</span></span>
            </Link>
            <SiteNav />
          </nav>
          {children}
        </div>
      </body>
    </html>
  );
}
