// Failed-credential limiter: caps how fast anyone can guess the passcode or
// the Eva key. Per client IP, MAX_FAILURES wrong guesses inside WINDOW_MS lock
// that IP out for LOCKOUT_MS. While locked, every check is refused with 429
// *without comparing* — otherwise a lockout would still answer "right" vs
// "wrong" and guessing could carry on. A success clears the IP's count.
//
// In memory: the app is one PM2 process, and a restart forgetting the counts
// only resets a 15-minute penalty. Client IP comes from req.ip, so the app must
// set `trust proxy` to match the proxies in front of it (index.ts).

export type LimiterOptions = { maxFailures?: number; windowMs?: number; lockoutMs?: number; now?: () => number };

type Entry = { failures: number[]; lockedUntil: number };

export class AttemptLimiter {
  private readonly entries = new Map<string, Entry>();
  private readonly maxFailures: number;
  private readonly windowMs: number;
  private readonly lockoutMs: number;
  private readonly now: () => number;

  constructor(opts: LimiterOptions = {}) {
    this.maxFailures = opts.maxFailures ?? 10;
    this.windowMs = opts.windowMs ?? 15 * 60_000;
    this.lockoutMs = opts.lockoutMs ?? 15 * 60_000;
    this.now = opts.now ?? Date.now;
  }

  /** Seconds until `key` may try again, or 0 if it isn't locked out. */
  retryAfter(key: string): number {
    const e = this.entries.get(key);
    const t = this.now();
    if (!e || e.lockedUntil <= t) return 0;
    return Math.ceil((e.lockedUntil - t) / 1000);
  }

  fail(key: string): void {
    const t = this.now();
    const e = this.entries.get(key) ?? { failures: [], lockedUntil: 0 };
    e.failures = e.failures.filter((f) => f > t - this.windowMs);
    e.failures.push(t);
    if (e.failures.length >= this.maxFailures) {
      e.lockedUntil = t + this.lockoutMs;
      e.failures = [];
    }
    this.entries.set(key, e);
    this.prune(t);
  }

  succeed(key: string): void {
    this.entries.delete(key);
  }

  // Keep the map from growing without bound under a spray of addresses.
  private prune(t: number): void {
    if (this.entries.size < 10_000) return;
    for (const [k, e] of this.entries) {
      if (e.lockedUntil <= t && e.failures.every((f) => f <= t - this.windowMs)) this.entries.delete(k);
    }
  }
}

export function clientKey(req: { ip?: string; socket?: { remoteAddress?: string } }): string {
  return req.ip ?? req.socket?.remoteAddress ?? "unknown";
}
