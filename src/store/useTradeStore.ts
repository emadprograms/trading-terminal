import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { toast } from 'sonner';
import { Order, Position, OrderStatus, TradeConfirmation, Execution } from '../types/trade';
import { tradeApi, MarketOrderParams, LimitOrderParams } from '../services/trade';
import {
  nextSyncSeq, isStaleSync, markSyncApplied, mapRawPosition, mergePositions, reconcilePendingOrders,
  pruneTerminalOrders, isConfirmableDealReference, mapActivitiesToExecutions, mergeExecutions,
  markRecentlyClosed, isRecentlyClosed, resetTradeSyncState, mapRawWorkingOrder,
} from './tradeSync';
import { isOutcomeUnknownError } from '../services/client';
import { CounterOrderError, TradeApiError, isUnconfirmed } from '../services/tradeError';
import {
  CANCEL_WORDING, CLOSE_WORDING, batchOutcome, conclude, preHandled,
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

  placeOrder: (params: (MarketOrderParams | LimitOrderParams) & { bid?: number, ofr?: number, level?: number }) => Promise<string>;
  // Close / cancel / amend actions resolve with a report or reject with a TradeActionError.
  // Ignoring the promise is safe: the store has shown the failure (unless notify: false).
  flattenPosition: (dealId: string, options?: TradeActionOptions) => Promise<TradeActionReport>;
  flattenSymbol: (epic: string, options?: TradeActionOptions) => Promise<TradeActionReport>;
  /** Keyboard only: reports by toast, never rejects. */
  flattenHalfSymbol: (epic: string) => Promise<void>;
  /** Keyboard only: reports by toast, never rejects. */
  closeClosestPosition: (epic: string) => Promise<void>;
  flattenAll: (options?: TradeActionOptions) => Promise<TradeActionReport>;
  cancelWorkingOrder: (workingOrderId: string, options?: TradeActionOptions) => Promise<TradeActionReport>;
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
const WATCHDOG_DELAY = 2000; // 2 seconds
const BATCH_THROTTLE = 100; // 100ms between calls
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

async function recordExitExecution(get: TradeGet, position: Position): Promise<void> {
  const priceStore = (await import('./usePriceStore')).usePriceStore;
  const currentPriceObj = priceStore.getState().prices[position.epic];
  const exitPrice = currentPriceObj
      ? (position.direction === 'BUY' ? currentPriceObj.bid : currentPriceObj.ask)
      : position.currentPrice || position.entryPrice;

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

/**
 * One request per target, in order and throttled, collecting what happened to each. Once the
 * environment/account changes the rest are not sent: their ids belong to the previous one.
 */
async function runBatch<T>(
  targets: T[],
  label: (target: T) => string,
  run: (target: T) => Promise<LegResult> | null,
): Promise<LegResult[]> {
  const generation = tradeGeneration;
  const legs: LegResult[] = [];
  for (const target of targets) {
    if (generation !== tradeGeneration) {
      legs.push({ label: label(target), status: 'NOT_ATTEMPTED', detail: 'the session changed' });
      continue;
    }
    const pending = run(target);
    if (!pending) continue; // nothing left to do for it
    const leg = await pending;
    legs.push(leg);
    if (leg.status !== 'SKIPPED') await new Promise(resolve => setTimeout(resolve, BATCH_THROTTLE));
  }
  return legs;
}

const SESSION_CHANGED = 'the session changed before the broker answered.';
const errorText = (error: any): string => error?.message || 'Unknown error';
const failureStatus = (error: unknown): 'FAILED' | 'UNKNOWN' => (isUnconfirmed(error) ? 'UNKNOWN' : 'FAILED');
const positionLabel = (position: Position | undefined, dealId: string): string =>
  position ? `${position.epic} ${position.direction} ${position.size}` : dealId;
const orderLabel = (order: Order): string =>
  `${order.type} ${order.direction} ${order.size} ${order.epic}${order.level ? ` @ ${order.level}` : ''}`;

interface CloseResult extends LegResult {
  /** The close errored because the broker does not know the deal: cleared locally. */
  ghost?: boolean;
}

/**
 * Close a single deal with per-deal claim and local bookkeeping. Never rejects.
 * - SKIPPED (and nothing sent) if another close action already owns this dealId.
 * - On success removes the position locally and records an EXIT marker.
 * - When the broker accepts the close (or reports it already closed) the dealId is marked
 *   recently closed, so a stale snapshot or late confirmation cannot resurrect it.
 * - On failure releases the claim (clearing confirmed ghosts locally).
 * Pass `alreadyClaimed` when the caller claimed the deal itself (e.g. flattenHalfSymbol).
 * The claim is taken synchronously.
 */
async function closeLeg(
  get: TradeGet,
  set: TradeSet,
  dealId: string,
  position: Position | undefined,
  alreadyClaimed = false
): Promise<CloseResult> {
  const label = positionLabel(position, dealId);
  if (!alreadyClaimed && !claimDealsForClose(get, set, [dealId])) {
    console.warn(`[TradeStore] ${dealId} is already being closed by another action; skipping duplicate close`);
    return { label, status: 'SKIPPED' };
  }

  const generation = tradeGeneration;
  let removeLocally = false;
  let reread = false;
  try {
    const result: any = await tradeApi.flattenPosition(dealId, position);
    // Environment/account changed mid-close: nothing from the old account goes into the new view.
    if (generation !== tradeGeneration) return { label, status: 'UNKNOWN', detail: SESSION_CHANGED };
    removeLocally = true;
    markRecentlyClosed(dealId);
    // If the broker reported it as already closed we don't know the real exit price;
    // syncExecutions supplies the authoritative EXIT marker.
    if (position && !result?.alreadyClosed) {
      try {
        await recordExitExecution(get, position);
      } catch (markerError) {
        console.error(`[TradeStore] Failed to record EXIT marker for ${dealId}:`, markerError);
      }
    }
    return { label, status: 'DONE' };
  } catch (error) {
    console.error(`Failed to close position ${dealId}:`, error);
    if (generation !== tradeGeneration) return { label, status: 'UNKNOWN', detail: SESSION_CHANGED };
    // A ghost position (already closed at the broker) is cleared locally. Not marked recently
    // closed: tradeApi resolves confirmed "already closed" outcomes, so an error is no proof,
    // and the next snapshot must be able to bring the position back.
    removeLocally = isDealNotFoundError(error);
    if (removeLocally) return { label, status: 'DONE', ghost: true };
    const status = failureStatus(error);
    reread = status === 'UNKNOWN';
    return { label, status, detail: errorText(error) };
  } finally {
    set(state => {
      const next = new Set(state.closingDealIds);
      next.delete(dealId);
      return removeLocally
        ? { closingDealIds: next, positions: state.positions.filter(p => p.dealId !== dealId) }
        : { closingDealIds: next };
    });
    if (reread) void get().syncPositions();
  }
}

function closeOutcome(leg: CloseResult): ActionOutcome {
  switch (leg.status) {
    case 'DONE':
      return { status: 'DONE', message: leg.ghost ? 'Ghost position cleared' : 'Position closed' };
    case 'SKIPPED':
      return { status: 'NOTHING', message: 'A close is already in progress for this position.' };
    case 'UNKNOWN':
      return { status: 'UNKNOWN', message: `Close status unknown: ${leg.detail} Check your positions before retrying.` };
    case 'PARTIAL':
      return { status: 'PARTIAL', message: `Position only partly closed: ${leg.detail}` };
    case 'REJECTED':
      return { status: 'REJECTED', message: `Failed to close: rejected by the broker (${leg.detail}). The position is still open.` };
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
  const leg = await withOperation(set, lockKey, () => closeLeg(get, set, dealId, position));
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
 * The broker accepted the cancellation of working order `apiOrderId`: drop every local entry
 * for it (including a sync-created copy) and keep a stale snapshot from bringing it back.
 */
function forgetCancelledOrder(set: TradeSet, apiOrderId: string, dealReference: string): void {
  markRecentlyClosed(apiOrderId);
  set(state => {
    const next = { ...state.pendingOrders };
    delete next[dealReference];
    Object.entries(next).forEach(([key, o]) => {
      if (key === apiOrderId || o.dealId === apiOrderId || o.workingOrderId === apiOrderId) delete next[key];
    });
    return { pendingOrders: next };
  });
}

/**
 * Cancel one working order. A "not found" answer is only believed once the broker's own list no
 * longer shows the order; it may have filled rather than vanished, so the account is re-read.
 */
async function cancelAtBroker(
  get: TradeGet,
  set: TradeSet,
  apiOrderId: string,
  dealReference: string,
): Promise<'cancelled' | 'gone'> {
  const generation = tradeGeneration;
  try {
    await tradeApi.cancelWorkingOrder(apiOrderId);
  } catch (error) {
    if (!isDealNotFoundError(error)) throw error;
    let listed: boolean;
    try {
      listed = (await tradeApi.fetchWorkingOrders()).some(raw => mapRawWorkingOrder(raw)?.order.dealId === apiOrderId);
    } catch (verifyError) {
      console.error(`[TradeStore] Could not verify that working order ${apiOrderId} is gone:`, verifyError);
      throw error;
    }
    if (listed || generation !== tradeGeneration) throw error;
    forgetCancelledOrder(set, apiOrderId, dealReference);
    void get().syncPositions();
    void get().syncExecutions(1);
    return 'gone';
  }
  if (generation === tradeGeneration) forgetCancelledOrder(set, apiOrderId, dealReference);
  return 'cancelled';
}

interface CancelResult extends LegResult {
  /** The broker no longer has the order (filled, expired or cancelled elsewhere). */
  gone?: boolean;
}

/** Cancel one working order and say what happened. Never rejects. */
async function cancelLeg(get: TradeGet, set: TradeSet, apiOrderId: string, dealReference: string, label: string): Promise<CancelResult> {
  const generation = tradeGeneration;
  try {
    const outcome = await cancelAtBroker(get, set, apiOrderId, dealReference);
    if (generation !== tradeGeneration) return { label, status: 'UNKNOWN', detail: SESSION_CHANGED };
    return { label, status: 'DONE', gone: outcome === 'gone' };
  } catch (error) {
    console.error(`Failed to cancel working order ${apiOrderId}:`, error);
    if (generation !== tradeGeneration) return { label, status: 'UNKNOWN', detail: SESSION_CHANGED };
    const status = failureStatus(error);
    if (status === 'UNKNOWN') void get().syncPositions();
    return { label, status, detail: errorText(error) };
  }
}

function cancelOutcome(leg: CancelResult): ActionOutcome {
  switch (leg.status) {
    case 'DONE':
      return leg.gone
        ? { status: 'DONE', message: 'Order no longer exists at the broker; removed.', info: true }
        : { status: 'DONE', message: 'Order cancelled' };
    case 'UNKNOWN':
      return { status: 'UNKNOWN', message: `Cancel status unknown: ${leg.detail} Check your working orders.` };
    case 'REJECTED':
      return { status: 'REJECTED', message: `Failed to cancel order: rejected by the broker (${leg.detail}). It is still working.` };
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
  const apiOrderId = order?.workingOrderId || order?.dealId || workingOrderId;
  const leg = await withOperation(set, lockKey, () =>
    cancelLeg(get, set, apiOrderId, order?.dealReference ?? workingOrderId, order ? orderLabel(order) : workingOrderId));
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
    ([id, order]) => cancelLeg(get, set, id, order.dealReference, orderLabel(order)),
  ));
  return conclude(batchOutcome(legs, CANCEL_WORDING), options);
}

const LEVELS = {
  stopLevel: { name: 'Stop Loss', lock: 'updateSL', other: 'profitLevel' },
  profitLevel: { name: 'Take Profit', lock: 'updateTP', other: 'stopLevel' },
} as const;
type LevelField = keyof typeof LEVELS;

/** PUT one level of an open position; local state changes only when the broker took it. */
async function sendAmendment(get: TradeGet, set: TradeSet, field: LevelField, position: Position, level: number): Promise<ActionOutcome> {
  const { name, other } = LEVELS[field];
  const { dealId } = position;
  const generation = tradeGeneration;
  const sessionChanged: ActionOutcome = { status: 'UNKNOWN', message: `${name} status unknown: ${SESSION_CHANGED}` };
  try {
    // Format the level to prevent API errors. Use null to clear it.
    const value = level === 0 ? null : parseFloat(level.toFixed(5));
    // Do NOT send guaranteedStop: false — Capital.com rejects it with 403
    // on instruments that don't support guaranteed stops
    const params: Record<string, any> = { [field]: value };
    // Also send the current other level to avoid it being cleared
    if (position[other]) params[other] = position[other];

    console.log(`[TradeStore] Updating ${name} for ${dealId}:`, JSON.stringify(params));
    await tradeApi.updatePosition(dealId, params);
    if (generation !== tradeGeneration) return sessionChanged;

    set(state => ({
      positions: state.positions.map(p => (p.dealId === dealId ? { ...p, [field]: value ?? undefined } : p)),
    }));
    return { status: 'DONE', message: `${name} updated` };
  } catch (error: any) {
    console.error(`Failed to update ${name} of ${dealId}:`, error);
    if (generation !== tradeGeneration) return sessionChanged;
    const status = failureStatus(error);
    // Unknown, or the broker does not know this deal: let its snapshot decide.
    if (status === 'UNKNOWN' || isDealNotFoundError(error)) void get().syncPositions();
    return status === 'UNKNOWN'
      ? { status, message: `${name} status unknown: ${errorText(error)} Check the position.` }
      : { status, message: `Failed: ${errorText(error)}` };
  }
}

async function amendLevel(get: TradeGet, set: TradeSet, field: LevelField, dealId: string, level: number, options?: TradeActionOptions) {
  const { name, lock } = LEVELS[field];
  const position = get().positions.find(p => p.dealId === dealId);
  if (!position) {
    return conclude({ status: 'NOTHING', message: 'That position is no longer open; nothing was changed.', info: true }, options);
  }
  const lockKey = `${lock}_${dealId}`;
  if (get().executingOperations.has(lockKey)) {
    return conclude({ status: 'NOTHING', message: `A ${name} update is already in progress; this change was not sent.`, info: true }, options);
  }
  return conclude(await withOperation(set, lockKey, () => sendAmendment(get, set, field, position, level)), options);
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
          const { bid, ofr, type, ...apiParams } = params;
          const orderType = type || 'MARKET';
          const isWorkingOrder = isWorkingOrderType(orderType);

          // A guaranteed stop needs an actual stop: Capital.com rejects guaranteedStop:true without one.
          const hasStop = (!!params.stopDistance && params.stopDistance > 0) || (!!params.stopLevel && params.stopLevel > 0);
          if (params.guaranteedStop && !hasStop) {
            throw new Error('A guaranteed stop needs a stop loss: set a stop distance or turn off GSL.');
          }

          // Never silently change an explicit LIMIT/STOP choice: validate it against the live quote.
          if (isWorkingOrder) {
            const priceStore = (await import('./usePriceStore')).usePriceStore;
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

          // Handle stopLoss logic
          if (params.stopDistance && params.stopDistance > 0) {
             const basePrice = (type === 'MARKET' || !type) 
                 ? (params.direction === 'BUY' ? ofr : bid) 
                 : params.level;
                 
             if (basePrice !== undefined) {
                 const rawStop = params.direction === 'BUY' 
                     ? basePrice - params.stopDistance 
                     : basePrice + params.stopDistance;
                 finalParams.stopLevel = parseFloat(rawStop.toFixed(5));
                 delete finalParams.stopDistance;
                 if ((type === 'MARKET' || !type) && params.guaranteedStop) {
                     finalParams.guaranteedStop = true;
                 }
             }
          }

          // Remove any undefined fields to ensure clean payload
          Object.keys(finalParams).forEach(key => {
            if (finalParams[key] === undefined) {
              delete finalParams[key];
            }
          });

          console.log(`[Surgical-Verify] Routing order type ${orderType} to ${isWorkingOrder ? 'workingorders' : 'positions'}`);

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
            stopLevel: finalParams.stopLevel,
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

          get().addPendingOrder(dealReference, { ...orderTemplate, dealReference });

          // Sync positions after a short delay to get the real data from Capital.com
          // (including the stopLevel that the confirmation response doesn't include)
          setTimeout(() => {
            get().syncPositions();
          }, 3000);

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
            const priceStore = (await import('./usePriceStore')).usePriceStore;
            const currentPriceObj = priceStore.getState().prices[epic];

            // Only legs in the net direction reduce exposure; closing an opposite (hedge) leg would
            // INCREASE it. Smart Worst-Entry First: for BUY the highest entry, for SELL the lowest.
            const reducibleLegs = symbolPositions
                .filter(p => p.direction === netDirection)
                .sort((a, b) => netDirection === 'BUY' ? b.entryPrice - a.entryPrice : a.entryPrice - b.entryPrice);

            let remainingToClose = halfSize;
            let closedAnyLeg = false;

            // Step 1: fully close worst legs that fit inside the remaining amount. Never close a leg
            // larger than what is left - that would close more than half (it is trimmed in step 2).
            for (const pos of reducibleLegs) {
                if (remainingToClose <= SIZE_EPSILON) break;
                if (pos.size > remainingToClose + SIZE_EPSILON) break;

                const leg = await closeLeg(get, set, pos.dealId, pos, true);
                // Stop here: trimming on top of a close that did not verifiably happen could
                // reverse the position.
                if (leg.status !== 'DONE' || leg.ghost) {
                    const why = leg.detail ?? 'the broker no longer knows that position.';
                    const message = `Halve position stopped at ${leg.label}: ${why} No trim order was sent.`;
                    if (leg.status === 'UNKNOWN' || leg.status === 'PARTIAL') toast.warning(message);
                    else toast.error(message);
                    return;
                }
                remainingToClose -= pos.size;
                closedAnyLeg = true;
            }

            // Step 2: trim the remainder with an opposite market order.
            if (remainingToClose > SIZE_EPSILON) {
                if (closedAnyLeg) {
                    // Small delay so Capital.com reflects the deletes before the counter-order
                    await new Promise(r => setTimeout(r, 200));
                }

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
                          ofr: currentPriceObj?.ask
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

      updatePositionStopLoss: (dealId, stopLevel, options) =>
        preHandled(amendLevel(get, set, 'stopLevel', dealId, stopLevel, options)),

      updatePositionTakeProfit: (dealId, profitLevel, options) =>
        preHandled(amendLevel(get, set, 'profitLevel', dealId, profitLevel, options)),

      cancelWorkingOrder: (workingOrderId, options) => preHandled(cancelSingle(get, set, workingOrderId, options)),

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
          console.log('[E2E] Bypassing syncExecutions for test');
          if (Array.isArray((window as any).__E2E_MOCK_EXECUTIONS)) {
            set({ executions: (window as any).__E2E_MOCK_EXECUTIONS });
          }
          return;
        }
        const effectiveDays = days ?? get().historyLookbackDays;
        const generation = tradeGeneration;
        try {
          const allActivities: any[] = [];
          
          // Capital.com API restricts the maximum date range for activity history.
          // To safely fetch multiple days without throwing 'error.invalid.daterange' or 'error.invalid.lastPeriod',
          // we fetch it in 1-day chunks using the from/to parameters.
          
          const formatIso = (date: Date) => date.toISOString().split('.')[0];
          
          for (let i = 0; i < effectiveDays; i++) {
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
              }
            } catch (error) {
              console.error(`[TradeStore] syncExecutions: activity ${from}..${to} failed, skipping chunk:`, error);
            }
          }

          if (allActivities.length === 0) return;
          if (generation !== tradeGeneration) return; // stale: env/account changed mid-flight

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
        const { watchdogTimers } = get();
        if (watchdogTimers[dealReference]) {
          clearTimeout(watchdogTimers[dealReference]);
        }

        const generation = tradeGeneration;
        const timer = setTimeout(async () => {
          const currentOrder = get().pendingOrders[dealReference];
          if (currentOrder && currentOrder.status === 'PENDING') {
            try {
              const confirmation = await tradeApi.getConfirmation(dealReference);
              // A late answer for a previous environment/account must not be buffered here.
              if (generation !== tradeGeneration) return;
              if (confirmation) {
                get().handleConfirmation({ ...confirmation, dealReference: confirmation.dealReference || dealReference });
              }
            } catch (error) {
              console.error(`[Watchdog] Polling failed for ${dealReference}:`, error);
            }
          }
          
          set(state => {
            const newTimers = { ...state.watchdogTimers };
            delete newTimers[dealReference];
            return { watchdogTimers: newTimers };
          });
        }, WATCHDOG_DELAY);

        set(state => ({
          watchdogTimers: {
            ...state.watchdogTimers,
            [dealReference]: timer
          }
        }));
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
        } else {
          console.log('[DEBUG-PAYLOAD] Raw confirmation payload received:', JSON.stringify(rawPayload, null, 2));
        }

        // Normalize Capital.com payload (dealStatus/level/affectedDeals, friendly rejection reasons)
        const payload = normalizeConfirmation(rawPayload);
        console.log('[DEBUG-PAYLOAD] Normalized payload:', JSON.stringify(payload, null, 2));

        const { dealReference } = payload;
        if (!dealReference) {
          console.warn('[TradeStore] Confirmation without dealReference ignored');
          return;
        }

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
