"use client";
import Link from "next/link";
import { api } from "@/lib/api";
import { useUser } from "@/lib/useUser";

const link = { fontSize: 13, color: "var(--muted-2)" } as const;

export function SiteNav() {
  const { user, loading } = useUser();
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 22 }}>
      <span className="nav-secondary" style={{ display: "flex", alignItems: "center", gap: 22 }}>
        <Link href="/#how" style={link}>How it works</Link>
        <Link href="/pricing" style={link}>Pricing</Link>
        {!loading && user && <Link href="/projects" style={link}>My reels</Link>}
      </span>
      {/* No "Sign in" CTA in the nav — sign-in is offered contextually at the unlock step. Signed-in
          users still get Sign out here. */}
      {!loading && user && (
        <button
          onClick={async () => { await api.logout().catch(() => {}); location.href = "/"; }}
          className="mono"
          style={{ fontSize: 12, color: "var(--teal)", border: "1px solid rgba(92,230,192,.3)", borderRadius: 999, padding: "7px 14px", background: "rgba(92,230,192,.06)" }}
        >Sign out</button>
      )}
    </div>
  );
}
