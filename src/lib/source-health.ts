/**
 * A monitored source that hasn't been read successfully for this long is stale, even if nothing reported an error:
 * the 8 AM refresh reaches every source once a day, so 30 hours means at least one day was missed.
 */
export const STALE_AFTER_MS = 30 * 3600_000;

export type Health = "healthy" | "stale" | "degraded" | "failing" | "pending" | "disabled" | "unverified" | "manual";

export function sourceHealth(
  s: { enabled: boolean; verified: boolean; method: string; consecutiveFailures: number; lastSuccessAt: number | null },
  now = Date.now(),
): Health {
  if (s.method === "manual") return "manual";
  if (!s.verified) return "unverified";
  if (!s.enabled) return "disabled";
  if (s.consecutiveFailures >= 3) return "failing";
  if (s.consecutiveFailures > 0) return "degraded";
  if (!s.lastSuccessAt) return "pending";
  if (now - s.lastSuccessAt > STALE_AFTER_MS) return "stale";
  return "healthy";
}

/** Counts for the Overview. Disabled sources are counted apart from the ones being monitored. */
export function healthSummary(list: Parameters<typeof sourceHealth>[0][], now = Date.now()) {
  const h = list.map((s) => sourceHealth(s, now));
  const n = (k: Health) => h.filter((x) => x === k).length;
  const monitored = h.filter((x) => x !== "disabled" && x !== "unverified" && x !== "manual").length;
  return { monitored, healthy: n("healthy"), stale: n("stale"), degraded: n("degraded"), failing: n("failing"), pending: n("pending"), disabled: n("disabled") };
}
