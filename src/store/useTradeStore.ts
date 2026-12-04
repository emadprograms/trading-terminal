import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { toast } from 'sonner';
import { Order, Position, OrderStatus, TradeConfirmation, Execution } from '../types/trade';
import { tradeApi, MarketOrderParams, LimitOrderParams } from '../services/trade';

interface TradeState {
  pendingOrders: Record<string, Order>;
  positions: Position[];
  confirmationBuffer: Record<string, TradeConfirmation>;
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
  addPosition: (position: Position) => void;
  removePosition: (dealId: string) => void;
  clearOrders: () => void;
  clearPositions: () => void;
  clearBuffer: () => void;
  startWatchdog: (dealReference: string) => void;

  placeOrder: (params: (MarketOrderParams | LimitOrderParams) & { bid?: number, ofr?: number, level?: number }) => Promise<string>;
  flattenPosition: (dealId: string) => Promise<void>;
  flattenSymbol: (epic: string) => Promise<void>;
  flattenHalfSymbol: (epic: string) => Promise<void>;
  closeClosestPosition: (epic: string) => Promise<void>;
  flattenAll: () => Promise<void>;
  cancelWorkingOrder: (workingOrderId: string) => Promise<void>;
  updatePositionStopLoss: (dealId: string, stopLevel: number) => Promise<void>;
  updatePositionTakeProfit: (dealId: string, profitLevel: number) => Promise<void>;
  cancelAllWorkingOrders: () => Promise<void>;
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
const SLIPPAGE_LIMIT = 0.005; // 0.5%
const BATCH_THROTTLE = 100; // 100ms between calls
const SIZE_EPSILON = 0.0001;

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

const isGhostCloseError = (error: any): boolean =>
  !!error?.message && (error.message.includes('404') || error.message.toLowerCase().includes('not found'));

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

/**
 * Close a single deal with per-deal claim and local bookkeeping.
 * - Returns 'skipped' (and sends nothing) if another close action already owns this dealId.
 * - On success removes the position locally and records an EXIT marker.
 * - On failure releases the claim (clearing confirmed ghosts locally) and rethrows.
 * Pass `alreadyClaimed` when the caller claimed the deal itself (e.g. flattenHalfSymbol).
 */
async function closeDealTracked(
  get: TradeGet,
  set: TradeSet,
  dealId: string,
  position: Position | undefined,
  alreadyClaimed = false
): Promise<'closed' | 'skipped'> {
  if (!alreadyClaimed && !claimDealsForClose(get, set, [dealId])) {
    console.warn(`[TradeStore] ${dealId} is already being closed by another action; skipping duplicate close`);
    return 'skipped';
  }

  let removeLocally = false;
  try {
    const result: any = await tradeApi.flattenPosition(dealId, position);
    removeLocally = true;
    // If the broker reported it as already closed we don't know the real exit price;
    // syncExecutions supplies the authoritative EXIT marker.
    if (position && !result?.alreadyClosed) {
      try {
        await recordExitExecution(get, position);
      } catch (markerError) {
        console.error(`[TradeStore] Failed to record EXIT marker for ${dealId}:`, markerError);
      }
    }
    return 'closed';
  } catch (error) {
    // A ghost position (already closed at the broker) is cleared locally.
    removeLocally = isGhostCloseError(error);
    throw error;
  } finally {
    set(state => {
      const next = new Set(state.closingDealIds);
      next.delete(dealId);
      return removeLocally
        ? { closingDealIds: next, positions: state.positions.filter(p => p.dealId !== dealId) }
        : { closingDealIds: next };
    });
  }
}

export const useTradeStore = create<TradeState>()(
  persist(
    (set, get) => ({
      pendingOrders: {},
      positions: [],
      confirmationBuffer: {},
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
        set(state => {
          const ops = new Set(state.executingOperations);
          ops.add(lockKey);
          return { executingOperations: ops };
        });
        try {
          const { bid, ofr, type, ...apiParams } = params;
          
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

          let dealReference: string;
          const orderType = type || 'MARKET';

          console.log(`[Surgical-Verify] Routing order type ${orderType} to ${orderType === 'LIMIT' || orderType === 'STOP' ? 'workingorders' : 'positions'}`);

          if (orderType === 'LIMIT' || orderType === 'STOP') {
            const priceStore = (await import('./usePriceStore')).usePriceStore;
            const currentPriceObj = priceStore.getState().prices[params.epic];
            const currentAsk = ofr || currentPriceObj?.ask || 0;
            const currentBid = bid || currentPriceObj?.bid || 0;
            const requestedLevel = (params as LimitOrderParams).level;

            // Auto-correct order type based on standard financial rules:
            // BUY below price = LIMIT, BUY above price = STOP
            // SELL above price = LIMIT, SELL below price = STOP
            let correctedType = orderType;
            if (params.direction === 'BUY') {
                correctedType = requestedLevel > currentAsk ? 'STOP' : 'LIMIT';
            } else {
                // SELL
                correctedType = requestedLevel < currentBid ? 'STOP' : 'LIMIT';
            }

            finalParams.type = correctedType;
            finalParams.level = requestedLevel;
            dealReference = await tradeApi.placeLimitOrder(finalParams as LimitOrderParams);
          } else {
            console.warn('[PlaceOrder-Debug] FINAL market order payload:', JSON.stringify(finalParams));
            dealReference = await tradeApi.placeMarketOrder(finalParams as MarketOrderParams);
          }
          
          get().addPendingOrder(dealReference, {
            dealReference,
            epic: params.epic,
            size: params.size,
            type: finalParams.type || orderType,
            direction: params.direction,
            status: 'PENDING',
            level: orderType === 'MARKET' ? (params.direction === 'BUY' ? ofr : bid) : (params as LimitOrderParams).level,
            timestamp: Date.now(),
            guaranteedStop: finalParams.guaranteedStop,
            stopLevel: finalParams.stopLevel,
            stopDistance: params.stopDistance,
            bid,
            ofr
          });

          // Sync positions after a short delay to get the real data from Capital.com
          // (including the stopLevel that the confirmation response doesn't include)
          setTimeout(() => {
            get().syncPositions();
          }, 3000);

          return dealReference;
        } catch (error) {
          throw error;
        } finally {
          set(state => {
            const ops = new Set(state.executingOperations);
            ops.delete(`placeOrder_${params.epic}`);
            return { executingOperations: ops };
          });
        }
      },

      flattenPosition: async (dealId) => {
        const position = get().positions.find(p => p.dealId === dealId);

        const lockKey = `flattenPos_${dealId}`;
        if (get().executingOperations.has(lockKey)) return;
        if (get().closingDealIds.has(dealId)) {
          console.warn(`[TradeStore] flattenPosition: ${dealId} is already being closed; ignoring duplicate request`);
          return;
        }

        set(state => {
          const ops = new Set(state.executingOperations);
          ops.add(lockKey);
          return { executingOperations: ops };
        });

        try {
          const outcome = await closeDealTracked(get, set, dealId, position);
          if (outcome === 'closed') toast.success('Position closed');
        } catch (error: any) {
          console.error(`Failed to close position ${dealId}:`, error);
          // If it's a 404, it means the position is already closed (ghost position)
          if (isGhostCloseError(error)) {
              toast.success('Ghost position cleared');
          } else {
              toast.error(`Failed to close: ${error.message || 'Unknown error'}`);
          }
        } finally {
          set(state => {
            const ops = new Set(state.executingOperations);
            ops.delete(lockKey);
            return { executingOperations: ops };
          });
        }
      },

      flattenSymbol: async (epic) => {
        const symbolPositions = get().positions.filter(p => p.epic === epic);
        if (symbolPositions.length === 0) return;

        const lockKey = `flattenSymbol_${epic}`;
        if (get().executingOperations.has(lockKey)) return;

        set(state => {
          const ops = new Set(state.executingOperations);
          ops.add(lockKey);
          return { executingOperations: ops };
        });
        try {
          for (const pos of symbolPositions) {
            // Leg already closed/removed by another action since our snapshot.
            if (!get().positions.some(p => p.dealId === pos.dealId)) continue;

            try {
              const outcome = await closeDealTracked(get, set, pos.dealId, pos);
              if (outcome === 'skipped') continue;
            } catch (error: any) {
              console.error(`Failed to close position ${pos.dealId}:`, error);
            }

            // Throttle
            await new Promise(resolve => setTimeout(resolve, BATCH_THROTTLE));
          }
        } finally {
          set(state => {
            const ops = new Set(state.executingOperations);
            ops.delete(lockKey);
            return { executingOperations: ops };
          });
        }
      },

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
            await get().flattenSymbol(epic);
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

                await closeDealTracked(get, set, pos.dealId, pos, true);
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
            toast.error(`Failed to halve position: ${error.message || 'Unknown error'}`);
        } finally {
          releaseDealClaims(set, claimedIds);
          set(state => {
            const ops = new Set(state.executingOperations);
            ops.delete(lockKey);
            return { executingOperations: ops };
          });
        }

        if (fallbackToFullFlatten) {
          // Runs after our claims are released so flattenSymbol can close the remaining legs.
          toast.info('Half size rejected by broker. Closing full position instead.');
          await get().flattenSymbol(epic); // Flatten all legs for this symbol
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

        await get().flattenPosition(worstPos.dealId);
      },

      flattenAll: async () => {
        const positions = get().positions;
        if (positions.length === 0) return;

        const lockKey = `flattenAll`;
        if (get().executingOperations.has(lockKey)) return;

        set(state => {
          const ops = new Set(state.executingOperations);
          ops.add(lockKey);
          return { executingOperations: ops };
        });
        try {
          for (const pos of positions) {
            // Leg already closed/removed by another action since our snapshot.
            if (!get().positions.some(p => p.dealId === pos.dealId)) continue;

            try {
              const outcome = await closeDealTracked(get, set, pos.dealId, pos);
              if (outcome === 'skipped') continue;
            } catch (error: any) {
              console.error(`Failed to close position ${pos.dealId}:`, error);
            }

            // Throttle
            await new Promise(resolve => setTimeout(resolve, BATCH_THROTTLE));
          }
        } finally {
          set(state => {
            const ops = new Set(state.executingOperations);
            ops.delete(lockKey);
            return { executingOperations: ops };
          });
        }
      },

      updatePositionStopLoss: async (dealId, stopLevel) => {
        const { positions } = get();
        const position = positions.find(p => p.dealId === dealId);
        if (!position) return;

        const lockKey = `updateSL_${dealId}`;
        if (get().executingOperations.has(lockKey)) return;
        set(state => {
          const ops = new Set(state.executingOperations);
          ops.add(lockKey);
          return { executingOperations: ops };
        });
        try {
          // Format stopLevel to prevent API errors. Use null to clear it.
          const formattedStopLevel = stopLevel === 0 ? null : parseFloat(stopLevel.toFixed(5));
          
          // Do NOT send guaranteedStop: false — Capital.com rejects it with 403
          // on instruments that don't support guaranteed stops
          const params: Record<string, any> = { 
             stopLevel: formattedStopLevel,
          };
          // Also send the current profitLevel to avoid it being cleared
          if (position.profitLevel) {
            params.profitLevel = position.profitLevel;
          }

          console.log(`[TradeStore] Updating SL for ${dealId}:`, JSON.stringify(params));
          await tradeApi.updatePosition(dealId, params);
          
          // Optimistically update the UI
          set(state => {
            const ops = new Set(state.executingOperations);
            ops.delete(lockKey);
            return {
              positions: state.positions.map(p => 
                p.dealId === dealId ? { ...p, stopLevel: stopLevel === 0 ? undefined : formattedStopLevel as number } : p
              ),
              executingOperations: ops
            };
          });
          
          toast.success('Stop Loss updated');
        } catch (error: any) {
          console.error(`Failed to update position SL ${dealId}:`, error);
          set(state => {
            const ops = new Set(state.executingOperations);
            ops.delete(lockKey);
            return { executingOperations: ops };
          });
          toast.error(`Failed: ${error.message || 'Unknown error'}`);
        }
      },

      updatePositionTakeProfit: async (dealId, profitLevel) => {
        const { positions } = get();
        const position = positions.find(p => p.dealId === dealId);
        if (!position) return;

        const lockKey = `updateTP_${dealId}`;
        if (get().executingOperations.has(lockKey)) return;
        set(state => {
          const ops = new Set(state.executingOperations);
          ops.add(lockKey);
          return { executingOperations: ops };
        });
        try {
          // Format profitLevel to prevent API errors. Use null to clear it.
          const formattedProfitLevel = profitLevel === 0 ? null : parseFloat(profitLevel.toFixed(5));
          
          // Do NOT send guaranteedStop: false — Capital.com rejects it with 403
          const params: Record<string, any> = { 
             profitLevel: formattedProfitLevel,
          };
          // Also send the current stopLevel to avoid it being cleared
          if (position.stopLevel) {
            params.stopLevel = position.stopLevel;
          }

          console.log(`[TradeStore] Updating TP for ${dealId}:`, JSON.stringify(params));
          await tradeApi.updatePosition(dealId, params);
          
          // Optimistically update the UI
          set(state => {
            const ops = new Set(state.executingOperations);
            ops.delete(lockKey);
            return {
              positions: state.positions.map(p => 
                p.dealId === dealId ? { ...p, profitLevel: profitLevel === 0 ? undefined : formattedProfitLevel as number } : p
              ),
              executingOperations: ops
            };
          });
          
          toast.success('Take Profit updated');
        } catch (error: any) {
          console.error(`Failed to update position TP ${dealId}:`, error);
          set(state => {
            const ops = new Set(state.executingOperations);
            ops.delete(lockKey);
            return { executingOperations: ops };
          });
          toast.error(`Failed: ${error.message || 'Unknown error'}`);
        }
      },

      cancelWorkingOrder: async (workingOrderId) => {
        // Handle attached SL/TP pseudo-orders
        if (workingOrderId.endsWith('_SL')) {
            const dealId = workingOrderId.replace('_SL', '');
            await get().updatePositionStopLoss(dealId, 0);
            return;
        }
        if (workingOrderId.endsWith('_TP')) {
            const dealId = workingOrderId.replace('_TP', '');
            await get().updatePositionTakeProfit(dealId, 0);
            return;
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
                const newOrders = { ...state.pendingOrders };
                delete newOrders[order.dealReference];
                return { pendingOrders: newOrders };
            });
            return;
        }

        const lockKey = `cancel_${workingOrderId}`;
        if (get().executingOperations.has(lockKey)) return;

        set(state => {
          const ops = new Set(state.executingOperations);
          ops.add(lockKey);
          return { executingOperations: ops };
        });
        try {
          const apiOrderId = order?.workingOrderId || order?.dealId || workingOrderId;
          await tradeApi.cancelWorkingOrder(apiOrderId);
          
          // Successfully cancelled! Remove it locally.
          set(state => {
            const newOrders = { ...state.pendingOrders };
            if (order) {
                delete newOrders[order.dealReference];
            } else {
                delete newOrders[workingOrderId];
            }
            const ops = new Set(state.executingOperations);
            ops.delete(lockKey);
            return { pendingOrders: newOrders, executingOperations: ops };
          });
        } catch (error) {
          console.error(`Failed to cancel working order ${workingOrderId}:`, error);
          set(state => {
            const ops = new Set(state.executingOperations);
            ops.delete(lockKey);
            return { executingOperations: ops };
          });
          toast.error(`Failed to cancel order`);
        }
      },

