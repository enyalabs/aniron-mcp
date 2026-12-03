/**
 * Fixed-window, per-key counter held in memory. Good enough for one instance; with more than one
 * the effective limit is N x the setting, so move this to the edge before scaling out (ADR).
 */
export function createRateLimiter(limit: number, windowMs = 60_000, now: () => number = Date.now) {
  const hits = new Map<string, { count: number; resetAt: number }>();

  // Without a sweep, one request per distinct address would grow the map forever.
  const sweep = setInterval(() => {
    for (const [k, v] of hits) if (v.resetAt <= now()) hits.delete(k);
  }, windowMs);
  sweep.unref();

  return {
    /** Records one request; `allowed: false` carries the seconds until the window reopens. */
    take(key: string): { allowed: true } | { allowed: false; retryAfterSec: number } {
      const t = now();
      const cur = hits.get(key);
      if (!cur || cur.resetAt <= t) {
        hits.set(key, { count: 1, resetAt: t + windowMs });
        return { allowed: true };
      }
      cur.count += 1;
      if (cur.count <= limit) return { allowed: true };
      return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((cur.resetAt - t) / 1000)) };
    },
    close: () => clearInterval(sweep),
  };
}
