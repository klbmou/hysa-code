export interface RateLimitConfig {
  windowMs: number;
  maxRequests: number;
}

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

export class RateLimiter {
  private buckets = new Map<string, RateLimitEntry>();

  constructor(private config: RateLimitConfig, private now: () => number = Date.now) {}

  check(key: string): { allowed: boolean; retryAfter: number } {
    const now = this.now();
    const entry = this.buckets.get(key);

    if (!entry || now >= entry.resetAt) {
      this.buckets.set(key, { count: 1, resetAt: now + this.config.windowMs });
      return { allowed: true, retryAfter: 0 };
    }

    if (entry.count >= this.config.maxRequests) {
      return { allowed: false, retryAfter: Math.ceil((entry.resetAt - now) / 1000) };
    }

    entry.count++;
    return { allowed: true, retryAfter: 0 };
  }

  /** Non-mutating check: is the key currently over its limit? */
  isLimited(key: string): { limited: boolean; retryAfter: number } {
    const now = this.now();
    const entry = this.buckets.get(key);
    if (!entry || now >= entry.resetAt) return { limited: false, retryAfter: 0 };
    if (entry.count >= this.config.maxRequests) {
      return { limited: true, retryAfter: Math.ceil((entry.resetAt - now) / 1000) };
    }
    return { limited: false, retryAfter: 0 };
  }

  /** Record one event against the key without enforcing the limit. */
  record(key: string): number {
    const now = this.now();
    const entry = this.buckets.get(key);
    if (!entry || now >= entry.resetAt) {
      this.buckets.set(key, { count: 1, resetAt: now + this.config.windowMs });
      return 1;
    }
    entry.count++;
    return entry.count;
  }

  clear(): void {
    this.buckets.clear();
  }
}