      cancelAllWorkingOrders: async () => {
        const { pendingOrders } = get();
        const workingOrders = Object.values(pendingOrders).filter(o => o.status === 'PENDING' && (o.type === 'LIMIT' || o.type === 'STOP'));
        
        if (workingOrders.length === 0) return;

        const lockKey = `cancelAll`;
        if (get().executingOperations.has(lockKey)) return;

        set(state => {
          const ops = new Set(state.executingOperations);
          ops.add(lockKey);
          return { executingOperations: ops };
        });
        try {
          for (const order of workingOrders) {
            const id = order.workingOrderId || order.dealId || order.dealReference;
            try {
              await tradeApi.cancelWorkingOrder(id);
            } catch (e) {
              console.error(`Failed to cancel order ${id}:`, e);
            }
            await new Promise(resolve => setTimeout(resolve, BATCH_THROTTLE));
          }
        } finally {
          set(state => {
            const ops = new Set(state.executingOperations);
            ops.delete(lockKey);
            return { executingOperations: ops };
          });
        }
      },

      syncPositions: async () => {
        const generation = tradeGeneration;
        try {
          const rawPositions = await tradeApi.fetchPositions();
          const rawOrders = await tradeApi.fetchWorkingOrders();

          const mappedPositions: Position[] = rawPositions.map(raw => {
            const p = raw.position || raw;
            const m = raw.market || raw;
              const rawDate = p.createdDate || p.timestamp;
              let timestamp = Date.now();
              if (rawDate) {
                const dateStr = String(rawDate);
                timestamp = new Date(dateStr.includes('T') && !dateStr.endsWith('Z') ? `${dateStr}Z` : dateStr).getTime();
              }
              
            return {
              dealId: p.dealId,
              epic: m.epic || p.epic,
              size: p.size,
              direction: p.direction,
              entryPrice: p.level || p.entryPrice || 0,
              stopLevel: p.stopLevel,
              profitLevel: p.profitLevel,
              timestamp,
            };
          });

          const state = get();
          const updatedPending = { ...state.pendingOrders };

          rawOrders.forEach(raw => {
            const data = raw.workingOrderData || raw;
            const m = raw.marketData || raw.market || raw;
            const dealRef = data.dealReference || data.dealId;
            
            if (updatedPending[dealRef]) {
              // Update optimistic order with real dealId
              updatedPending[dealRef] = {
                ...updatedPending[dealRef],
                dealId: data.dealId,
                workingOrderId: data.dealId,
                size: updatedPending[dealRef].size || data.size || data.orderSize || 0
              };
            } else {
              const rawDate = data.createdDate || data.timestamp;
              let timestamp = Date.now();
              if (rawDate) {
                const dateStr = String(rawDate);
                timestamp = new Date(dateStr.includes('T') && !dateStr.endsWith('Z') ? `${dateStr}Z` : dateStr).getTime();
              }

              updatedPending[dealRef] = {
                dealReference: dealRef,
                dealId: data.dealId,
                workingOrderId: data.dealId,
                epic: m.epic || data.epic,
                size: data.size || data.orderSize || 0,
                level: data.level || data.orderLevel,
                type: data.type || 'LIMIT',
                direction: data.direction,
                status: 'PENDING',
                timestamp,
              };
            }
          });

          // Cleanup stale pending orders (older than 5s) that are no longer returned by the API
          const now = Date.now();
          Object.values(updatedPending).forEach(o => {
            if (o.status === 'PENDING') {
              const isStillInApi = rawOrders.some(raw => {
                 const data = raw.workingOrderData || raw;
                 return (data.dealReference === o.dealReference) || (data.dealId && data.dealId === o.dealId);
              });
              if (!isStillInApi && (now - o.timestamp > 5000)) {
                 delete updatedPending[o.dealReference];
              }
            }
          });
          
          const newExecutions: Execution[] = [];
          const priceStore = (await import('./usePriceStore')).usePriceStore;

          // NOTE: ENTRY execution creation has been intentionally removed from syncPositions.
          // syncExecutions() is the SINGLE source of truth for historical execution markers.
          // This prevents duplicate markers caused by different ID formats between the two paths.

          // Detect closed positions (EXIT) — real-time signal, kept here for immediate feedback
          state.positions.forEach(p => {
            const stillExists = mappedPositions.some(newPos => newPos.dealId === p.dealId);
            if (!stillExists) {
              const execExists = state.executions.some(e => e.dealId === p.dealId && e.action === 'EXIT');
              if (!execExists) {
                const currentPriceObj = priceStore.getState().prices[p.epic];
                const exitPrice = currentPriceObj 
                    ? (p.direction === 'BUY' ? currentPriceObj.bid : currentPriceObj.ask) 
                    : p.entryPrice;

                newExecutions.push({
                  id: `${p.dealId}_EXIT_${Date.now()}`,
                  dealId: p.dealId,
                  epic: p.epic,
                  size: p.size,
                  price: exitPrice,
                  direction: p.direction === 'BUY' ? 'SELL' : 'BUY',
                  timestamp: Date.now(),
                  action: 'EXIT'
                });
              }
            }
          });

          if (generation !== tradeGeneration) return; // stale: env/account changed mid-flight
          set(state => ({
            positions: mappedPositions,
            executions: newExecutions.length > 0 ? [...state.executions, ...newExecutions] : state.executions,
            pendingOrders: updatedPending
          }));
          
        } catch (error) {
          console.error('[TradeStore] Failed to sync positions:', error);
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
            
            const chunk = await tradeApi.fetchActivityHistoryRange(formatIso(fromDate), formatIso(toDate));
            if (Array.isArray(chunk)) {
              allActivities.push(...chunk);
            }
          }

          const mapped: Execution[] = allActivities
            .filter(a => {
              const isValidType = a.type === 'POSITION';
              const isFilledStatus = ['ACCEPTED', 'EXECUTED', 'FILLED', 'OPENED', 'CLOSED'].includes(a.status);
              return isValidType && isFilledStatus && a.details && (a.details.level || a.details.openPrice);
            })
            .map(a => {
              const d = a.details;
              const rawDate = a.dateUTC || a.date;
              let timestamp = Date.now();
              if (rawDate) {
                const dateStr = rawDate.endsWith('Z') ? rawDate : `${rawDate}Z`;
                timestamp = new Date(dateStr).getTime();
              }
              return {
                id: `${a.dealId}_${d.direction}_${timestamp}`,
                dealId: a.dealId,
                epic: a.epic || '',
                size: Math.abs(d.size || 0),
                price: d.level || d.openPrice || 0,
                direction: d.direction,
                timestamp,
                action: d.openPrice ? 'EXIT' : 'ENTRY',
                openPrice: d.openPrice
              };
            });

          if (generation !== tradeGeneration) return; // stale: env/account changed mid-flight
          set(state => {
            // Dedup by dealId+action (not by id) to collapse entries from different code paths
            // that may have different ID formats. syncExecutions data wins over stale entries.
            const dedupMap = new Map<string, Execution>();
            // First, add existing executions (from localStorage or other paths)
            state.executions.forEach(e => {
              const key = `${e.dealId}_${e.action}`;
              dedupMap.set(key, e);
            });
            // Then overwrite with syncExecutions data (authoritative source)
            mapped.forEach(e => {
              const key = `${e.dealId}_${e.action}`;
              dedupMap.set(key, e);
            });
            return { executions: Array.from(dedupMap.values()) };
          });
        } catch (error) {
          console.error('[TradeStore] Failed to sync executions:', error);
        }
      },


      addPendingOrder: (dealReference, order) => {
        set((state) => {
          const buffered = state.confirmationBuffer[dealReference];
          
          if (buffered) {
            const updatedOrder = { 
              ...order, 
              status: buffered.status,
              dealId: buffered.dealId,
              workingOrderId: buffered.workingOrderId,
              reason: buffered.reason
            };

            if (buffered.status === 'ACCEPTED' && buffered.dealId && buffered.entryPrice) {
              setTimeout(() => {
                get().addPosition({
                  dealId: buffered.dealId!,
                  epic: buffered.epic,
                  size: buffered.size,
                  direction: order.direction,
                  entryPrice: buffered.entryPrice!,
                  stopLevel: buffered.stopLevel || order.stopLevel,
                  timestamp: buffered.timestamp,
                });
              }, 0);
            }

            const newBuffer = { ...state.confirmationBuffer };
            delete newBuffer[dealReference];

            return {
              
              pendingOrders: {
                ...state.pendingOrders,
                [dealReference]: updatedOrder,
              },
              confirmationBuffer: newBuffer
            };
          }

          setTimeout(() => {
            get().startWatchdog(dealReference);
          }, 0);

          return {
            pendingOrders: {
              ...state.pendingOrders,
              [dealReference]: { ...order, status: 'PENDING' },
            },
          };
        });
      },

      startWatchdog: (dealReference) => {
        const { watchdogTimers } = get();
        if (watchdogTimers[dealReference]) {
          clearTimeout(watchdogTimers[dealReference]);
        }

        const timer = setTimeout(async () => {
          const currentOrder = get().pendingOrders[dealReference];
          if (currentOrder && currentOrder.status === 'PENDING') {
            try {
              const confirmation = await tradeApi.getConfirmation(dealReference);
              if (confirmation) {
                get().handleConfirmation(confirmation);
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

        let extractedReason = rawPayload.reason || rawPayload.rejectReason || rawPayload.errorCode || rawPayload.developerMessage || rawPayload.message || rawPayload.error;
        
        // Map common Capital.com backend rejection errors to user-friendly messages
        if (extractedReason === 'INVALID_ORDER_QTY') {
          extractedReason = 'Invalid Quantity (instrument limits or fractional sizes not allowed on Demo)';
        } else if (extractedReason === 'RC_INSTRUMENT_CLIENT_MOP') {
          extractedReason = 'Instrument restricted for this account type';
        }

        // Normalize Capital.com payload which might use dealStatus and level
        const payload: TradeConfirmation = {
          ...rawPayload,
          status: rawPayload.dealStatus || rawPayload.status,
          reason: extractedReason,
          entryPrice: rawPayload.level || rawPayload.entryPrice || rawPayload.price,
          stopLevel: rawPayload.stopLevel,
          // Sometimes Capital.com hides the dealId in affectedDeals
          dealId: rawPayload.dealId || (rawPayload.affectedDeals && rawPayload.affectedDeals[0] && rawPayload.affectedDeals[0].dealId)
        };

        console.log('[DEBUG-PAYLOAD] Normalized payload:', JSON.stringify(payload, null, 2));

        const { dealReference, status, dealId, workingOrderId, reason, entryPrice, epic, size, timestamp } = payload;
        
        const { watchdogTimers } = get();
        if (watchdogTimers[dealReference]) {
          clearTimeout(watchdogTimers[dealReference]);
        }

        set((state) => {
          const order = state.pendingOrders[dealReference];
          const newTimers = { ...state.watchdogTimers };
          delete newTimers[dealReference];

          if (!order) {
            const newBuffer = {
              ...state.confirmationBuffer,
              [dealReference]: payload
            };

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

            return { 
              
              confirmationBuffer: newBuffer,
              watchdogTimers: newTimers
            };
          }

          let finalStatus = status;
          let finalReason = reason;

          if (status === 'ACCEPTED' && entryPrice) {
            if (order.type === 'MARKET') {
              const targetPrice = order.direction === 'BUY' ? order.ofr : order.bid;
              if (targetPrice) {
                const slippage = Math.abs(entryPrice - targetPrice) / targetPrice;
                if (slippage > SLIPPAGE_LIMIT) {
                  finalReason = finalReason || `Slippage: ${(slippage * 100).toFixed(2)}%`;
                }
              }
            }

            if (order.stopLevel) {
              const stopDistance = Math.abs(entryPrice - order.stopLevel);
              const stopPercent = stopDistance / entryPrice;
              if (stopPercent < 0.001) {
                finalReason = finalReason || 'SL risk: fill price too close to stop level';
              }
            }
          }

          const updatedOrder = {
            ...order,
            status: finalStatus,
            dealId,
            workingOrderId,
            reason: finalReason
          };

          // Notify user of confirmation outcome
          if (finalStatus === 'REJECTED') {
            toast.error(`Order Rejected: ${finalReason || 'Unknown reason'}`);
            console.error(`[TradeStore] Order ${dealReference} rejected:`, payload);
          } else if (finalStatus === 'ACCEPTED') {
            toast.success(`Order Confirmed: ${order.type} ${order.direction}`);
          }

          if (status === 'ACCEPTED' && dealId && entryPrice) {
            if (order.type === 'MARKET') {
              setTimeout(() => {
                get().addPosition({
                  dealId,
                  epic,
                  size,
                  direction: order.direction,
                  entryPrice,
                  stopLevel: payload.stopLevel || order.stopLevel,
                  timestamp,
                });
              }, 0);
            }
          }

          return {
            
            pendingOrders: {
              ...state.pendingOrders,
              [dealReference]: updatedOrder,
            },
            watchdogTimers: newTimers
          };
        });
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

      clearOrders: () => set({ pendingOrders: {} }),
      clearPositions: () => set({ positions: [] }),
      clearBuffer: () => set({ confirmationBuffer: {} }),

      resetTradeState: () => {
        tradeGeneration++;
        Object.values(get().watchdogTimers).forEach(timer => clearTimeout(timer));
        set({
          pendingOrders: {},
          positions: [],
          confirmationBuffer: {},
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
        pendingOrders: state.pendingOrders,
        positions: state.positions
      }),
      merge: (persistedState: any, currentState) => {
        return {
          ...currentState,
          ...persistedState,
          // Explicitly ignore executions from localStorage to prevent stale/phantom markers
          executions: currentState.executions,
        };
      },
      onRehydrateStorage: () => (state) => {
        if (state) {
          Object.keys(state.pendingOrders).forEach(dealReference => {
            if (state.pendingOrders[dealReference].status === 'PENDING') {
              state.startWatchdog(dealReference);
            }
          });
        }
      }
    }
  )
);
if (typeof window !== 'undefined') (window as any).useTradeStore = useTradeStore;
