/**
 * Follows the dealReference of a close / cancel / amendment to the broker's verdict. HTTP 200 on
 * the DELETE / PUT only means "received"; ACCEPTED or REJECTED arrives in the confirmation, from
 * the stream (deliverDealConfirmation) or by polling /confirms.
 *
 * Read-only: nothing here ever sends an order.
 */
import { tradeApi } from '../services/trade';
import { evaluateDealAction, normalizeConfirmation, type DealActionKind } from './orderConfirmation';
import type { TradeConfirmation } from '../types/trade';

/** Waits between polls, after an immediate first one. */
export const CONFIRMATION_POLL_DELAYS = [300, 700, 1500, 3000];
/** How long an action waits before its outcome counts as unknown. */
export const CONFIRMATION_DEADLINE_MS = 8000;
/** How long a verdict arriving after that is still reported. */
export const LATE_CONFIRMATION_MS = 60_000;

export type SettledDeal =
  | { state: 'ACCEPTED' | 'PARTIAL'; confirmation: TradeConfirmation }
  | { state: 'REJECTED'; reason: string; confirmation: TradeConfirmation };

export type DealOutcome = SettledDeal | { state: 'UNKNOWN' } | { state: 'SESSION_CHANGED' };

export interface DealRequest {
  kind: DealActionKind;
  /** The position / working order acted on. */
  dealId: string;
  /** Returned by the DELETE / PUT / counter-order. */
  dealReference: string;
  /** A confirmation that already arrived (the stream beat the HTTP response). */
  early?: TradeConfirmation;
  /** Called when the verdict only arrives after the wait ended as UNKNOWN. */
  onLate?: (settled: SettledDeal) => void;
}

interface Tracker {
  waiting: boolean;
  offer: (confirmation: TradeConfirmation) => boolean;
  abort: () => void;
}

const trackers = new Map<string, Set<Tracker>>();

function verdictOf(request: DealRequest, confirmation: TradeConfirmation): SettledDeal | null {
  const result = evaluateDealAction(request.kind, request.dealId, confirmation);
  if (result.verdict === 'INCONCLUSIVE') return null;
  if (result.verdict === 'REJECTED') return { state: 'REJECTED', reason: result.reason, confirmation };
  return { state: result.verdict, confirmation };
}

export function awaitDealConfirmation(request: DealRequest): Promise<DealOutcome> {
  const { dealReference } = request;
  const early = request.early && verdictOf(request, request.early);
  if (early) return Promise.resolve(early);

  return new Promise(resolve => {
    const timers = new Set<ReturnType<typeof setTimeout>>();
    let disposed = false;
    const after = (ms: number, run: () => void) => {
      const timer = setTimeout(() => { timers.delete(timer); run(); }, ms);
      timers.add(timer);
    };
    const stopTimers = () => {
      timers.forEach(timer => clearTimeout(timer));
      timers.clear();
    };
    const dispose = () => {
      disposed = true;
      stopTimers();
      const peers = trackers.get(dealReference);
      peers?.delete(tracker);
      if (peers && peers.size === 0) trackers.delete(dealReference);
    };
    const answer = (outcome: DealOutcome) => {
      tracker.waiting = false;
      resolve(outcome);
    };

    const tracker: Tracker = {
      waiting: true,
      offer(confirmation) {
        if (disposed) return false;
        const settled = verdictOf(request, confirmation);
        if (!settled) return false;
        const late = !tracker.waiting;
        dispose();
        if (late) request.onLate?.(settled);
        else answer(settled);
        return true;
      },
      abort() {
        dispose();
        answer({ state: 'SESSION_CHANGED' });
      },
    };

    // A newer action on the same reference supersedes listeners left over from earlier ones.
    const peers = trackers.get(dealReference) ?? new Set<Tracker>();
    peers.forEach(other => { if (!other.waiting) peers.delete(other); });
    peers.add(tracker);
    trackers.set(dealReference, peers);

    after(CONFIRMATION_DEADLINE_MS, () => {
      stopTimers();
      if (request.onLate) after(LATE_CONFIRMATION_MS, dispose);
      else dispose();
      answer({ state: 'UNKNOWN' });
    });

    const poll = async (attempt: number) => {
      try {
        const raw = await tradeApi.getConfirmation(dealReference);
        // Offered even if the wait has ended meanwhile (that is a late verdict); refused once
        // the tracker is disposed.
        if (tracker.offer(normalizeConfirmation({ ...raw, dealReference }))) return;
      } catch (error) {
        // Normal right after the request: the confirmation is not there yet.
        console.warn(`[DealTracker] No confirmation for ${dealReference} yet:`, error);
      }
      const delay = CONFIRMATION_POLL_DELAYS[attempt];
      if (tracker.waiting && delay !== undefined) after(delay, () => void poll(attempt + 1));
    };
    void poll(0);
  });
}

/**
 * A confirmation from the stream. True when its reference belongs to a tracked action, even if
 * it settles nothing: it must not enter the order buffer, where it could be claimed as a new
 * order's confirmation.
 */
export function deliverDealConfirmation(confirmation: TradeConfirmation): boolean {
  const peers = trackers.get(confirmation.dealReference);
  if (!peers) return false;
  Array.from(peers).forEach(tracker => tracker.offer(confirmation));
  return true;
}

/** Environment/account change: everything waiting belongs to the previous one. */
export function resetDealTracker(): void {
  Array.from(trackers.values()).forEach(peers => Array.from(peers).forEach(tracker => tracker.abort()));
  trackers.clear();
}
