import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { toast } from 'sonner';
import { Order, Position, OrderStatus, TradeConfirmation, Execution } from '../types/trade';
import { tradeApi, MarketOrderParams, LimitOrderParams, type ClosePositionResult, type WorkingOrderUpdateParams } from '../services/trade';
// Static on purpose: `await import()` before a limit/stop POST yielded to a React render first
// (~60 ms in the browser before the order left). usePriceStore imports nothing from here.
import { usePriceStore } from './usePriceStore';
import { blockCounterOrder } from '../services/counterOrderGuard';
import {
  awaitDealConfirmation, deliverDealConfirmation, resetDealTracker,
  type DealOutcome, type DealRequest, type SettledDeal,
} from './dealTracker';
import {
  nextSyncSeq, isStaleSync, markSyncApplied, mapRawPosition, mergePositions, reconcilePendingOrders,
  pruneTerminalOrders, isConfirmableDealReference, mapActivitiesToExecutions, mergeExecutions,
  markRecentlyClosed, unmarkRecentlyClosed, isRecentlyClosed, resetTradeSyncState, mapRawWorkingOrder,
  planHistoryRead, recordFullHistoryRead,
} from './tradeSync';
import { dailyLossProblem } from './dailyLossGuard';
import { isOutcomeUnknownError } from '../services/client';
import { CounterOrderError, TradeApiError, isUnconfirmed } from '../services/tradeError';
import {
  CANCEL_WORDING, CLOSE_WORDING, TradeActionError, batchOutcome, conclude, preHandled, sentence,
  type ActionOutcome, type LegResult, type TradeActionOptions, type TradeActionReport,
} from './tradeActions';
import {
  confirmationKeys,
  evaluateConfirmation,
  findBufferedConfirmation,
  isLiveWorkingOrder,
  isWorkingOrderType,
  normalizeConfirmation,
  validateWorkingOrder,
} from './orderConfirmation';

// Sync-integrity API (see ./tradeSync).
export {
  markRecentlyClosed, isRecentlyClosed, clearRecentlyClosed,
  RECENTLY_CLOSED_TTL_MS, MAX_TERMINAL_ORDERS, TERMINAL_ORDER_TTL_MS,
} from './tradeSync';

export { TradeActionError, type TradeActionOptions, type TradeActionReport } from './tradeActions';

/** Thrown by placeOrder when the broker may or may not have executed the order (timeout / network). */
export class OrderOutcomeUnknownError extends Error {
  readonly outcome = 'UNKNOWN' as const;
  constructor(readonly originalError?: unknown, message = 'Order status unknown, reconciling…') {
    super(message);
    this.name = 'OrderOutcomeUnknownError';
  }
}

interface TradeState {
  pendingOrders: Record<string, Order>;
  positions: Position[];
  confirmationBuffer: Record<string, TradeConfirmation>;
  /** `ref:<dealReference>` / `deal:<dealId>` -> processed-at; makes confirmations idempotent */
  processedConfirmations: Record<string, number>;
  watchdogTimers: Record<string, any>;
  executingOperations: Set<string>;
  closingDealIds: Set<string>;
  executions: Execution[];
  /** When the broker's fills of the last 24 hours were last read; null before the first read. */
  recentHistoryReadAt: number | null;
  historyLookbackDays: number;
  pendingNavigation: { openTime: string; closeTime: string; epic: string } | null;
  
  // Actions
  setHistoryLookbackDays: (days: number) => void;
  addExecution: (execution: Execution) => void;
  addPendingOrder: (dealReference: string, order: Order) => void;
  updateOrderStatus: (dealReference: string, status: OrderStatus, details?: Partial<Order>) => void;
  handleConfirmation: (payload: TradeConfirmation) => void;
  /** Shared confirmation processing for the buffered, registered and watchdog paths */
  applyConfirmation: (dealReference: string, confirmation: TradeConfirmation) => void;
  /** After an order POST with an unknown outcome: claim a buffered confirmation or reconcile with the broker */
  reconcileUnknownOrder: (order: Order, startedAt: number) => Promise<string | null>;
  addPosition: (position: Position) => void;
  removePosition: (dealId: string) => void;
  clearOrders: () => void;
  clearPositions: () => void;
  clearBuffer: () => void;
  startWatchdog: (dealReference: string) => void;

  /** `closing`: the order is part of closing a position, so the daily loss limit never stops it. */
  placeOrder: (params: (MarketOrderParams | LimitOrderParams) & { bid?: number, ofr?: number, level?: number, closing?: boolean }) => Promise<string>;
  // Close / cancel / amend actions resolve with a report or reject with a TradeActionError.
  // Ignoring the promise is safe: the store has shown the failure (unless notify: false).
  flattenPosition: (dealId: string, options?: TradeActionOptions) => Promise<TradeActionReport>;
  flattenSymbol: (epic: string, options?: TradeActionOptions) => Promise<TradeActionReport>;
  /** Keyboard only: reports by toast, never rejects. */
  flattenHalfSymbol: (epic: string) => Promise<void>;
  /** Keyboard only: reports by toast, never rejects. */
  closeClosestPosition: (epic: string) => Promise<void>;
  flattenAll: (options?: TradeActionOptions) => Promise<TradeActionReport>;
  /** Close every position and cancel every resting order, then check with the broker that nothing is left. */
  flattenEverything: (options?: TradeActionOptions) => Promise<TradeActionReport>;
  cancelWorkingOrder: (workingOrderId: string, options?: TradeActionOptions) => Promise<TradeActionReport>;
  /** Move a limit or stop order to a new price, keeping its stop and target distances. */
  moveWorkingOrder: (workingOrderId: string, level: number, options?: TradeActionOptions) => Promise<TradeActionReport>;
  /** Move one position's stop loss to its entry price (only once price is past the entry). */
  moveStopToBreakeven: (dealId: string, options?: TradeActionOptions) => Promise<TradeActionReport>;
  /** Keyboard only: breakeven for every open position on the symbol; reports by toast, never rejects. */
  moveSymbolStopsToBreakeven: (epic: string) => Promise<void>;
  updatePositionStopLoss: (dealId: string, stopLevel: number, options?: TradeActionOptions) => Promise<TradeActionReport>;
  updatePositionTakeProfit: (dealId: string, profitLevel: number, options?: TradeActionOptions) => Promise<TradeActionReport>;
  cancelAllWorkingOrders: (options?: TradeActionOptions) => Promise<TradeActionReport>;
  syncPositions: () => Promise<void>;
  syncExecutions: (days?: number) => Promise<void>;
  /** Wipe all account-scoped trade state (env/account change, logout, lost session). */
  resetTradeState: () => void;
}

/**
 * Bumped by resetTradeState(). Async syncs capture it when they start and drop
 * their result if it changed, so a response for the previous environment/account
 * can never land in the new one's view.
 */
let tradeGeneration = 0;

const BUFFER_TTL = 30000; // 30 seconds
/**
 * Waits between reads of GET /confirms for a new order's verdict, after the first read, which goes
 * out as soon as the order POST is answered. Capital.com's stream has no confirmations, so this
 * poll is the only way to learn ACCEPTED / REJECTED. On Demo the verdict was there on the first
 * read every time; the back-off covers a slow broker.
 */
export const ORDER_CONFIRM_POLL_DELAYS = [150, 350, 500, 1000, 2000, 4000];
const PROCESSED_CONFIRMATION_TTL = 60 * 60 * 1000; // remember processed confirmations for 1h
const UNKNOWN_OUTCOME_RECHECK_DELAY = 5000; // second reconcile pass after an unknown order outcome
const SIZE_EPSILON = 0.0001;

/** Second reconcile passes scheduled after unknown order outcomes (cancelled by resetTradeState). */
const unknownOutcomeTimers = new Set<ReturnType<typeof setTimeout>>();

// ---------------------------------------------------------------------------
// Close/flatten helpers shared by every close action.
//
// SAFETY: a close must never open an opposite position. Every close action claims each
// dealId in `closingDealIds` (atomically - check + set with no await in between) before
// sending a DELETE and skips deals another action already claimed, so e.g. FLATTEN ALL
// plus a double-Ctrl flattenSymbol can never DELETE the same deal twice.
// ---------------------------------------------------------------------------
type TradeGet = () => TradeState;
type TradeSet = (partial: Partial<TradeState> | ((state: TradeState) => Partial<TradeState>)) => void;

/**
 * True when the broker answered that the deal itself does not exist (a "ghost" in local state).
 * Text mentioning "404" / "not found" about something else (a failed counter-order, a gateway
 * error, an unanswered request) is no such proof.
 */
const isDealNotFoundError = (error: any): boolean => {
  if (!error?.message || error instanceof CounterOrderError) return false;
  const namesTheDeal = /error\.not-found\.dealId/i.test(error.message);
  if (error instanceof TradeApiError) {
    const { status } = error;
    return status === 404 || (status !== undefined && status >= 400 && status < 500 && namesTheDeal);
  }
  return namesTheDeal || error.message.includes('404') || /not[-_ ]found/i.test(error.message);
};

/** Claim dealIds for closing. All-or-nothing: returns false (claiming nothing) if any is already claimed. */
function claimDealsForClose(get: TradeGet, set: TradeSet, dealIds: string[]): boolean {
  const claimed = get().closingDealIds;
  if (dealIds.some(id => claimed.has(id))) return false;
  set(state => {
    const next = new Set(state.closingDealIds);
    dealIds.forEach(id => next.add(id));
    return { closingDealIds: next };
  });
  return true;
}

function releaseDealClaims(set: TradeSet, dealIds: string[]): void {
  set(state => {
    if (!dealIds.some(id => state.closingDealIds.has(id))) return {};
    const next = new Set(state.closingDealIds);
    dealIds.forEach(id => next.delete(id));
    return { closingDealIds: next };
  });
}

async function recordExitExecution(get: TradeGet, position: Position, confirmedPrice?: number): Promise<void> {
  const currentPriceObj = usePriceStore.getState().prices[position.epic];
  const exitPrice = confirmedPrice || (currentPriceObj
      ? (position.direction === 'BUY' ? currentPriceObj.bid : currentPriceObj.ask)
      : position.currentPrice || position.entryPrice);

  if (exitPrice) {
    const execExists = get().executions.some(e => e.dealId === position.dealId && e.action === 'EXIT');
    if (!execExists) {
      get().addExecution({
        id: `${position.dealId}_EXIT_${Date.now()}`,
        dealId: position.dealId,
        epic: position.epic,
        size: position.size,
        price: exitPrice,
        direction: position.direction === 'BUY' ? 'SELL' : 'BUY',
        timestamp: Date.now(),
        action: 'EXIT'
      });
    }
  }
}

