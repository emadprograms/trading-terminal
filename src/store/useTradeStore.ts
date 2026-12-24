import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { resetDealTracker } from './dealTracker';
import { preHandled } from './tradeActions';
import { pruneTerminalOrders, isConfirmableDealReference, resetTradeSyncState } from './tradeSync';
import { amendmentTails, amendLevel, stopToBreakeven, stopToBreakevenSymbol } from './trade/amendLevels';
import { cancelSingle, cancelMany } from './trade/cancelOrders';
import { closeSingle, closeMany, partialCloseActions } from './trade/closePositions';
import { confirmationActions } from './trade/confirmations';
import { flattenEverything } from './trade/flattenEverything';
import { moveWorkingOrder } from './trade/moveOrder';
import { clearUnknownOutcomeChecks, placeOrderActions } from './trade/placeOrder';
import { type TradeState, nextTradeGeneration } from './trade/state';
import { syncActions } from './trade/sync';

/**
 * The trade store: positions, orders and fills of the active account, and every action on them.
 *
 * The state and the simple setters live here. The actions are in ./trade, one file per kind:
 * placeOrder, confirmations, closePositions, cancelOrders, flattenEverything, amendLevels,
 * moveOrder and sync. What they share is in shared.ts, the types in state.ts.
 */

// Sync-integrity API (see ./tradeSync).
export {
  markRecentlyClosed, isRecentlyClosed, clearRecentlyClosed,
  RECENTLY_CLOSED_TTL_MS, MAX_TERMINAL_ORDERS, TERMINAL_ORDER_TTL_MS,
} from './tradeSync';

export { TradeActionError, type TradeActionOptions, type TradeActionReport } from './tradeActions';
export { OrderOutcomeUnknownError } from './trade/state';
export { ORDER_CONFIRM_POLL_DELAYS } from './trade/confirmations';
export { FLATTEN_CHECK_DELAYS } from './trade/flattenEverything';
export { breakevenProblem, stopAtBreakeven } from '../lib/autoBreakeven';
export { MOVE_ORDER_CHECK_DELAYS, workingOrderMoveParams } from './trade/moveOrder';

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

      ...placeOrderActions(set, get),

      flattenPosition: (dealId, options) => preHandled(closeSingle(get, set, dealId, options)),

      flattenSymbol: (epic, options) => preHandled(
        closeMany(get, set, `flattenSymbol_${epic}`, get().positions.filter(p => p.epic === epic), options)),

      ...partialCloseActions(set, get),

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

      ...syncActions(set, get),


      ...confirmationActions(set, get),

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
        nextTradeGeneration();
        Object.values(get().watchdogTimers).forEach(timer => clearTimeout(timer));
        clearUnknownOutcomeChecks();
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
