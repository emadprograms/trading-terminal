import { tradeApi } from '../../services/trade';
import type { Order, Position } from '../../types/trade';
import { isLiveWorkingOrder } from '../orderConfirmation';
import { conclude, type ActionOutcome, type LegResult, type TradeActionOptions, type TradeActionReport } from '../tradeActions';
import { mapRawPosition, mapRawWorkingOrder } from '../tradeSync';
import { type CancelResult, cancelLeg } from './cancelOrders';
import { closeLeg } from './closePositions';
import { wait } from './moveOrder';
import { withOperation, SESSION_CHANGED, positionLabel, orderLabel, reread } from './shared';
import { type TradeGet, type TradeSet, tradeGeneration } from './state';

/** Flatten everything: close every position, cancel every resting order, then check with the broker. */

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

export async function flattenEverything(get: TradeGet, set: TradeSet, options?: TradeActionOptions): Promise<TradeActionReport> {
  const lockKey = 'flattenEverything';
  if (get().executingOperations.has(lockKey)) {
    return conclude({ status: 'NOTHING', message: 'Flatten everything is already running.' }, options);
  }
  return conclude(await withOperation(set, lockKey, () => runFlattenEverything(get, set)), options);
}
