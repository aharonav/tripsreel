"use client";
import { useEffect, useState } from "react";

// Reads the install prompt captured (and suppressed) in layout.tsx, so the UI can offer install
// as a button on its own terms instead of Chrome's intrusive auto-banner.
type BIP = Event & { prompt: () => void; userChoice: Promise<{ outcome: string }> };

export function useInstallPrompt() {
  const [available, setAvailable] = useState(false);

  useEffect(() => {
    const w = window as unknown as { __bip?: BIP | null };
    const update = () => setAvailable(!!w.__bip);
    update();
    window.addEventListener("bip-change", update);
    return () => window.removeEventListener("bip-change", update);
  }, []);

  async function install() {
    const w = window as unknown as { __bip?: BIP | null };
    const e = w.__bip;
    if (!e) return false;
    e.prompt();
    const res = await e.userChoice.catch(() => ({ outcome: "dismissed" as const }));
    if (res.outcome === "accepted") { w.__bip = null; window.dispatchEvent(new Event("bip-change")); }
    return res.outcome === "accepted";
  }

  return { available, install };
}
