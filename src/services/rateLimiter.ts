/**
 * Client-side pacing for Capital.com's request limit.
 *
 * Capital.com allows 10 requests per second per user to each endpoint and refuses the rest with
 * HTTP 429 `error.too-many.requests` (open-api.capital.com, "Do you have any limitations on your
 * API?"). Measured on Demo:
 * - 12 closes sent at once got two 429s; 12 closes started 100 ms apart still got one.
 * - Opens, closes and reads of /positions draw on one budget, so the limit is kept per endpoint
 *   group (positions, workingorders, confirms, history), across methods.
 * - The broker works through one account's requests one at a time (~50 ms each) and counts them
 *   as it handles them: 9 closes sent together were answered between 0.4 s and 0.8 s, and 3 more
 *   sent 1 s after the first ones still got two 429s. So a request occupies its slot from when it
 *   is sent until one window after its answer arrived, not one window after it was sent.
 *
 * A request is delayed only when sending it now could exceed the limit, so a batch (e.g. Flatten
 * All) goes out as fast as the broker accepts it, and a single order is never delayed.
 */

export interface RateLimiterOptions {
  /** Requests allowed per group within one window. Kept below 10 for jitter in arrival times. */
  max: number;
  windowMs: number;
  /** How often a request re-checks while every slot is held by a request still in flight. */
  busyRetryMs?: number;
}

export const CAPITAL_RATE_LIMIT: RateLimiterOptions = { max: 9, windowMs: 1000 };

/** A taken slot. Call `release` once the broker has answered (or the request failed). */
export interface RateLimitSlot {
  /** Absent when the slot was free at once: send in the same tick. Otherwise send after it. */
  wait?: Promise<void>;
  release(): void;
}

export interface RateLimiter {
  acquire(group: string): RateLimitSlot;
}

export function createRateLimiter(
  { max, windowMs, busyRetryMs = 25 }: RateLimiterOptions,
  now: () => number = () => Date.now(),
): RateLimiter {
  /** Per group: when each counted request was answered; Infinity while it is in flight. */
  const answeredAt = new Map<string, Array<{ at: number }>>();
  // Callers of one group take slots in call order.
  const tails = new Map<string, Promise<unknown>>();

  /** Takes a slot if one is free right now; otherwise returns how long to wait before retrying. */
  const tryTake = (group: string, entry: { at: number }): number => {
    const t = now();
    const counted = (answeredAt.get(group) ?? []).filter(e => t - e.at < windowMs);
    answeredAt.set(group, counted);
    if (counted.length < max) {
      counted.push(entry);
      return 0;
    }
    const answered = counted.filter(e => Number.isFinite(e.at)).map(e => e.at);
    return answered.length ? Math.max(1, Math.min(...answered) + windowMs - t) : busyRetryMs;
  };

  const waitForSlot = async (group: string, entry: { at: number }): Promise<void> => {
    for (let wait = tryTake(group, entry); wait > 0; wait = tryTake(group, entry)) {
      await new Promise(resolve => setTimeout(resolve, wait));
    }
  };

  return {
    acquire(group) {
      const entry = { at: Infinity };
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        entry.at = now();
      };

      const previous = tails.get(group);
      // Nobody queued and a slot free: take it synchronously, no extra tick.
      if (!previous && tryTake(group, entry) === 0) return { release };

      const wait = (previous ?? Promise.resolve()).then(() => waitForSlot(group, entry));
      const tail = wait.finally(() => { if (tails.get(group) === tail) tails.delete(group); });
      tails.set(group, tail);
      return { wait, release };
    },
  };
}

/**
 * The endpoint group of a proxy path: 'order/v1/positions/D1?x=1' -> 'positions'.
 * Everything under one broker resource shares a group.
 */
export function endpointGroup(path: string): string {
  const pathname = path.split(/[?#]/, 1)[0].replace(/^\/+/, '');
  const segments = pathname.split('/').filter(Boolean);
  const v1 = segments.indexOf('v1');
  return (v1 >= 0 ? segments[v1 + 1] : segments[segments.length - 1]) ?? pathname;
}

/** Never makes a request wait. For tests that are not about pacing. */
export const unlimitedRateLimiter: RateLimiter = { acquire: () => ({ release: () => {} }) };

let activeLimiter: RateLimiter = createRateLimiter(CAPITAL_RATE_LIMIT);

/** The app-wide limiter for broker order/account requests. */
export const brokerRateLimiter: RateLimiter = { acquire: group => activeLimiter.acquire(group) };

/** Replaces the app-wide limiter (tests). Returns the one it replaced. */
export function setBrokerRateLimiter(limiter: RateLimiter): RateLimiter {
  const previous = activeLimiter;
  activeLimiter = limiter;
  return previous;
}
