import { toast } from 'sonner';
import { tradeApi, type WorkingOrderUpdateParams } from '../../services/trade';
import { isUnconfirmed } from '../../services/tradeError';
import type { Order } from '../../types/trade';
import { validateWorkingOrder } from '../orderConfirmation';
import { conclude, sentence, type ActionOutcome, type TradeActionOptions, type TradeActionReport } from '../tradeActions';
import { usePriceStore } from '../usePriceStore';
import { isDealNotFoundError, withOperation, SESSION_CHANGED, errorText, orderLabel, confirmDeal, reread } from './shared';
import { type TradeGet, type TradeSet, tradeGeneration } from './state';

/** Moving a working (limit / stop) order. */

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

export const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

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

export async function moveWorkingOrder(get: TradeGet, set: TradeSet, workingOrderId: string, level: number, options?: TradeActionOptions): Promise<TradeActionReport> {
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
