/**
 * Trade types for the Order Execution Layer.
 * Based on Capital.com API specifications.
 */

export type OrderType = 'MARKET' | 'LIMIT' | 'STOP';
export type OrderDirection = 'BUY' | 'SELL';
/**
 * PENDING  - submitted, awaiting the broker confirmation
 * WORKING  - LIMIT/STOP accepted by the broker and resting (NOT filled)
 * ACCEPTED - MARKET order accepted (filled)
 */
export type OrderStatus = 'PENDING' | 'WORKING' | 'ACCEPTED' | 'REJECTED' | 'CANCELLED';

/**
 * Represents a working or pending order.
 * These are orders that have been placed but not necessarily filled yet.
 */
export interface Order {
  dealReference: string;
  epic: string;
  size: number;
  level?: number; // Required for LIMIT and STOP orders
  type: OrderType;
  direction: OrderDirection;
  status: OrderStatus;
  timestamp: number;
  dealId?: string; // Filled when status becomes ACCEPTED
  workingOrderId?: string; // Filled when status becomes ACCEPTED for LIMIT/STOP orders
  guaranteedStop?: boolean; // Required for UI-02
  stopLevel?: number; // Stop loss price level
  stopDistance?: number; // Added for precision risk parameters
  bid?: number; // Bid price for slippage tracking
  ofr?: number; // Offer/Ask price for slippage tracking
  reason?: string; // Rejection reason if status is REJECTED
}

/**
 * Represents an active open trade (a filled order).
 */
export interface Position {
  dealId: string;
  epic: string;
  size: number;
  entryPrice: number;
  direction: OrderDirection;
  timestamp: number;
  guaranteedStop?: boolean; // Tracked for risk visibility
  stopDistance?: number; // Tracked for risk visibility
  stopLevel?: number; // Stop loss price level
  profitLevel?: number; // Take profit price level
  unrealizedPnL?: number;
  currentPrice?: number;
}

/**
 * The payload received from /confirms/{dealReference} or WebSocket stream.
 * This is used to transition an Order to a Position or mark it as REJECTED.
 */
export interface TradeConfirmation {
  dealReference: string;
  status: OrderStatus;
  dealId?: string;
  workingOrderId?: string;
  epic: string;
  size: number;
  entryPrice?: number;
  stopLevel?: number; // Added for stop loss visibility
  timestamp: number;
  reason?: string;
  direction?: OrderDirection;
  /** Positions touched by the deal (Capital.com), e.g. OPENED / PARTIALLY_CLOSED / FULLY_CLOSED */
  affectedDeals?: { dealId: string; status?: string }[];
  /** Capital.com position-level `status` (OPEN / CLOSED / ...) when `dealStatus` carries ACCEPTED/REJECTED */
  positionStatus?: string;
  /** Local time the confirmation was received (set when buffered) */
  receivedAt?: number;
}

/**
 * Represents a historical execution (entry or exit of a position).
 * Used for drawing execution markers on the chart.
 */
export interface Execution {
  id: string; // unique identifier (e.g., dealId + timestamp)
  dealId: string;
  epic: string;
  size: number;
  price: number;
  direction: OrderDirection; // BUY or SELL
  timestamp: number;
  action: 'ENTRY' | 'EXIT';
  openPrice?: number;
  /** The stop loss the fill carried, when the broker's history gives it. */
  stopLevel?: number;
  /**
   * 'history' = derived from broker activity history (authoritative).
   * Anything else (undefined/'local') = recorded locally, e.g. on a confirmed close;
   * syncExecutions replaces it with the matching history record once that arrives.
   */
  source?: 'history' | 'local';
  /** The history records this fill was reported by (see mergeExecutions). */
  reports?: { id: string; status: string }[];
}
