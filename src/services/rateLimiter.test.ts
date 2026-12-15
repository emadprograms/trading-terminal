import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { CAPITAL_RATE_LIMIT, createRateLimiter, endpointGroup, type RateLimiter } from './rateLimiter';

describe('createRateLimiter', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** Starts `count` requests of one group now. `sentAt[i]` is set when request i may go. */
  function burst(limiter: RateLimiter, count: number, group = 'positions') {
    const start = Date.now();
    const sentAt: number[] = [];
    const slots = Array.from({ length: count }, (_, i) => {
      const slot = limiter.acquire(group);
      if (!slot.wait) sentAt[i] = 0;
      else void slot.wait.then(() => { sentAt[i] = Date.now() - start; });
      return slot;
    });
    return { sentAt, slots };
  }

  it('lets requests under the limit go synchronously (a single order is never delayed)', () => {
    const limiter = createRateLimiter({ max: 3, windowMs: 1000 });
    for (let i = 0; i < 3; i++) expect(limiter.acquire('positions').wait).toBeUndefined();
    expect(limiter.acquire('positions').wait).toBeInstanceOf(Promise);
  });

  it('counts a request until one window after its ANSWER, not after it was sent', async () => {
    const limiter = createRateLimiter({ max: 2, windowMs: 1000 });
    const { sentAt, slots } = burst(limiter, 3);
    expect(sentAt.slice(0, 2)).toEqual([0, 0]);

    // The broker answers the first two at 400 ms and 450 ms.
    await vi.advanceTimersByTimeAsync(400);
    slots[0].release();
    await vi.advanceTimersByTimeAsync(50);
    slots[1].release();

    // One window after the send (1000 ms) is too early: the broker still counts the first one.
    await vi.advanceTimersByTimeAsync(600);
    expect(sentAt[2]).toBeUndefined();
    // One window after the first answer (1400 ms) the third may go.
    await vi.advanceTimersByTimeAsync(350);
    expect(sentAt[2]).toBe(1400);
  });

  it('a request still in flight keeps its slot however long it takes', async () => {
    const limiter = createRateLimiter({ max: 1, windowMs: 1000 });
    const { sentAt, slots } = burst(limiter, 2);
    await vi.advanceTimersByTimeAsync(5000);
    expect(sentAt[1]).toBeUndefined();

    slots[0].release();
    await vi.advanceTimersByTimeAsync(999);
    expect(sentAt[1]).toBeUndefined();
    await vi.advanceTimersByTimeAsync(30);
    expect(sentAt[1]).toBeGreaterThanOrEqual(6000);
  });

  it('Flatten All of 12 on Demo: the requests after the first 9 wait for their answers', async () => {
    // Measured: 9 closes sent at once were answered 385..761 ms after the click, and 3 sent
    // at 1002 ms got two 429s. Each of the last 3 must now wait one window after an answer.
    const limiter = createRateLimiter(CAPITAL_RATE_LIMIT);
    const { sentAt, slots } = burst(limiter, 12);
    expect(sentAt.filter(t => t === 0)).toHaveLength(9);

    const answers = [385, 441, 491, 531, 578, 624, 667, 714, 761];
    let elapsed = 0;
    for (const [i, at] of answers.entries()) {
      await vi.advanceTimersByTimeAsync(at - elapsed);
      elapsed = at;
      slots[i].release();
    }
    await vi.advanceTimersByTimeAsync(3000);

    expect(sentAt[9]).toBeGreaterThanOrEqual(385 + 1000);
    expect(sentAt[10]).toBeGreaterThanOrEqual(441 + 1000);
    expect(sentAt[11]).toBeGreaterThanOrEqual(491 + 1000);
  });

  it('stays under the 10 requests per second that Capital.com allows', () => {
    expect(CAPITAL_RATE_LIMIT.max).toBeLessThan(10);
    expect(CAPITAL_RATE_LIMIT.windowMs).toBeGreaterThanOrEqual(1000);
  });

  it('counts each endpoint group separately', () => {
    const limiter = createRateLimiter({ max: 1, windowMs: 1000 });
    expect(limiter.acquire('positions').wait).toBeUndefined();
    expect(limiter.acquire('confirms').wait).toBeUndefined();
    expect(limiter.acquire('positions').wait).toBeInstanceOf(Promise);
  });

  it('queued requests go in call order', async () => {
    const limiter = createRateLimiter({ max: 1, windowMs: 100 });
    const first = limiter.acquire('positions');
    const order: string[] = [];
    const second = limiter.acquire('positions');
    const third = limiter.acquire('positions');
    void second.wait!.then(() => { order.push('second'); second.release(); });
    void third.wait!.then(() => { order.push('third'); third.release(); });
    first.release();
    await vi.advanceTimersByTimeAsync(1000);
    expect(order).toEqual(['second', 'third']);
  });

  it('release is idempotent', async () => {
    const limiter = createRateLimiter({ max: 1, windowMs: 1000 });
    const slot = limiter.acquire('positions');
    slot.release();
    await vi.advanceTimersByTimeAsync(800);
    slot.release(); // must not restart the window
    await vi.advanceTimersByTimeAsync(200);
    expect(limiter.acquire('positions').wait).toBeUndefined();
  });
});

describe('endpointGroup', () => {
  it.each([
    ['order/v1/positions', 'positions'],
    ['order/v1/positions/DEAL-1', 'positions'],
    ['order/v1/positions?_t=123', 'positions'],
    ['order/v1/workingorders/W1', 'workingorders'],
    ['order/v1/confirms/o_abc', 'confirms'],
    ['order/v1/history/activity?detailed=true', 'history'],
  ])('%s -> %s', (path, group) => {
    expect(endpointGroup(path)).toBe(group);
  });
});
