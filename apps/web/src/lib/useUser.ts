"use client";
import { useEffect, useState } from "react";
import { api } from "./api";
import type { User } from "./types";

// Current signed-in user (or null). Polls /auth/me once on mount.
export function useUser() {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    api.me().then((r) => setUser(r.user)).catch(() => setUser(null)).finally(() => setLoading(false));
  }, []);
  return { user, loading };
}