/** Hold an executingOperations lock while `run` is in flight. The lock is taken synchronously. */
async function withOperation<T>(set: TradeSet, key: string, run: () => Promise<T>): Promise<T> {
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
interface Leg<T extends LegResult = LegResult> {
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
async function runBatch<T>(targets: T[], label: (target: T) => string, start: (target: T) => Leg | null): Promise<LegResult[]> {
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

const SESSION_CHANGED = 'the session changed before the broker answered.';
const errorText = (error: any): string => error?.message || 'Unknown error';
const failureStatus = (error: unknown): 'FAILED' | 'UNKNOWN' => (isUnconfirmed(error) ? 'UNKNOWN' : 'FAILED');
const positionLabel = (position: Position | undefined, dealId: string): string =>
  position ? `${position.epic} ${position.direction} ${position.size}` : dealId;
const orderLabel = (order: Order): string =>
  `${order.type} ${order.direction} ${order.size} ${order.epic}${order.level ? ` @ ${order.level}` : ''}`;

/** The broker's verdict on the dealReference a DELETE / PUT returned. */
function confirmDeal(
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
function reread(get: TradeGet): void {
  void get().syncPositions();
  void get().syncExecutions(1);
}

const dropPosition = (set: TradeSet, dealId: string): void =>
  set(state => ({ positions: state.positions.filter(p => p.dealId !== dealId) }));

/** The broker confirmed the close: remember it and record the EXIT. */
async function recordClose(get: TradeGet, dealId: string, position: Position | undefined, exitPrice?: number): Promise<void> {
  markRecentlyClosed(dealId);
  if (!position) return;
  try {
    await recordExitExecution(get, position, exitPrice);
  } catch (markerError) {
    console.error(`[TradeStore] Failed to record EXIT marker for ${dealId}:`, markerError);
  }
}

/** A close verdict that arrived after the action had already reported "unknown". */
function applyLateClose(get: TradeGet, set: TradeSet, dealId: string, position: Position | undefined, label: string, late: SettledDeal): void {
  if (late.state === 'ACCEPTED') {
    void recordClose(get, dealId, position, late.confirmation.entryPrice);
    dropPosition(set, dealId);
    toast.success(`Close of ${label} confirmed.`);
  } else {
    // It did not (fully) happen: undo whatever assumed it had; the broker snapshot decides.
    unmarkRecentlyClosed(dealId);
    if (late.state === 'REJECTED') toast.error(`Close of ${label} was rejected by the broker: ${sentence(late.reason)}`);
    else toast.warning(`Close of ${label} was only partly executed.`);
  }
  reread(get);
}

/** Whether the broker still lists the position; null when that cannot be read. */
async function isPositionListed(dealId: string): Promise<boolean | null> {
  try {
    return (await tradeApi.fetchPositions()).some(raw => mapRawPosition(raw)?.dealId === dealId);
  } catch (error) {
    console.error(`[TradeStore] Could not check whether ${dealId} is still open:`, error);
    return null;
  }
}

interface CloseResult extends LegResult {
  /** The close errored because the broker does not know the deal: cleared locally. */
  ghost?: boolean;
}

/**
 * Close a single deal with per-deal claim and local bookkeeping. `done` never rejects.
 * - SKIPPED (and nothing sent) if another close action already owns this dealId.
 * - The position is removed, remembered as recently closed (so a stale snapshot or late
 *   confirmation cannot resurrect it) and given an EXIT marker only once the broker's
 *   confirmation says ACCEPTED, or the broker reports it already closed.
 * - The claim is held, and the position kept, until then. No follow-up order is ever sent.
 * Pass `alreadyClaimed` when the caller claimed the deal itself (e.g. flattenHalfSymbol).
 * The claim is taken synchronously.
 */
function closeLeg(
  get: TradeGet,
  set: TradeSet,
  dealId: string,
  position: Position | undefined,
  alreadyClaimed = false
): Leg<CloseResult> {
  const label = positionLabel(position, dealId);
  if (!alreadyClaimed && !claimDealsForClose(get, set, [dealId])) {
    console.warn(`[TradeStore] ${dealId} is already being closed by another action; skipping duplicate close`);
    return { skipped: true, done: Promise.resolve({ label, status: 'SKIPPED' }) };
  }
  return { done: runClose(get, set, dealId, position, label) };
}

async function runClose(
  get: TradeGet,
  set: TradeSet,
  dealId: string,
  position: Position | undefined,
  label: string,
): Promise<CloseResult> {
  const generation = tradeGeneration;
  const startedAt = Date.now();
  // Environment/account changed mid-close: nothing from the old account goes into the new view.
  const stale = () => generation !== tradeGeneration;
  const sessionChanged: CloseResult = { label, status: 'UNKNOWN', detail: SESSION_CHANGED };
  let removeLocally = false;
  let rereadAfter = false;
  try {
    const result: ClosePositionResult = await tradeApi.flattenPosition(dealId, position);
    if (stale()) {
      blockCounterOrder(dealId); // received by the broker, verdict never read
      return sessionChanged;
    }
    // Already closed at the broker: nothing to confirm, and history supplies the real EXIT.
    if (result?.alreadyClosed) {
      markRecentlyClosed(dealId);
      removeLocally = true;
      return { label, status: 'DONE' };
    }

    const outcome = await confirmDeal(get, set, {
      kind: 'close', dealId, dealReference: result?.dealReference, startedAt,
      onLate: late => applyLateClose(get, set, dealId, position, label, late),
    });
    // The broker took a close and gave no verdict: it may still execute, so a retry may repeat
    // the DELETE but must never add an opposite order.
    if (outcome.state === 'UNKNOWN' || outcome.state === 'SESSION_CHANGED') blockCounterOrder(dealId);
    if (stale() || outcome.state === 'SESSION_CHANGED') return sessionChanged;

    if (outcome.state === 'ACCEPTED') {
      removeLocally = true;
      await recordClose(get, dealId, position, outcome.confirmation.entryPrice);
      return { label, status: 'DONE' };
    }
    rereadAfter = true;
    if (outcome.state === 'REJECTED') return { label, status: 'REJECTED', detail: `rejected by the broker: ${outcome.reason}` };
    if (outcome.state === 'PARTIAL') return { label, status: 'PARTIAL', detail: 'the broker closed only part of it' };

    // Unknown: ask the broker what it holds.
    const listed = await isPositionListed(dealId);
    if (stale()) return sessionChanged;
    if (listed === false) {
      markRecentlyClosed(dealId);
      removeLocally = true;
      return { label, status: 'DONE' };
    }
    return {
      label,
      status: 'UNKNOWN',
      detail: listed
        ? 'no confirmation from the broker and the position is still listed.'
        : 'no confirmation from the broker and the positions could not be read.',
    };
  } catch (error) {
    console.error(`Failed to close position ${dealId}:`, error);
    if (isUnconfirmed(error)) blockCounterOrder(dealId); // the request may still execute
    if (stale()) return sessionChanged;
    // A ghost position (already closed at the broker) is cleared locally. Not marked recently
    // closed: tradeApi resolves confirmed "already closed" outcomes, so an error is no proof,
    // and the next snapshot must be able to bring the position back.
    removeLocally = isDealNotFoundError(error);
    if (removeLocally) return { label, status: 'DONE', ghost: true };
    const status = failureStatus(error);
    rereadAfter = status === 'UNKNOWN';
    return { label, status, detail: errorText(error) };
  } finally {
    set(state => {
      const next = new Set(state.closingDealIds);
      next.delete(dealId);
      return removeLocally && !stale()
        ? { closingDealIds: next, positions: state.positions.filter(p => p.dealId !== dealId) }
        : { closingDealIds: next };
    });
    if (rereadAfter && !stale()) reread(get);
  }
}

function closeOutcome(leg: CloseResult): ActionOutcome {
  const detail = sentence(leg.detail ?? '');
  switch (leg.status) {
    case 'DONE':
      return { status: 'DONE', message: leg.ghost ? 'Ghost position cleared' : 'Position closed' };
    case 'SKIPPED':
      return { status: 'NOTHING', message: 'A close is already in progress for this position.' };
    case 'UNKNOWN':
      return { status: 'UNKNOWN', message: `Close status unknown: ${detail} Check your positions before retrying.` };
    case 'PARTIAL':
      return { status: 'PARTIAL', message: `Position only partly closed: ${detail} Check the remaining size.` };
    case 'REJECTED':
      return { status: 'REJECTED', message: `Failed to close: ${detail} The position is still open.` };
    default:
      return { status: 'FAILED', message: `Failed to close: ${leg.detail}` };
  }
}

async function closeSingle(get: TradeGet, set: TradeSet, dealId: string, options?: TradeActionOptions) {
  const position = get().positions.find(p => p.dealId === dealId);
  const lockKey = `flattenPos_${dealId}`;
  if (get().executingOperations.has(lockKey) || get().closingDealIds.has(dealId)) {
    console.warn(`[TradeStore] flattenPosition: ${dealId} is already being closed; ignoring duplicate request`);
    return conclude(closeOutcome({ label: dealId, status: 'SKIPPED' }), options);
  }
  const leg = await withOperation(set, lockKey, () => closeLeg(get, set, dealId, position).done);
  return conclude(closeOutcome(leg), options);
}

async function closeMany(get: TradeGet, set: TradeSet, lockKey: string, targets: Position[], options?: TradeActionOptions) {
  if (targets.length === 0) return conclude(batchOutcome([], CLOSE_WORDING), options);
  if (get().executingOperations.has(lockKey)) {
    return conclude({ status: 'NOTHING', message: 'This flatten is already running.' }, options);
  }
  const legs = await withOperation(set, lockKey, () => runBatch(
    targets,
    p => positionLabel(p, p.dealId),
    // A leg already closed/removed by another action since our snapshot needs nothing.
    p => (get().positions.some(held => held.dealId === p.dealId) ? closeLeg(get, set, p.dealId, p) : null),
  ));
  return conclude(batchOutcome(legs, CLOSE_WORDING), options);
}

/**
 * Drop every local entry for working order `apiOrderId` (including a sync-created copy).
 * `confirmed`: the broker confirmed the cancellation, so a stale snapshot must not bring it back.
 * Otherwise it merely vanished (it may have filled): later snapshots stay authoritative.
 */
function forgetCancelledOrder(set: TradeSet, apiOrderId: string, dealReference: string, confirmed: boolean): void {
  if (confirmed) markRecentlyClosed(apiOrderId);
  set(state => {
    const next = { ...state.pendingOrders };
    delete next[dealReference];
    Object.entries(next).forEach(([key, o]) => {
      if (key === apiOrderId || o.dealId === apiOrderId || o.workingOrderId === apiOrderId) delete next[key];
    });
    return { pendingOrders: next };
  });
}

interface CancelTarget {
  apiOrderId: string;
  /** Key of the local entry. */
  dealReference: string;
  label: string;
}

interface CancelResult extends LegResult {
  /** The broker no longer lists the order, without having confirmed our cancellation. */
  gone?: boolean;
}

/**
 * The cancel got no verdict (or "not found"): the broker's working-order list decides. An order
 * that is gone may have filled rather than been cancelled, so the account is re-read.
 */
async function reconcileCancel(
  get: TradeGet,
  set: TradeSet,
  target: CancelTarget,
  why: string,
  ifStillListed: 'FAILED' | 'UNKNOWN',
): Promise<CancelResult> {
  const generation = tradeGeneration;
  const { apiOrderId, dealReference, label } = target;
  let listed: boolean;
  try {
    listed = (await tradeApi.fetchWorkingOrders()).some(raw => mapRawWorkingOrder(raw)?.order.dealId === apiOrderId);
  } catch (error) {
    console.error(`[TradeStore] Could not check whether working order ${apiOrderId} is still listed:`, error);
    return { label, status: ifStillListed, detail: why };
  }
  if (generation !== tradeGeneration) return { label, status: 'UNKNOWN', detail: SESSION_CHANGED };
  if (listed) {
    reread(get);
    return { label, status: ifStillListed, detail: why };
  }
  forgetCancelledOrder(set, apiOrderId, dealReference, false);
  reread(get);
  return { label, status: 'DONE', gone: true, detail: 'no longer listed, it may have filled' };
}

/** A cancel verdict that arrived after the action had already reported "unknown". */
function applyLateCancel(get: TradeGet, set: TradeSet, target: CancelTarget, late: SettledDeal): void {
  if (late.state === 'REJECTED') {
    unmarkRecentlyClosed(target.apiOrderId);
    toast.error(`Cancel of ${target.label} was rejected by the broker: ${sentence(late.reason)}`);
  } else {
    forgetCancelledOrder(set, target.apiOrderId, target.dealReference, true);
    toast.success(`Cancel of ${target.label} confirmed.`);
  }
  reread(get);
}

/**
 * Cancel one working order and say what happened; it is removed once the broker confirms it.
 * `done` never rejects.
 */
function cancelLeg(get: TradeGet, set: TradeSet, target: CancelTarget): Leg<CancelResult> {
  return { done: runCancel(get, set, target) };
}

async function runCancel(get: TradeGet, set: TradeSet, target: CancelTarget): Promise<CancelResult> {
  const { apiOrderId, dealReference, label } = target;
  const generation = tradeGeneration;
  const startedAt = Date.now();
  const stale = () => generation !== tradeGeneration;
  const sessionChanged: CancelResult = { label, status: 'UNKNOWN', detail: SESSION_CHANGED };
  try {
    let reference: string | undefined;
    try {
      reference = await tradeApi.cancelWorkingOrder(apiOrderId);
    } catch (error) {
      if (stale()) return sessionChanged;
      const notFound = isDealNotFoundError(error);
      if (!notFound && !isUnconfirmed(error)) throw error;
      return await reconcileCancel(get, set, target, errorText(error), notFound ? 'FAILED' : 'UNKNOWN');
    }
    if (stale()) return sessionChanged;

    const outcome = await confirmDeal(get, set, {
      kind: 'cancel', dealId: apiOrderId, dealReference: reference, startedAt,
      onLate: late => applyLateCancel(get, set, target, late),
    });
    if (stale() || outcome.state === 'SESSION_CHANGED') return sessionChanged;
    if (outcome.state === 'ACCEPTED') {
      forgetCancelledOrder(set, apiOrderId, dealReference, true);
      return { label, status: 'DONE' };
    }
    if (outcome.state === 'REJECTED') {
      reread(get);
      return { label, status: 'REJECTED', detail: `rejected by the broker: ${outcome.reason}` };
    }
    return await reconcileCancel(get, set, target, 'no confirmation from the broker', 'UNKNOWN');
  } catch (error) {
    console.error(`Failed to cancel working order ${dealReference} (${apiOrderId}):`, error);
    if (stale()) return sessionChanged;
    return { label, status: failureStatus(error), detail: errorText(error) };
  }
}

function cancelOutcome(leg: CancelResult): ActionOutcome {
  const detail = sentence(leg.detail ?? '');
  switch (leg.status) {
    case 'DONE':
      return leg.gone
        ? { status: 'DONE', message: 'Order no longer listed by the broker (it may have filled); removed.', info: true }
        : { status: 'DONE', message: 'Order cancelled' };
    case 'UNKNOWN':
      return { status: 'UNKNOWN', message: `Cancel status unknown: ${detail} Check your working orders.` };
    case 'REJECTED':
      return { status: 'REJECTED', message: `Failed to cancel order: ${detail} It is still working.` };
    default:
      return { status: 'FAILED', message: `Failed to cancel order: ${leg.detail}` };
  }
}

async function cancelSingle(get: TradeGet, set: TradeSet, workingOrderId: string, options?: TradeActionOptions): Promise<TradeActionReport> {
  // Handle attached SL/TP pseudo-orders
  if (workingOrderId.endsWith('_SL')) {
    return get().updatePositionStopLoss(workingOrderId.replace('_SL', ''), 0, options);
  }
  if (workingOrderId.endsWith('_TP')) {
    return get().updatePositionTakeProfit(workingOrderId.replace('_TP', ''), 0, options);
  }

  const { pendingOrders } = get();
  // Find the actual order object
  const order = pendingOrders[workingOrderId] || Object.values(pendingOrders).find(o =>
    o.dealReference === workingOrderId ||
    o.workingOrderId === workingOrderId ||
    o.dealId === workingOrderId
  );

  // If it's a stuck market order, we can't cancel it via API. Just remove it locally.
  if (order && order.type === 'MARKET') {
    set(state => {
      const next = { ...state.pendingOrders };
      delete next[order.dealReference];
      return { pendingOrders: next };
    });
    return conclude({ status: 'DONE', message: 'Market order removed from the list.' }, options);
  }

  const lockKey = `cancel_${workingOrderId}`;
  if (get().executingOperations.has(lockKey)) {
    return conclude({ status: 'NOTHING', message: 'This order is already being cancelled.' }, options);
  }
  const target: CancelTarget = {
    apiOrderId: order?.workingOrderId || order?.dealId || workingOrderId,
    dealReference: order?.dealReference ?? workingOrderId,
    label: order ? orderLabel(order) : workingOrderId,
  };
  const leg = await withOperation(set, lockKey, () => cancelLeg(get, set, target).done);
  return conclude(cancelOutcome(leg), options);
}

async function cancelMany(get: TradeGet, set: TradeSet, options?: TradeActionOptions) {
  const targets = new Map<string, Order>(); // one per broker order, even with two local entries
  Object.values(get().pendingOrders).filter(isLiveWorkingOrder).forEach(order => {
    const id = order.workingOrderId || order.dealId || order.dealReference;
    if (!targets.has(id)) targets.set(id, order);
  });
  if (targets.size === 0) return conclude(batchOutcome([], CANCEL_WORDING), options);

  const lockKey = `cancelAll`;
  if (get().executingOperations.has(lockKey)) {
    return conclude({ status: 'NOTHING', message: 'Cancel all is already running.' }, options);
  }
  const legs = await withOperation(set, lockKey, () => runBatch(
    Array.from(targets),
    ([, order]) => orderLabel(order),
    ([apiOrderId, order]) => cancelLeg(get, set, { apiOrderId, dealReference: order.dealReference, label: orderLabel(order) }),
  ));
  return conclude(batchOutcome(legs, CANCEL_WORDING), options);
}

// ---------------------------------------------------------------------------
// Flatten everything: close every position AND cancel every resting order
// ---------------------------------------------------------------------------

/**
 * Waits before each read of what the broker still holds. More than one, because a resting order
 * can fill while it is being cancelled, which opens a position after the closes were sent.
 */
export const FLATTEN_CHECK_DELAYS = [0, 500, 1000, 2000];

const brokerOrderId = (order: Order): string => order.workingOrderId || order.dealId || order.dealReference;

/**
 * Closes and cancels go out together, so no exit waits for a cancel. Then the broker's own lists
 * decide: anything there that was not dealt with yet (an order that filled meanwhile, one placed
 * from another device) is closed or cancelled too. Only an empty broker account is reported flat.
 */
async function runFlattenEverything(get: TradeGet, set: TradeSet): Promise<ActionOutcome> {
  const generation = tradeGeneration;
  const closes = new Map<string, LegResult>();
  const cancels = new Map<string, CancelResult>();

  const deal = async (positions: Position[], orders: Order[]): Promise<void> => {
    const newPositions = positions.filter(p => !closes.has(p.dealId));
    const newOrders = new Map(orders.map(o => [brokerOrderId(o), o] as const).filter(([id]) => !cancels.has(id)));
    await Promise.all([
      ...newPositions.map(async p => {
        const leg = closeLeg(get, set, p.dealId, p);
        closes.set(p.dealId, await leg.done);
      }),
      ...Array.from(newOrders, async ([apiOrderId, order]) => {
        cancels.set(apiOrderId, await cancelLeg(get, set, { apiOrderId, dealReference: order.dealReference, label: orderLabel(order) }).done);
      }),
    ]);
  };
  const done = (legs: Map<string, LegResult>) => Array.from(legs.values()).filter(l => l.status === 'DONE').length;
  const summary = () => `Closed ${done(closes)} position(s) and cancelled ${done(cancels)} order(s).`;
  const sessionChanged: ActionOutcome = { status: 'UNKNOWN', message: `Flatten everything stopped: ${SESSION_CHANGED} Check your positions and orders.` };

  await deal(get().positions, Object.values(get().pendingOrders).filter(isLiveWorkingOrder));

  let left: { positions: Position[]; orders: Order[] } | null = null;
  for (const delay of FLATTEN_CHECK_DELAYS) {
    if (delay) await wait(delay);
    if (generation !== tradeGeneration) return sessionChanged;
    try {
      const [rawPositions, rawOrders] = await Promise.all([tradeApi.fetchPositions(), tradeApi.fetchWorkingOrders()]);
      left = {
        positions: rawPositions.map(mapRawPosition).filter((p): p is Position => p !== null),
        orders: rawOrders.map(mapRawWorkingOrder).flatMap(o => (o ? [o.order] : [])),
      };
    } catch (error) {
      console.error('[TradeStore] flattenEverything: could not read what the broker still holds:', error);
      left = null;
      continue;
    }
    if (generation !== tradeGeneration) return sessionChanged;

    const found = left.positions.some(p => !closes.has(p.dealId)) || left.orders.some(o => !cancels.has(brokerOrderId(o)));
    if (found) {
      await deal(left.positions, left.orders);
      continue; // read again: this must end on what the broker says
    }
    // Something may still turn into a position: an order that vanished instead of being
    // cancelled, or a market order whose outcome is not known yet.
    const unsettled = Array.from(cancels.values()).some(l => l.gone || l.status === 'UNKNOWN')
      || Object.values(get().pendingOrders).some(o => o.type === 'MARKET' && o.status === 'PENDING')
      || Array.from(get().executingOperations).some(op => op.startsWith('placeOrder_'));
    const stuck = [
      ...left.positions.map(p => closes.get(p.dealId)!),
      ...left.orders.map(o => cancels.get(brokerOrderId(o))!),
    ];
    if (stuck.length === 0 && !unsettled) break;
    // Refused by the broker: reading again changes nothing.
    if (stuck.length > 0 && !unsettled && stuck.every(l => l.status === 'FAILED' || l.status === 'REJECTED')) break;
  }
  if (generation !== tradeGeneration) return sessionChanged;
  reread(get);

  if (!left) {
    return { status: 'UNKNOWN', message: `${summary()} The broker's list could not be read, so check your positions and orders.` };
  }
  const why = (leg: LegResult | undefined) => (leg?.detail && leg.status !== 'DONE' ? ` (${leg.detail})` : '');
  const open = left.positions.map(p => `${positionLabel(p, p.dealId)}${why(closes.get(p.dealId))}`);
  const working = left.orders.map(o => `${orderLabel(o)}${why(cancels.get(brokerOrderId(o)))}`);
  if (open.length === 0 && working.length === 0) {
    if (closes.size === 0 && cancels.size === 0) {
      return { status: 'NOTHING', message: 'No open positions or resting orders.' };
    }
    return { status: 'DONE', message: `${summary()} Nothing is left open.` };
  }
  const parts = [`NOT flat. ${summary()}`];
  if (open.length) parts.push(`Still open: ${open.join('; ')}.`);
  if (working.length) parts.push(`Still working: ${working.join('; ')}.`);
  return { status: done(closes) + done(cancels) > 0 ? 'PARTIAL' : 'FAILED', message: parts.join(' ') };
}

async function flattenEverything(get: TradeGet, set: TradeSet, options?: TradeActionOptions): Promise<TradeActionReport> {
  const lockKey = 'flattenEverything';
  if (get().executingOperations.has(lockKey)) {
    return conclude({ status: 'NOTHING', message: 'Flatten everything is already running.' }, options);
  }
  return conclude(await withOperation(set, lockKey, () => runFlattenEverything(get, set)), options);
}

const LEVELS = {
  stopLevel: { name: 'Stop Loss', lock: 'updateSL', other: 'profitLevel' },
  profitLevel: { name: 'Take Profit', lock: 'updateTP', other: 'stopLevel' },
} as const;
type LevelField = keyof typeof LEVELS;

/** The amendment got no verdict: show what the broker holds and compare it with what was asked. */
async function reconcileAmendment(
  get: TradeGet,
  set: TradeSet,
  field: LevelField,
  dealId: string,
  requested: number | null,
  why: string,
): Promise<ActionOutcome> {
  const { name } = LEVELS[field];
  const generation = tradeGeneration;
  const unknown = (detail: string): ActionOutcome => ({ status: 'UNKNOWN', message: `${name} status unknown (${why}): ${detail}` });
  let broker: Position | null | undefined;
  try {
    broker = (await tradeApi.fetchPositions()).map(mapRawPosition).find(p => p?.dealId === dealId);
  } catch (error) {
    console.error(`[TradeStore] Could not read position ${dealId} after an unconfirmed change:`, error);
    return unknown('the position could not be read.');
  }
  if (generation !== tradeGeneration) return unknown(SESSION_CHANGED);
  if (!broker) {
    reread(get);
    return unknown('the broker no longer lists the position.');
  }
  const { stopLevel, profitLevel } = broker;
  set(state => ({ positions: state.positions.map(p => (p.dealId === dealId ? { ...p, stopLevel, profitLevel } : p)) }));
  const shown = broker[field] ?? null;
  const matches = requested === null ? shown === null : shown !== null && Math.abs(shown - requested) < 1e-6;
  return matches
    ? { status: 'DONE', message: `${name} updated (confirmed by the positions list)` }
    : unknown(`the broker currently shows ${shown ?? 'none'}.`);
}

/** PUT one level of an open position; local state changes only when the broker accepted it. */
async function sendAmendment(get: TradeGet, set: TradeSet, field: LevelField, position: Position, level: number): Promise<ActionOutcome> {
  const { name, other } = LEVELS[field];
  const { dealId, epic } = position;
  const generation = tradeGeneration;
  const startedAt = Date.now();
  const stale = () => generation !== tradeGeneration;
  const sessionChanged: ActionOutcome = { status: 'UNKNOWN', message: `${name} status unknown: ${SESSION_CHANGED}` };
  let value: number | null = null;
  let why = 'no confirmation from the broker';
  try {
    // Format the level to prevent API errors. Use null to clear it.
    value = level === 0 ? null : parseFloat(level.toFixed(5));
    // Do NOT send guaranteedStop: false — Capital.com rejects it with 403
    // on instruments that don't support guaranteed stops
    const params: Record<string, any> = { [field]: value };
    // Also send the current other level to avoid it being cleared
    if (position[other]) params[other] = position[other];

    const dealReference = await tradeApi.updatePosition(dealId, params);
    if (stale()) return sessionChanged;

    const outcome = await confirmDeal(get, set, {
      kind: 'amend', dealId, dealReference, startedAt,
      onLate: late => {
        if (late.state === 'REJECTED') toast.error(`${name} change on ${epic} was rejected by the broker: ${sentence(late.reason)}`);
        else toast.success(`${name} change on ${epic} confirmed.`);
        reread(get);
      },
    });
    if (stale() || outcome.state === 'SESSION_CHANGED') return sessionChanged;
    if (outcome.state === 'ACCEPTED') {
      set(state => ({ positions: state.positions.map(p => (p.dealId === dealId ? { ...p, [field]: value ?? undefined } : p)) }));
      return { status: 'DONE', message: `${name} updated` };
    }
    if (outcome.state === 'REJECTED') {
      reread(get);
      return { status: 'REJECTED', message: `Failed: ${name} change rejected by the broker: ${sentence(outcome.reason)}` };
    }
  } catch (error: any) {
    console.error(`Failed to update ${name} of ${dealId}:`, error);
    if (stale()) return sessionChanged;
    if (!isUnconfirmed(error)) {
      if (isDealNotFoundError(error)) reread(get); // let the broker's snapshot decide
      return { status: 'FAILED', message: `Failed: ${errorText(error)}` };
    }
    why = errorText(error);
  }
  return reconcileAmendment(get, set, field, dealId, value, why);
}

/**
 * Per position: the amendment in progress. Each PUT resends the other level, so a second change
 * must wait for the first one's verdict. Resolves true when it ended unconfirmed.
 */
const amendmentTails = new Map<string, Promise<boolean>>();

interface TurnResult {
  outcome: ActionOutcome;
  /** The local levels cannot be trusted: nothing queued behind may be sent. */
  unconfirmed: boolean;
}

function inTurn(dealId: string, run: (previousUnconfirmed: boolean) => Promise<TurnResult>): Promise<ActionOutcome> {
  const previous = amendmentTails.get(dealId);
  const turn = previous ? previous.then(run) : run(false);
  const tail = turn.then(result => result.unconfirmed, () => true);
  amendmentTails.set(dealId, tail);
  void tail.then(() => { if (amendmentTails.get(dealId) === tail) amendmentTails.delete(dealId); });
  return turn.then(result => result.outcome);
}

async function amendLevel(get: TradeGet, set: TradeSet, field: LevelField, dealId: string, level: number, options?: TradeActionOptions) {
  const { name, lock } = LEVELS[field];
  const noPosition: ActionOutcome = { status: 'NOTHING', message: 'That position is no longer open; nothing was changed.', info: true };
  if (!get().positions.some(p => p.dealId === dealId)) return conclude(noPosition, options);
  const lockKey = `${lock}_${dealId}`;
  if (get().executingOperations.has(lockKey)) {
    return conclude({ status: 'NOTHING', message: `A ${name} update is already in progress; this change was not sent.`, info: true }, options);
  }
  const generation = tradeGeneration;
  const notSent = (why: string): ActionOutcome => ({ status: 'FAILED', message: `Failed: ${name} change not sent: ${why}` });

  const outcome = await withOperation(set, lockKey, () => inTurn(dealId, async previousUnconfirmed => {
    if (generation !== tradeGeneration) return { outcome: notSent('the session changed.'), unconfirmed: true };
    if (previousUnconfirmed) {
      return { outcome: notSent('the previous change to this position is unconfirmed. Check it and try again.'), unconfirmed: true };
    }
    // Read the position now: an earlier change in the queue may have altered the other level.
    const position = get().positions.find(p => p.dealId === dealId);
    if (!position) return { outcome: noPosition, unconfirmed: false };
    const result = await sendAmendment(get, set, field, position, level);
    return { outcome: result, unconfirmed: result.status === 'UNKNOWN' };
  }));
  return conclude(outcome, options);
}

// ---------------------------------------------------------------------------
// Stop to breakeven
// ---------------------------------------------------------------------------

const BREAKEVEN_EPSILON = 1e-6;

/** The stop already sits at the entry or on the profit side of it. */
export function stopAtBreakeven(position: Position): boolean {
  const stop = position.stopLevel;
  if (!stop) return false;
  return position.direction === 'BUY'
    ? stop >= position.entryPrice - BREAKEVEN_EPSILON
    : stop <= position.entryPrice + BREAKEVEN_EPSILON;
}

/**
 * Why the stop cannot go to the entry now, or null when it can. The price the stop is hit on
 * (bid for a buy, ask for a sell) must already be past the entry, or the stop would fire at once.
 */
export function breakevenProblem(position: Position, bid?: number, ask?: number): string | null {
  const price = position.direction === 'BUY' ? bid : ask;
  if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) return 'no live price';
  if (position.direction === 'BUY' && !(price > position.entryPrice)) return 'the bid is not above the entry yet';
  if (position.direction === 'SELL' && !(price < position.entryPrice)) return 'the ask is not below the entry yet';
  return null;
}

async function stopToBreakeven(get: TradeGet, set: TradeSet, dealId: string, options?: TradeActionOptions): Promise<TradeActionReport> {
  const position = get().positions.find(p => p.dealId === dealId);
  if (!position) {
    return conclude({ status: 'NOTHING', message: 'That position is no longer open; nothing was changed.', info: true }, options);
  }
  const label = positionLabel(position, dealId);
  if (stopAtBreakeven(position)) {
    return conclude({ status: 'NOTHING', message: `${label}: the stop is already at breakeven or better.`, info: true }, options);
  }
  const quote = usePriceStore.getState().prices[position.epic];
  const problem = breakevenProblem(position, quote?.bid, quote?.ask);
  if (problem) return conclude({ status: 'FAILED', message: `Stop not moved on ${label}: ${problem}.` }, options);
  try {
    const report = await amendLevel(get, set, 'stopLevel', dealId, position.entryPrice, { notify: false });
    if (report.status === 'NOTHING') return conclude({ ...report, info: true }, options);
  } catch (error) {
    if (error instanceof TradeActionError) return conclude({ status: error.status, message: error.message }, options);
    throw error;
  }
  return conclude({ status: 'DONE', message: `${label}: stop moved to breakeven (${position.entryPrice}).` }, options);
}

/** Keyboard: every open position on the symbol whose stop is not at breakeven yet. One toast. */
async function stopToBreakevenSymbol(get: TradeGet, set: TradeSet, epic: string): Promise<void> {
  const open = get().positions.filter(p => p.epic === epic);
  if (open.length === 0) {
    toast.info(`No open position on ${epic}.`);
    return;
  }
  const targets = open.filter(p => !stopAtBreakeven(p));
  if (targets.length === 0) {
    toast.info(`${epic}: the stop is already at breakeven or better.`);
    return;
  }
  if (targets.length === 1) {
    await stopToBreakeven(get, set, targets[0].dealId).catch(() => undefined);
    return;
  }
  const results = await Promise.all(targets.map(p =>
    stopToBreakeven(get, set, p.dealId, { notify: false }).then(
      report => ({ ok: report.status === 'DONE', message: report.message }),
      (error: any) => ({ ok: false, message: error?.message || 'Unknown error' }),
    )));
  const moved = results.filter(r => r.ok).length;
  const notMoved = results.filter(r => !r.ok).map(r => r.message);
  if (notMoved.length === 0) toast.success(`${epic}: stop moved to breakeven on ${moved} positions.`);
  else if (moved === 0) toast.error(notMoved.join(' '));
  else toast.warning(`${epic}: stop moved to breakeven on ${moved} of ${results.length} positions. ${notMoved.join(' ')}`);
}

// ---------------------------------------------------------------------------
// Moving a working (limit / stop) order
// ---------------------------------------------------------------------------

/** Waits between reads of the working orders list after a move, to see the new price there. */
export const MOVE_ORDER_CHECK_DELAYS = [0, 400, 1000, 2000];
const LEVEL_EPSILON = 1e-6;

const positiveNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;

/** The broker's own record of a working order, or undefined when it no longer lists it. */
async function brokerWorkingOrder(apiOrderId: string): Promise<any | undefined> {
  const list = await tradeApi.fetchWorkingOrders();
  return list.map(raw => raw?.workingOrderData || raw).find(data => data?.dealId === apiOrderId);
}

/**
 * The PUT for a move: the new price, plus the stop and target the order already has, so a move
 * never drops them. Distances stay the same (the stop and target move with the order); a stop
 * or target held as a price moves by the same amount as the order.
 */
export function workingOrderMoveParams(data: any, level: number): WorkingOrderUpdateParams {
  const oldLevel = positiveNumber(data?.orderLevel ?? data?.level);
  const shift = oldLevel !== undefined ? level - oldLevel : 0;
  const params: WorkingOrderUpdateParams = { level };
  const stopDistance = positiveNumber(data?.stopDistance);
  const stopLevel = positiveNumber(data?.stopLevel);
  if (stopDistance !== undefined) params.stopDistance = stopDistance;
  else if (stopLevel !== undefined) params.stopLevel = parseFloat((stopLevel + shift).toFixed(5));
  const profitDistance = positiveNumber(data?.profitDistance);
  const profitLevel = positiveNumber(data?.profitLevel);
  if (profitDistance !== undefined) params.profitDistance = profitDistance;
  else if (profitLevel !== undefined) params.profitLevel = parseFloat((profitLevel + shift).toFixed(5));
  // Do NOT send false: Capital.com rejects guaranteedStop:false on instruments without it.
  if (data?.guaranteedStop === true && (params.stopDistance || params.stopLevel)) params.guaranteedStop = true;
  if (data?.trailingStop === true && params.stopDistance) params.trailingStop = true;
  return params;
}

/** Point every local copy of the order at its new price. */
function setLocalOrderLevel(set: TradeSet, apiOrderId: string, level: number): void {
  set(state => {
    let changed = false;
    const next: Record<string, Order> = {};
    for (const [key, order] of Object.entries(state.pendingOrders)) {
      if (order.workingOrderId === apiOrderId || order.dealId === apiOrderId || key === apiOrderId) {
        next[key] = { ...order, level };
        changed = true;
      } else {
        next[key] = order;
      }
    }
    return changed ? { pendingOrders: next } : {};
  });
}

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** Whether the broker's working orders list shows the order at `level`. */
async function checkMovedLevel(apiOrderId: string, level: number): Promise<'MOVED' | 'GONE' | number | null> {
  let shown: number | null = null;
  for (const delay of MOVE_ORDER_CHECK_DELAYS) {
    if (delay) await wait(delay);
    let data: any;
    try {
      data = await brokerWorkingOrder(apiOrderId);
    } catch (error) {
      console.error(`[TradeStore] Could not read working order ${apiOrderId} after a move:`, error);
      continue;
    }
    if (!data) return 'GONE';
    shown = positiveNumber(data.orderLevel ?? data.level) ?? null;
    if (shown !== null && Math.abs(shown - level) < LEVEL_EPSILON) return 'MOVED';
  }
  return shown;
}

async function runMoveWorkingOrder(get: TradeGet, set: TradeSet, order: Order, apiOrderId: string, level: number): Promise<ActionOutcome> {
  const label = orderLabel(order);
  const generation = tradeGeneration;
  const stale = () => generation !== tradeGeneration;
  const sessionChanged: ActionOutcome = { status: 'UNKNOWN', message: `Move of ${label}: ${SESSION_CHANGED}` };
  const startedAt = Date.now();

  let data: any;
  try {
    data = await brokerWorkingOrder(apiOrderId);
  } catch (error) {
    return { status: 'FAILED', message: `Failed: order not moved: it could not be read from the broker (${errorText(error)}).` };
  }
  if (stale()) return sessionChanged;
  if (!data) {
    reread(get);
    return { status: 'NOTHING', message: 'The broker no longer lists that order (it may have filled); nothing was moved.', info: true };
  }

  let rejected: string | null = null;
  try {
    const reference = await tradeApi.updateWorkingOrder(apiOrderId, workingOrderMoveParams(data, level));
    if (stale()) return sessionChanged;
    const outcome = await confirmDeal(get, set, {
      kind: 'amend', dealId: apiOrderId, dealReference: reference, startedAt,
      onLate: late => {
        if (late.state === 'REJECTED') toast.error(`Move of ${label} was rejected by the broker: ${sentence(late.reason)}`);
        reread(get);
      },
    });
    if (stale() || outcome.state === 'SESSION_CHANGED') return sessionChanged;
    if (outcome.state === 'REJECTED') rejected = outcome.reason;
  } catch (error) {
    console.error(`Failed to move working order ${apiOrderId}:`, error);
    if (stale()) return sessionChanged;
    if (!isUnconfirmed(error)) {
      if (isDealNotFoundError(error)) reread(get);
      return { status: 'FAILED', message: `Failed: order not moved: ${errorText(error)}` };
    }
  }
  if (rejected !== null) {
    reread(get);
    return { status: 'REJECTED', message: `Failed: move of ${label} rejected by the broker: ${sentence(rejected)}` };
  }

  // The order keeps its dealReference, whose confirmation already read ACCEPTED when it was
  // placed, so only the broker's working orders list proves the new price.
  const shown = await checkMovedLevel(apiOrderId, level);
  if (stale()) return sessionChanged;
  if (shown === 'MOVED') {
    setLocalOrderLevel(set, apiOrderId, level);
    return { status: 'DONE', message: `Order moved to ${level}` };
  }
  reread(get);
  if (shown === 'GONE') {
    return { status: 'UNKNOWN', message: 'Move status unknown: the broker no longer lists the order (it may have filled). Check your positions.' };
  }
  return { status: 'UNKNOWN', message: `Move status unknown: the broker shows the order at ${shown ?? 'an unknown price'}. Check your working orders.` };
}

async function moveWorkingOrder(get: TradeGet, set: TradeSet, workingOrderId: string, level: number, options?: TradeActionOptions): Promise<TradeActionReport> {
  const order = get().pendingOrders[workingOrderId] || Object.values(get().pendingOrders).find(o =>
    o.dealReference === workingOrderId || o.workingOrderId === workingOrderId || o.dealId === workingOrderId);
  if (!order || (order.type !== 'LIMIT' && order.type !== 'STOP')) {
    return conclude({ status: 'NOTHING', message: 'That order is no longer working; nothing was moved.', info: true }, options);
  }
  const apiOrderId = order.workingOrderId || order.dealId;
  if (!apiOrderId) {
    return conclude({ status: 'NOTHING', message: 'The broker has not accepted that order yet; it cannot be moved.', info: true }, options);
  }
  const rounded = parseFloat(level.toFixed(5));
  if (order.level !== undefined && Math.abs(order.level - rounded) < LEVEL_EPSILON) {
    return conclude({ status: 'NOTHING', message: 'The order is already at that price.' }, options);
  }
  // A move must keep the order valid: a buy limit stays at or below the ask, and so on.
  const live = usePriceStore.getState().prices[order.epic];
  const problem = validateWorkingOrder({
    epic: order.epic, direction: order.direction, type: order.type, level: rounded,
    ask: live?.ask > 0 ? live.ask : undefined,
    bid: live?.bid > 0 ? live.bid : undefined,
  });
  if (problem) return conclude({ status: 'FAILED', message: `Failed: order not moved. ${problem}` }, options);

  const lockKey = `moveOrder_${apiOrderId}`;
  if (get().executingOperations.has(lockKey)) {
    return conclude({ status: 'NOTHING', message: 'A move of this order is already in progress; this one was not sent.', info: true }, options);
  }
  const outcome = await withOperation(set, lockKey, () => runMoveWorkingOrder(get, set, order, apiOrderId, rounded));
  return conclude(outcome, options);
}

/** The full-range history read in progress, shared by callers that arrive meanwhile. */
let fullHistoryRead: { generation: number; days: number; done: Promise<void> } | null = null;

/** Read `days` days of activity history, newest first, and merge the fills found. Never rejects. */
async function readHistory(set: TradeSet, days: number): Promise<void> {
  const generation = tradeGeneration;
  try {
    const allActivities: any[] = [];
    let complete = true;

    // Capital.com API restricts the maximum date range for activity history.
    // To safely fetch multiple days without throwing 'error.invalid.daterange' or 'error.invalid.lastPeriod',
    // we fetch it in 1-day chunks using the from/to parameters.
    const formatIso = (date: Date) => date.toISOString().split('.')[0];

    for (let i = 0; i < days; i++) {
      if (generation !== tradeGeneration) return; // env/account changed: the rest is not wanted
      const toDate = new Date(Date.now() - i * 24 * 3600 * 1000);
      const fromDate = new Date(Date.now() - (i + 1) * 24 * 3600 * 1000);
      const from = formatIso(fromDate);
      const to = formatIso(toDate);

      // The merge below is additive (it never deletes history), so a failed chunk only
      // means "no new data for that day" and the remaining days are still useful.
      try {
        const chunk = await tradeApi.fetchActivityHistoryRange(from, to);
        if (Array.isArray(chunk)) {
          allActivities.push(...chunk);
          if (i === 0 && generation === tradeGeneration) set({ recentHistoryReadAt: Date.now() });
        }
      } catch (error) {
        complete = false;
        console.error(`[TradeStore] syncExecutions: activity ${from}..${to} failed, skipping chunk:`, error);
      }
    }

    if (generation !== tradeGeneration) return; // stale: env/account changed mid-flight
    if (days > 1) recordFullHistoryRead(days, complete, Date.now());
    if (allActivities.length === 0) return;

    set(state => ({
      // One execution per fill (partial closes / scale-ins stay separate); locally
      // recorded executions are replaced by their history record once it arrives.
      executions: mergeExecutions(
        state.executions,
        mapActivitiesToExecutions(allActivities, { executions: state.executions, positions: state.positions }),
      ),
    }));
  } catch (error) {
    console.error('[TradeStore] Failed to sync executions:', error);
  }
}

export const useTradeStore = create<TradeState>()(
  persist(
    (set, get) => ({
      pendingOrders: {},
      positions: [],
      confirmationBuffer: {},
      processedConfirmations: {},
      watchdogTimers: {},
      executingOperations: new Set<string>(),
      closingDealIds: new Set<string>(),
      executions: [],
      recentHistoryReadAt: null,
      historyLookbackDays: 7,
      pendingNavigation: null,

      setHistoryLookbackDays: (days) => set({ historyLookbackDays: days }),

      addExecution: (execution) => {
        set((state) => ({
          executions: [...state.executions, execution]
        }));
      },

      placeOrder: async (params) => {
        const lockKey = `placeOrder_${params.epic}`;
        if (get().executingOperations.has(lockKey)) return Promise.reject(new Error('Operation in progress'));
        const generation = tradeGeneration;
        set(state => {
          const ops = new Set(state.executingOperations);
          ops.add(lockKey);
          return { executingOperations: ops };
        });
        try {
          const { bid, ofr, type, closing, ...apiParams } = params;
          const orderType = type || 'MARKET';
          const lossLimit = closing ? null : dailyLossProblem({ ...params, type: orderType }, get());
          if (lossLimit) throw new Error(lossLimit);
          const isWorkingOrder = isWorkingOrderType(orderType);

          // A guaranteed stop needs an actual stop: Capital.com rejects guaranteedStop:true without one.
          const hasStop = (!!params.stopDistance && params.stopDistance > 0) || (!!params.stopLevel && params.stopLevel > 0);
          if (params.guaranteedStop && !hasStop) {
            throw new Error('A guaranteed stop needs a stop loss: set a stop distance or turn off GSL.');
          }

          // Never silently change an explicit LIMIT/STOP choice: validate it against the live quote.
          if (isWorkingOrder) {
            const priceStore = usePriceStore;
            const live = priceStore.getState().prices[params.epic];
            const problem = validateWorkingOrder({
              epic: params.epic,
              direction: params.direction,
              type: orderType,
              level: params.level,
              ask: live?.ask > 0 ? live.ask : ofr,
              bid: live?.bid > 0 ? live.bid : bid,
            });
            if (problem) throw new Error(problem);
          }

          // Respect user preference for Guaranteed Stop
          const finalParams: any = { ...apiParams };
          if (params.guaranteedStop) {
            finalParams.guaranteedStop = true;
          } else {
            delete finalParams.guaranteedStop;
          }

          // Stop loss. A market order sends the stop (and take profit) as a DISTANCE: the broker
          // measures it from the real fill, so a fast move between the last quote and the fill can't
          // put the stop on the wrong side of the entry or make the broker reject it. A working order
          // sends a level measured from its own price, which is known exactly.
          const isMarket = !isWorkingOrder;
          let estimatedStopLevel: number | undefined;
          if (params.stopDistance && params.stopDistance > 0) {
             const basePrice = isMarket
                 ? (params.direction === 'BUY' ? ofr : bid)
                 : params.level;
             if (basePrice !== undefined) {
                 const rawStop = params.direction === 'BUY'
                     ? basePrice - params.stopDistance
                     : basePrice + params.stopDistance;
                 estimatedStopLevel = parseFloat(rawStop.toFixed(5));
             }
             if (isMarket) {
                 finalParams.stopDistance = params.stopDistance;
                 delete finalParams.stopLevel;
             } else if (estimatedStopLevel !== undefined) {
                 finalParams.stopLevel = estimatedStopLevel;
                 delete finalParams.stopDistance;
             }
          }
          if (!isMarket) delete finalParams.profitDistance;
          if (isMarket && finalParams.profitDistance > 0) delete finalParams.profitLevel;

          // Remove any undefined fields to ensure clean payload
          Object.keys(finalParams).forEach(key => {
            if (finalParams[key] === undefined) {
              delete finalParams[key];
            }
          });


          if (isWorkingOrder) {
            finalParams.type = orderType;
            finalParams.level = params.level;
          }

          const orderTemplate: Order = {
            dealReference: '',
            epic: params.epic,
            size: params.size,
            type: orderType,
            direction: params.direction,
            status: 'PENDING',
            level: isWorkingOrder ? params.level : (params.direction === 'BUY' ? ofr : bid),
            timestamp: Date.now(),
            guaranteedStop: finalParams.guaranteedStop,
            stopLevel: finalParams.stopLevel ?? estimatedStopLevel,
            stopDistance: params.stopDistance,
            bid,
            ofr
          };

          // The environment/account changed while preparing: the request would go to the new one.
          if (generation !== tradeGeneration) {
            throw new Error('Session changed before the order was sent. No order was placed.');
          }

          const startedAt = Date.now();
          let dealReference: string;
          try {
            if (isWorkingOrder) {
              dealReference = await tradeApi.placeLimitOrder(finalParams as LimitOrderParams);
            } else {
              console.warn('[PlaceOrder-Debug] FINAL market order payload:', JSON.stringify(finalParams));
              dealReference = await tradeApi.placeMarketOrder(finalParams as MarketOrderParams);
            }
          } catch (error) {
            if (!isOutcomeUnknownError(error)) throw error;
            // Timeout / dropped connection: the broker may have filled the order. Do NOT report
            // "failed" (the user would re-send and double the size) - reconcile while holding the lock.
            console.warn(`[TradeStore] Order outcome UNKNOWN for ${orderType} ${params.direction} ${params.epic}:`, error);
            // Sent to a previous environment/account: nothing to reconcile in the current view.
            if (generation !== tradeGeneration) throw new OrderOutcomeUnknownError(error);
            const adoptedReference = await get().reconcileUnknownOrder(orderTemplate, startedAt);
            if (adoptedReference) return adoptedReference;
            throw new OrderOutcomeUnknownError(error);
          }

          // Sent to a previous environment/account: do not register it in the current view.
          if (generation !== tradeGeneration) return dealReference;

          // Reads the confirmation at once; positions are re-read as soon as it settles (the
          // confirmation lacks the stop/limit levels).
          get().addPendingOrder(dealReference, { ...orderTemplate, dealReference });

          return dealReference;
        } finally {
          // After a reset the lock set was cleared; the same key may now belong to a new order.
          if (generation === tradeGeneration) {
            set(state => {
              const ops = new Set(state.executingOperations);
              ops.delete(lockKey);
              return { executingOperations: ops };
            });
          }
        }
      },

      flattenPosition: (dealId, options) => preHandled(closeSingle(get, set, dealId, options)),

      flattenSymbol: (epic, options) => preHandled(
        closeMany(get, set, `flattenSymbol_${epic}`, get().positions.filter(p => p.epic === epic), options)),

      flattenHalfSymbol: async (epic) => {
        const { positions, pendingOrders } = get();

        // Calculate true net size including both open positions and pending market orders
        let netSize = 0;
        positions.filter(p => p.epic === epic).forEach(p => {
            if (p.direction === 'BUY') netSize += p.size;
            else netSize -= p.size;
        });

        Object.values(pendingOrders).filter(o => o.epic === epic && o.type === 'MARKET' && o.status === 'PENDING').forEach(o => {
            if (o.direction === 'BUY') netSize += o.size;
            else netSize -= o.size;
        });

        if (Math.abs(netSize) === 0) return;

        const netDirection = netSize > 0 ? 'BUY' : 'SELL';
        const absoluteNetSize = Math.abs(netSize);

        // Round to 4 decimal places to avoid float issues, but don't arbitrarily floor it to 0
        let halfSize = parseFloat((absoluteNetSize / 2).toFixed(4));

        if (halfSize <= 0) return;

        const lockKey = `flattenHalf_${epic}`;
        if (get().executingOperations.has(lockKey)) return;

        const symbolPositions = positions.filter(p => p.epic === epic);

        if (halfSize < 0.001) { // Safe absolute minimum
          // Too small to halve: flatten EVERY leg of the symbol so the result is flat.
          // (Closing a single leg could leave an opposite hedge leg, i.e. reversed exposure.)
          if (symbolPositions.length > 0) {
            toast.info('Net size too small to half. Flattening full position.');
            await get().flattenSymbol(epic).catch(() => undefined); // already shown
          }
          return;
        }

        // Claim every leg of this symbol for the whole half-close so no other close action can
        // DELETE one of them while we trim (a concurrent full close + trim = reversed position).
        const claimedIds = symbolPositions.map(p => p.dealId);
        if (!claimDealsForClose(get, set, claimedIds)) {
          console.warn(`[TradeStore] flattenHalfSymbol: a close is already in progress on ${epic}; ignoring`);
          toast.info('A close is already in progress for this symbol.');
          return;
        }

        set(state => {
          const ops = new Set(state.executingOperations);
          ops.add(lockKey);
          return { executingOperations: ops };
        });

        const generation = tradeGeneration;
        let fallbackToFullFlatten = false;
        try {
            const priceStore = usePriceStore;
            const currentPriceObj = priceStore.getState().prices[epic];

            // Only legs in the net direction reduce exposure; closing an opposite (hedge) leg would
            // INCREASE it. Smart Worst-Entry First: for BUY the highest entry, for SELL the lowest.
            const reducibleLegs = symbolPositions
                .filter(p => p.direction === netDirection)
                .sort((a, b) => netDirection === 'BUY' ? b.entryPrice - a.entryPrice : a.entryPrice - b.entryPrice);

            let remainingToClose = halfSize;

            // Step 1: fully close worst legs that fit inside the remaining amount. Never close a leg
            // larger than what is left - that would close more than half (it is trimmed in step 2).
            for (const pos of reducibleLegs) {
                if (remainingToClose <= SIZE_EPSILON) break;
                if (pos.size > remainingToClose + SIZE_EPSILON) break;

                const leg = await closeLeg(get, set, pos.dealId, pos, true).done;
                // Stop here: trimming on top of a close that did not verifiably happen could
                // reverse the position.
                if (leg.status !== 'DONE' || leg.ghost) {
                    const why = leg.detail ?? 'the broker no longer knows that position.';
                    const message = `Halve position stopped at ${leg.label}: ${sentence(why)} No trim order was sent.`;
                    if (leg.status === 'UNKNOWN' || leg.status === 'PARTIAL') toast.warning(message);
                    else toast.error(message);
                    return;
                }
                remainingToClose -= pos.size;
            }

            // Step 2: trim the remainder with an opposite market order.
            if (remainingToClose > SIZE_EPSILON) {
                // SAFETY: the local snapshot can be stale (SL/TP fills, closes elsewhere, pending
                // orders that never filled). Never trim more than the broker confirms is still open
                // in netDirection, otherwise the "trim" opens a reverse position.
                const livePositions = await tradeApi.fetchLivePositions();
                // Environment/account changed mid-way: a trim would now hit the other account.
                if (generation !== tradeGeneration) return;
                const liveNet = livePositions
                    .filter(p => p.epic === epic)
                    .reduce((net, p) => net + (p.direction === 'BUY' ? p.size : -p.size), 0);
                const liveInNetDirection = netDirection === 'BUY' ? liveNet : -liveNet;
                const trimSize = parseFloat(Math.min(remainingToClose, liveInNetDirection).toFixed(4));

                if (trimSize > SIZE_EPSILON) {
                    try {
                        await get().placeOrder({
                          epic: epic,
                          size: trimSize,
                          direction: netDirection === 'BUY' ? 'SELL' : 'BUY',
                          type: 'MARKET',
                          bid: currentPriceObj?.bid,
                          ofr: currentPriceObj?.ask,
                          closing: true,
                        });
                    } catch (trimError: any) {
                        // The trim may have executed: never follow it with a full flatten.
                        if (trimError instanceof OrderOutcomeUnknownError) throw trimError;
                        const msg = trimError.message?.toLowerCase() || '';
                        // If the order was rejected by Capital.com for being under the minimum size
                        if (msg.includes('size') || msg.includes('min') || msg.includes('step') || msg.includes('amount')) {
                            console.warn(`[TradeStore] Half size ${trimSize} rejected. Closing full positions instead.`);
                            fallbackToFullFlatten = true;
                        } else {
                            throw trimError;
                        }
                    }
                } else {
                    console.warn(`[TradeStore] flattenHalfSymbol: broker shows no remaining ${netDirection} exposure on ${epic} (live net ${liveNet}); skipping trim order`);
                }
            }
        } catch (error: any) {
            console.error(`Failed to halve position:`, error);
            if (error instanceof OrderOutcomeUnknownError) {
              toast.warning(`Halve position: ${error.message}`); // not "failed": it may have executed
            } else {
              toast.error(`Failed to halve position: ${error.message || 'Unknown error'}`);
            }
        } finally {
          releaseDealClaims(set, claimedIds);
          set(state => {
            const ops = new Set(state.executingOperations);
            ops.delete(lockKey);
            return { executingOperations: ops };
          });
        }

        if (fallbackToFullFlatten && generation === tradeGeneration) {
          // Runs after our claims are released so flattenSymbol can close the remaining legs.
          toast.info('Half size rejected by broker. Closing full position instead.');
          await get().flattenSymbol(epic).catch(() => undefined); // all legs; failures already shown
        }
      },

      closeClosestPosition: async (epic) => {
        const { positions, closingDealIds } = get();
        const symbolPositions = positions.filter(p => p.epic === epic && !closingDealIds.has(p.dealId));
        if (symbolPositions.length === 0) return;

        let netSize = 0;
        symbolPositions.forEach(p => {
            if (p.direction === 'BUY') netSize += p.size;
            else netSize -= p.size;
        });

        // Flat (fully hedged) book: closing any single leg would OPEN exposure in the other direction.
        if (Math.abs(netSize) <= SIZE_EPSILON) {
          toast.info('Net position is flat; nothing to close.');
          return;
        }

        const netDirection = netSize > 0 ? 'BUY' : 'SELL';
        const absoluteNetSize = Math.abs(netSize);

        // Only legs in the net direction reduce exposure, and never one larger than the net
        // exposure (closing it would flip the net position).
        // Sort by worst entry. For BUY: highest price is worst. For SELL: lowest price is worst.
        const sortedPositions = symbolPositions
            .filter(p => p.direction === netDirection && p.size <= absoluteNetSize + SIZE_EPSILON)
            .sort((a, b) => netDirection === 'BUY' ? b.entryPrice - a.entryPrice : a.entryPrice - b.entryPrice);

        const worstPos = sortedPositions[0];

        if (!worstPos) {
          toast.error('Cannot close a single position without reversing the net position.');
          return;
        }

        await get().flattenPosition(worstPos.dealId).catch(() => undefined); // already shown
      },

      flattenAll: (options) => preHandled(closeMany(get, set, 'flattenAll', get().positions, options)),

      flattenEverything: (options) => preHandled(flattenEverything(get, set, options)),

      updatePositionStopLoss: (dealId, stopLevel, options) =>
        preHandled(amendLevel(get, set, 'stopLevel', dealId, stopLevel, options)),

      updatePositionTakeProfit: (dealId, profitLevel, options) =>
        preHandled(amendLevel(get, set, 'profitLevel', dealId, profitLevel, options)),

      cancelWorkingOrder: (workingOrderId, options) => preHandled(cancelSingle(get, set, workingOrderId, options)),

      moveWorkingOrder: (workingOrderId, level, options) => preHandled(moveWorkingOrder(get, set, workingOrderId, level, options)),

      moveStopToBreakeven: (dealId, options) => preHandled(stopToBreakeven(get, set, dealId, options)),

      moveSymbolStopsToBreakeven: (epic) => stopToBreakevenSymbol(get, set, epic),

      cancelAllWorkingOrders: (options) => preHandled(cancelMany(get, set, options)),

      syncPositions: async () => {
        // Snapshot of local state when the request is issued: anything that differs from it
        // when the response arrives was changed locally in the meantime and wins over the
        // (older) broker snapshot.
        const generation = tradeGeneration;
        const seq = nextSyncSeq();
        const { positions: positionsBefore, pendingOrders: ordersBefore } = get();

        let rawPositions: any[];
        let rawOrders: any[];
        try {
          [rawPositions, rawOrders] = await Promise.all([
            tradeApi.fetchPositions(),
            tradeApi.fetchWorkingOrders(),
          ]);
        } catch (error) {
          // A failed read says nothing about the account (429/5xx/timeout/401): keep state as-is.
          console.error('[TradeStore] syncPositions: snapshot fetch failed, keeping current state:', error);
          return;
        }

        if (generation !== tradeGeneration) return; // stale: env/account changed mid-flight

        if (isStaleSync(seq)) {
          console.warn(`[TradeStore] syncPositions: dropping stale snapshot #${seq}; a newer one was already applied.`);
          return;
        }

        try {
          const serverPositions = rawPositions
            .map(mapRawPosition)
            .filter((p): p is Position => p !== null);
          const now = Date.now();

          // No awaits between reading current state and writing it (no lost updates).
          // No EXIT executions here: a position missing from a snapshot is not a fill.
          // Real exits come from syncExecutions (activity history) or confirmed closes.
          markSyncApplied(seq);
          set(state => ({
            positions: mergePositions(serverPositions, state.positions, positionsBefore, state.closingDealIds),
            pendingOrders: reconcilePendingOrders(rawOrders, state.pendingOrders, ordersBefore, now),
          }));
        } catch (error) {
          console.error('[TradeStore] syncPositions: failed to apply snapshot, keeping current state:', error);
        }
      },

      syncExecutions: async (days) => {
        if (typeof window !== 'undefined' && (window as any).__E2E_MOCK_EXECUTIONS) {
          if (Array.isArray((window as any).__E2E_MOCK_EXECUTIONS)) {
            set({ executions: (window as any).__E2E_MOCK_EXECUTIONS });
          }
          return;
        }
        const requested = days ?? get().historyLookbackDays;
        const generation = tradeGeneration;
        const shared = fullHistoryRead;
        if (requested > 1 && shared && shared.generation === generation && shared.days >= requested) return shared.done;

        const span = planHistoryRead(requested, Date.now());
        if (span <= 1) return readHistory(set, span);
        const done: Promise<void> = readHistory(set, span).finally(() => {
          if (fullHistoryRead?.done === done) fullHistoryRead = null;
        });
        fullHistoryRead = { generation, days: span, done };
        return done;
      },


      addPendingOrder: (dealReference, order) => {
        const existing = get().pendingOrders[dealReference];
        if (existing && existing.status !== 'PENDING') {
          // Already confirmed: re-registering must not reset it to PENDING (that would re-open it to duplicates)
          console.warn(`[TradeStore] Ignoring re-registration of already ${existing.status} order ${dealReference}`);
          return;
        }

        const buffered = get().confirmationBuffer[dealReference];
        set((state) => {
          const newBuffer = { ...state.confirmationBuffer };
          delete newBuffer[dealReference];
          return {
            pendingOrders: {
              ...state.pendingOrders,
              [dealReference]: { ...order, status: 'PENDING' },
            },
            confirmationBuffer: newBuffer,
          };
        });

        if (buffered) {
          // The WS confirmation beat the HTTP response: process it exactly like a late one.
          get().applyConfirmation(dealReference, buffered);
          return;
        }

        get().startWatchdog(dealReference);
      },

      startWatchdog: (dealReference) => {
        const existing = get().watchdogTimers[dealReference];
        if (existing) clearTimeout(existing);

        // Capital.com does not push confirmations, so the outcome is read from GET /confirms:
        // at once (on Demo it was ready on the first read in every test), then on the
        // ORDER_CONFIRM_POLL_DELAYS back-off while it is not there yet.
        const generation = tradeGeneration;
        const stillPending = () => get().pendingOrders[dealReference]?.status === 'PENDING';
        const finish = (reread: boolean) => {
          set(state => {
            if (!(dealReference in state.watchdogTimers)) return {};
            const timers = { ...state.watchdogTimers };
            delete timers[dealReference];
            return { watchdogTimers: timers };
          });
          // The confirmation has no stop/limit levels; the positions snapshot does (and it
          // settles an order whose confirmation never came). Tested on Demo: the snapshot
          // lists a position as soon as its confirmation is ACCEPTED.
          if (reread) void get().syncPositions();
        };
        const schedule = (delay: number, attempt: number) => {
          const timer = setTimeout(() => void poll(attempt), delay);
          set(state => ({ watchdogTimers: { ...state.watchdogTimers, [dealReference]: timer } }));
        };
        const poll = async (attempt: number) => {
          if (generation !== tradeGeneration) return;
          if (!stillPending()) return finish(false);
          try {
            const confirmation = await tradeApi.getConfirmation(dealReference);
            // A late answer for a previous environment/account must not be applied here.
            if (generation !== tradeGeneration) return;
            get().handleConfirmation({ ...confirmation, dealReference: confirmation.dealReference || dealReference });
          } catch (error) {
            if (generation !== tradeGeneration) return;
            // Normal if the broker has not filed the outcome yet: try again shortly.
            console.warn(`[OrderConfirm] No confirmation for ${dealReference} yet (read ${attempt + 1}):`, error);
          }
          if (!stillPending()) return finish(true);
          const delay = ORDER_CONFIRM_POLL_DELAYS[attempt];
          if (delay === undefined) return finish(true); // out of reads: the snapshot decides
          schedule(delay, attempt + 1);
        };
        schedule(0, 0);
      },

      updateOrderStatus: (dealReference, status, details) => 
        set((state) => {
          const order = state.pendingOrders[dealReference];
          if (!order) return { ...state, };

          return {
            
            pendingOrders: {
              ...state.pendingOrders,
              [dealReference]: {
                ...order,
                status,
                ...details,
              },
            },
          };
        }),

      handleConfirmation: (rawPayload: any) => {
        if (rawPayload.dealStatus === 'REJECTED' || rawPayload.status === 'REJECTED') {
          console.warn('[DEBUG-PAYLOAD] Rejected confirmation payload:', JSON.stringify(rawPayload, null, 2));
        }

        // Normalize Capital.com payload (dealStatus/level/affectedDeals, friendly rejection reasons)
        const payload = normalizeConfirmation(rawPayload);

        const { dealReference } = payload;
        if (!dealReference) {
          console.warn('[TradeStore] Confirmation without dealReference ignored');
          return;
        }

        // The verdict on a close / cancel / amendment that is being tracked.
        if (deliverDealConfirmation(payload)) return;

        const timer = get().watchdogTimers[dealReference];
        if (timer) {
          clearTimeout(timer);
          set((state) => {
            const newTimers = { ...state.watchdogTimers };
            delete newTimers[dealReference];
            return { watchdogTimers: newTimers };
          });
        }

        if (!get().pendingOrders[dealReference]) {
          if (get().confirmationBuffer[dealReference]) {
            console.info(`[TradeStore] Duplicate buffered confirmation for ${dealReference} ignored`);
            return;
          }
          // The WS confirmation beat the HTTP response: hold it until addPendingOrder registers the order.
          set((state) => ({
            confirmationBuffer: {
              ...state.confirmationBuffer,
              [dealReference]: { ...payload, receivedAt: Date.now() },
            },
          }));

          setTimeout(() => {
            set((s) => {
              if (s.confirmationBuffer[dealReference]) {
                const cleanedBuffer = { ...s.confirmationBuffer };
                delete cleanedBuffer[dealReference];
                return { confirmationBuffer: cleanedBuffer };
              }
              return s;
            });
          }, BUFFER_TTL);
          return;
        }

        get().applyConfirmation(dealReference, payload);
      },

      applyConfirmation: (dealReference, confirmation) => {
        const state = get();
        const order = state.pendingOrders[dealReference];
        if (!order) return;

        // Idempotent per dealReference / dealId: duplicates (e.g. duplicated WS frames, a watchdog
        // poll racing the WS) must not toast twice or (re)create positions.
        const keys = confirmationKeys(dealReference, confirmation);
        if (order.status !== 'PENDING' || keys.some(key => state.processedConfirmations[key])) {
          console.info(`[TradeStore] Duplicate confirmation for ${dealReference} ignored (order is ${order.status})`);
          return;
        }

        const outcome = evaluateConfirmation(order, confirmation, state.positions);
        const now = Date.now();

        set((s) => {
          const processed: Record<string, number> = {};
          Object.entries(s.processedConfirmations).forEach(([key, at]) => {
            if (now - at < PROCESSED_CONFIRMATION_TTL) processed[key] = at;
          });
          keys.forEach(key => { processed[key] = now; });

          // A first-time but late confirmation (e.g. watchdog) must not re-open a deal that the
          // broker has meanwhile accepted a close for.
          const position = outcome.position && !isRecentlyClosed(outcome.position.dealId)
            ? outcome.position
            : undefined;
          const current = s.pendingOrders[dealReference] ?? order;
          return {
            processedConfirmations: processed,
            pendingOrders: {
              ...s.pendingOrders,
              [dealReference]: { ...current, ...outcome.orderPatch },
            },
            positions: position && !s.positions.some(p => p.dealId === position.dealId)
              ? [...s.positions, position]
              : s.positions,
          };
        });

        if (outcome.orderPatch.status === 'REJECTED') {
          console.error(`[TradeStore] Order ${dealReference} rejected:`, confirmation);
        }
        outcome.notices.forEach(notice => toast[notice.kind](notice.message));

        if (outcome.reconcile) {
          // e.g. the fill reduced/netted an existing position: let the broker state decide
          setTimeout(() => { get().syncPositions(); }, 0);
        }
      },

      reconcileUnknownOrder: async (order, startedAt) => {
        const generation = tradeGeneration;
        // If the WS already delivered the confirmation, the dealReference is known: register it.
        const claimBuffered = (): string | null => {
          const reference = findBufferedConfirmation(get().confirmationBuffer, order, startedAt);
          if (!reference) return null;
          console.info(`[TradeStore] Unknown-outcome ${order.direction} ${order.epic} matched confirmation ${reference}`);
          get().addPendingOrder(reference, { ...order, dealReference: reference });
          return reference;
        };

        const immediate = claimBuffered();
        if (immediate) return immediate;

        // Otherwise ask the broker what actually happened.
        await Promise.allSettled([get().syncPositions(), get().syncExecutions(1)]);
        if (generation !== tradeGeneration) return null;
        const afterSync = claimBuffered();
        if (afterSync) return afterSync;

        // A late WS confirmation or a slow broker: one more pass shortly after.
        const timer = setTimeout(() => {
          unknownOutcomeTimers.delete(timer);
          if (claimBuffered()) return;
          get().syncPositions();
        }, UNKNOWN_OUTCOME_RECHECK_DELAY);
        unknownOutcomeTimers.add(timer);
        return null;
      },

      addPosition: (position) => {
        set((state) => ({
          positions: [...state.positions.filter((p) => p.dealId !== position.dealId), position],
        }));
        // NOTE: ENTRY execution creation removed. syncExecutions() is the single source of truth
        // for execution markers, preventing duplicates from different ID formats.
      },

      removePosition: (dealId) => 
        set((state) => ({
          positions: state.positions.filter((p) => p.dealId !== dealId),
        })),

      clearOrders: () => set({ pendingOrders: {}, processedConfirmations: {} }),
      clearPositions: () => set({ positions: [] }),
      clearBuffer: () => set({ confirmationBuffer: {} }),

      resetTradeState: () => {
        tradeGeneration++;
        Object.values(get().watchdogTimers).forEach(timer => clearTimeout(timer));
        unknownOutcomeTimers.forEach(timer => clearTimeout(timer));
        unknownOutcomeTimers.clear();
        resetDealTracker();
        amendmentTails.clear();
        resetTradeSyncState();
        set({
          pendingOrders: {},
          positions: [],
          confirmationBuffer: {},
          processedConfirmations: {},
          watchdogTimers: {},
          executingOperations: new Set<string>(),
          closingDealIds: new Set<string>(),
          executions: [],
          recentHistoryReadAt: null,
          pendingNavigation: null,
        });
      },
    }),
    {
      name: 'trade-storage',
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({
        // Terminal orders are bounded so the persisted store cannot grow forever.
        pendingOrders: pruneTerminalOrders(state.pendingOrders, Date.now()),
        positions: state.positions
      }),
      merge: (persistedState: any, currentState) => {
        return {
          ...currentState,
          ...persistedState,
          // Clean up stores persisted before terminal orders were pruned.
          pendingOrders: pruneTerminalOrders(persistedState?.pendingOrders ?? currentState.pendingOrders, Date.now()),
          // Explicitly ignore executions from localStorage to prevent stale/phantom markers
          executions: currentState.executions,
        };
      },
      onRehydrateStorage: () => (state) => {
        if (state) {
          Object.entries(state.pendingOrders).forEach(([key, order]) => {
            // /confirms only knows dealReferences; sync-created entries are keyed by dealId
            // and are reconciled by syncPositions instead.
            if (order.status === 'PENDING' && isConfirmableDealReference(key, order)) {
              state.startWatchdog(key);
            }
          });
        }
      }
    }
  )
);
if (typeof window !== 'undefined') (window as any).useTradeStore = useTradeStore;
