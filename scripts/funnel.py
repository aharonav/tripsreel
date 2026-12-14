#!/usr/bin/env python3
"""THE FUNNEL — the five numbers that decide whether to buy traffic.

Reads first-party events + the jobs table directly. No third-party tag, nothing an ad blocker or
mobile Safari can drop, and every step joins to real revenue.

    python3 scripts/funnel.py [days]
"""
import subprocess, sys

DAYS = int(sys.argv[1]) if len(sys.argv) > 1 else 30
SQL = f"""
WITH w AS (SELECT now() - interval '{DAYS} days' AS since)
SELECT
  (SELECT count(*) FROM events, w WHERE name='clip_view' AND created_at > w.since)              AS clip_views,
  (SELECT count(DISTINCT job_id) FROM events, w WHERE name='clip_view' AND created_at > w.since) AS clips_watched,
  (SELECT count(*) FROM events, w WHERE name='upload' AND created_at > w.since)                  AS uploads,
  (SELECT count(*) FROM events, w WHERE name='upload' AND ref IS NOT NULL AND created_at > w.since) AS uploads_from_a_clip,
  (SELECT count(*) FROM jobs, w WHERE state IN ('previewed','paid','rendered') AND created_at > w.since) AS reels_finished,
  (SELECT count(*) FROM events, w WHERE name='checkout' AND created_at > w.since)                AS reached_paywall,
  (SELECT count(*) FROM events, w WHERE name='paid' AND created_at > w.since)                    AS paid;
"""
out = subprocess.run(["sudo", "-u", "postgres", "psql", "-d", "tripreel", "-tA", "-F", "|", "-c", SQL],
                     capture_output=True, text=True).stdout.strip()
if not out:
    print("no data"); raise SystemExit
v = [int(x or 0) for x in out.split("|")]
views, clips, uploads, from_clip, reels, paywall, paid = v
pct = lambda a, b: f"{100*a/b:5.1f}%" if b else "    –"

print(f"\nLast {DAYS} days\n" + "─" * 46)
print(f"  shared reels watched      {views:6}   ({clips} different reels)")
print(f"  uploads started           {uploads:6}   {pct(uploads, views)} of viewers")
print(f"    …of those, from a clip  {from_clip:6}   {pct(from_clip, uploads)} of uploads")
print(f"  reels finished            {reels:6}   {pct(reels, uploads)} of uploads")
print(f"  reached the paywall       {paywall:6}   {pct(paywall, reels)} of reels")
print(f"  paid                      {paid:6}   {pct(paid, paywall)} of paywall")
print("─" * 46)
# THE number: does one shared reel produce another reel?
k = from_clip / clips if clips else 0
print(f"\n  VIRAL COEFFICIENT   {k:.2f} reels created per reel shared")
print("  " + ("above 1.0 → it grows by itself, don't buy traffic"
              if k >= 1 else
              "below 1.0 → each reel needs help; fix the share loop before paying for ads"))
print(f"\n  At $9 (≈$7.50 net, <$1 compute) a sale is worth ~$6.50.")
print("  Paid social CAC for a cold impulse buy is $15–40 — so ads only work if this number climbs.\n")
