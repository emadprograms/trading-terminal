import { CounterOrderError, TradeApiError, isUnconfirmed } from '../../services/tradeError';
import type { Order, Position, TradeConfirmation } from '../../types/trade';
import { awaitDealConfirmation, type DealOutcome, type DealRequest } from '../dealTracker';
import type { LegResult } from '../tradeActions';
import { type TradeGet, type TradeSet, tradeGeneration } from './state';

/** Helpers shared by the actions that close, cancel or amend: locks, batches, broker verdicts. */

/**
 * True when the broker answered that the deal itself does not exist (a "ghost" in local state).
 * Text mentioning "404" / "not found" about something else (a failed counter-order, a gateway
 * error, an unanswered request) is no such proof.
 */
export const isDealNotFoundError = (error: any): boolean => {
  if (!error?.message || error instanceof CounterOrderError) return false;
  const namesTheDeal = /error\.not-found\.dealId/i.test(error.message);
  if (error instanceof TradeApiError) {
    const { status } = error;
    return status === 404 || (status !== undefined && status >= 400 && status < 500 && namesTheDeal);
  }
  return namesTheDeal || error.message.includes('404') || /not[-_ ]found/i.test(error.message);
};

/** Hold an executingOperations lock while `run` is in flight. The lock is taken synchronously. */
export async function withOperation<T>(set: TradeSet, key: string, run: () => Promise<T>): Promise<T> {
  const generation = tradeGeneration;
  set(state => ({ executingOperations: new Set(state.executingOperations).add(key) }));
  try {
    return await run();
  } finally {
    // After a reset the lock set was cleared; the same key may now belong to a new operation.
    if (generation === tradeGeneration) {
      set(state => {
        const next = new Set(state.executingOperations);
        next.delete(key);
        return { executingOperations: next };
      });
    }
  }
}

/** One leg of a batch. `done` resolves once its fate is known. */
export interface Leg<T extends LegResult = LegResult> {
  /** Another action owns it: nothing was sent. */
  skipped?: boolean;
  done: Promise<T>;
}

/**
 * All legs start at once and their confirmations are awaited together. Pacing is left to the
 * broker rate limiter (services/rateLimiter): it holds a request back only when Capital.com's
 * per-endpoint limit would be exceeded, and refuses to send a queued one once the
 * environment/account has changed (its id belongs to the previous one).
 *
 * Previously each leg waited for the broker's answer to the one before plus a fixed 100 ms, so
 * closing N positions took about N x 0.3 s before the last close was even sent. Capital.com
 * processes closes on one account one after another anyway, so the answers still arrive in order.
 */
export async function runBatch<T>(targets: T[], label: (target: T) => string, start: (target: T) => Leg | null): Promise<LegResult[]> {
  const generation = tradeGeneration;
  const results: Promise<LegResult>[] = [];
  for (const target of targets) {
    if (generation !== tradeGeneration) {
      results.push(Promise.resolve({ label: label(target), status: 'NOT_ATTEMPTED', detail: 'the session changed' }));
      continue;
    }
    const leg = start(target);
    if (!leg) continue; // nothing left to do for it
    results.push(leg.done);
  }
  return Promise.all(results);
}

export const SESSION_CHANGED = 'the session changed before the broker answered.';
export const errorText = (error: any): string => error?.message || 'Unknown error';
export const failureStatus = (error: unknown): 'FAILED' | 'UNKNOWN' => (isUnconfirmed(error) ? 'UNKNOWN' : 'FAILED');
export const positionLabel = (position: Position | undefined, dealId: string): string =>
  position ? `${position.epic} ${position.direction} ${position.size}` : dealId;
export const orderLabel = (order: Order): string =>
  `${order.type} ${order.direction} ${order.size} ${order.epic}${order.level ? ` @ ${order.level}` : ''}`;

/** The broker's verdict on the dealReference a DELETE / PUT returned. */
export function confirmDeal(
  get: TradeGet,
  set: TradeSet,
  request: Omit<DealRequest, 'dealReference' | 'early'> & { dealReference?: string; startedAt: number },
): Promise<DealOutcome> {
  const { dealReference, startedAt } = request;
  if (!dealReference) return Promise.resolve({ state: 'UNKNOWN' }); // nothing to confirm with
  // The stream may have beaten the HTTP response, which leaves its confirmation in the buffer.
  let early: TradeConfirmation | undefined = get().confirmationBuffer[dealReference];
  if (early && (early.receivedAt ?? 0) >= startedAt) {
    set(state => {
      const buffer = { ...state.confirmationBuffer };
      delete buffer[dealReference];
      return { confirmationBuffer: buffer };
    });
  } else {
    early = undefined;
  }
  return awaitDealConfirmation({ ...request, dealReference, early });
}

/** Re-read what the broker holds (positions, orders, today's fills). */
export function reread(get: TradeGet): void {
  void get().syncPositions();
  void get().syncExecutions(1);
}

export const dropPosition = (set: TradeSet, dealId: string): void =>
  set(state => ({ positions: state.positions.filter(p => p.dealId !== dealId) }));
