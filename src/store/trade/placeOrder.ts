import { isOutcomeUnknownError } from '../../services/client';
import { tradeApi, type MarketOrderParams, type LimitOrderParams } from '../../services/trade';
import type { Order } from '../../types/trade';
import { dailyLossProblem } from '../dailyLossGuard';
import { findBufferedConfirmation, isWorkingOrderType, validateWorkingOrder } from '../orderConfirmation';
import { usePriceStore } from '../usePriceStore';
import { OrderOutcomeUnknownError, type TradeState, type TradeGet, type TradeSet, tradeGeneration } from './state';

/** Sending a new order, and finding out what happened when the broker did not answer. */

const UNKNOWN_OUTCOME_RECHECK_DELAY = 5000; // second reconcile pass after an unknown order outcome

/** Second reconcile passes scheduled after unknown order outcomes (cancelled by resetTradeState). */
const unknownOutcomeTimers = new Set<ReturnType<typeof setTimeout>>();

export function clearUnknownOutcomeChecks(): void {
  unknownOutcomeTimers.forEach(timer => clearTimeout(timer));
  unknownOutcomeTimers.clear();
}

export const placeOrderActions = (set: TradeSet, get: TradeGet): Pick<TradeState, 'placeOrder' | 'reconcileUnknownOrder'> => ({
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
});
