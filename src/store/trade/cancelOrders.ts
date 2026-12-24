import { toast } from 'sonner';
import { tradeApi } from '../../services/trade';
import { isUnconfirmed } from '../../services/tradeError';
import type { Order } from '../../types/trade';
import type { SettledDeal } from '../dealTracker';
import { isLiveWorkingOrder } from '../orderConfirmation';
import { CANCEL_WORDING, batchOutcome, conclude, sentence, type ActionOutcome, type LegResult, type TradeActionOptions, type TradeActionReport } from '../tradeActions';
import { markRecentlyClosed, unmarkRecentlyClosed, mapRawWorkingOrder } from '../tradeSync';
import { isDealNotFoundError, withOperation, type Leg, runBatch, SESSION_CHANGED, errorText, failureStatus, orderLabel, confirmDeal, reread } from './shared';
import { type TradeGet, type TradeSet, tradeGeneration } from './state';

/** Cancelling resting orders. */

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

export interface CancelResult extends LegResult {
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
export function cancelLeg(get: TradeGet, set: TradeSet, target: CancelTarget): Leg<CancelResult> {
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

export async function cancelSingle(get: TradeGet, set: TradeSet, workingOrderId: string, options?: TradeActionOptions): Promise<TradeActionReport> {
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

export async function cancelMany(get: TradeGet, set: TradeSet, options?: TradeActionOptions) {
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
