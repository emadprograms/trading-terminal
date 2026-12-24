import type { MarketOrderParams, LimitOrderParams } from '../../services/trade';
import type { Order, Position, OrderStatus, TradeConfirmation, Execution } from '../../types/trade';
import type { TradeActionOptions, TradeActionReport } from '../tradeActions';

/** The shape of the trade store, and the generation that every async action checks. */

/** Thrown by placeOrder when the broker may or may not have executed the order (timeout / network). */
export class OrderOutcomeUnknownError extends Error {
  readonly outcome = 'UNKNOWN' as const;
  constructor(readonly originalError?: unknown, message = 'Order status unknown, reconciling…') {
    super(message);
    this.name = 'OrderOutcomeUnknownError';
  }
}

export interface TradeState {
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

export type TradeGet = () => TradeState;
export type TradeSet = (partial: Partial<TradeState> | ((state: TradeState) => Partial<TradeState>)) => void;

/**
 * Bumped by resetTradeState(). Async syncs capture it when they start and drop
 * their result if it changed, so a response for the previous environment/account
 * can never land in the new one's view.
 */
export let tradeGeneration = 0;
export const nextTradeGeneration = (): void => { tradeGeneration++; };

export const SIZE_EPSILON = 0.0001;
