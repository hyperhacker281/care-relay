/**
 * A fixed-window request counter per key, kept in memory. Enough for one small API
 * container; Cloudflare's own rate limit sits in front of it as well.
 */
export class RateLimiter {
  /**
   * :param limit: Requests allowed per key in one window.
   * :param windowMs: The window length in milliseconds.
   * :param now: Clock, for tests.
   */
  constructor(limit, windowMs, now = Date.now) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.now = now;
    this.counts = new Map();
  }

  /**
   * Count one request.
   *
   * :param key: Who is asking, such as the client IP.
   * :return: {allowed, retryAfterSeconds}.
   */
  take(key) {
    const time = this.now();
    let entry = this.counts.get(key);
    if (!entry || time >= entry.resetAt) {
      entry = {count: 0, resetAt: time + this.windowMs};
      this.counts.set(key, entry);
    }
    entry.count += 1;
    if (this.counts.size > 10000) {
      this.sweep(time);
    }
    return {
      allowed: entry.count <= this.limit,
      retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - time) / 1000)),
    };
  }

  /**
   * Give back one counted request, such as a login that turned out to be correct.
   *
   * :param key: The same key given to take().
   */
  refund(key) {
    const entry = this.counts.get(key);
    if (entry && entry.count > 0) {
      entry.count -= 1;
    }
  }

  /**
   * Forget windows that have ended.
   *
   * :param time: The current time.
   */
  sweep(time) {
    for (const [key, entry] of this.counts) {
      if (time >= entry.resetAt) {
        this.counts.delete(key);
      }
    }
  }
}
