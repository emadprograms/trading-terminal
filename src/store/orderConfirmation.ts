import type { Order, OrderDirection, OrderStatus, OrderType, Position, TradeConfirmation } from '../types/trade';

/**
 * Pure order-lifecycle helpers shared by every confirmation entry point
 * (WS before HTTP = buffered, WS after HTTP, watchdog poll). Keeping the
 * decision logic here guarantees both paths apply the same checks.
 */

export const SLIPPAGE_LIMIT = 0.005; // 0.5%
export const SL_RISK_LIMIT = 0.001; // 0.1%

/** affectedDeals / position statuses meaning the deal reduced or closed an existing position */
const REDUCING_STATUSES = new Set(['PARTIALLY_CLOSED', 'FULLY_CLOSED', 'CLOSED', 'DELETED']);

const REJECTION_REASONS: Record<string, string> = {
  INVALID_ORDER_QTY: 'Invalid Quantity (instrument limits or fractional sizes not allowed on Demo)',
  RC_INSTRUMENT_CLIENT_MOP: 'Instrument restricted for this account type',
};

export const isWorkingOrderType = (type?: string): boolean => type === 'LIMIT' || type === 'STOP';

/** A LIMIT/STOP order that is (or may be) resting at the broker: show it, draw it, let it be cancelled. */
export const isLiveWorkingOrder = (order: Pick<Order, 'type' | 'status'>): boolean =>
  isWorkingOrderType(order.type) && (order.status === 'PENDING' || order.status === 'WORKING');

/** Normalize a Capital.com confirmation (REST /confirms or WS) into a TradeConfirmation. */
export function normalizeConfirmation(raw: any): TradeConfirmation {
  let reason = raw.reason || raw.rejectReason || raw.errorCode || raw.developerMessage || raw.message || raw.error;
  if (typeof reason === 'string' && REJECTION_REASONS[reason]) {
    reason = REJECTION_REASONS[reason];
  }

  const affectedDeals = Array.isArray(raw.affectedDeals) ? raw.affectedDeals : undefined;

  return {
    ...raw,
    status: raw.dealStatus || raw.status,
    // When dealStatus carries ACCEPTED/REJECTED, Capital.com's `status` is the position status (OPEN/CLOSED/...)
    positionStatus: raw.dealStatus ? raw.status : raw.positionStatus,
    reason,
    entryPrice: raw.level || raw.entryPrice || raw.price,
    stopLevel: raw.stopLevel,
    // Sometimes Capital.com hides the dealId in affectedDeals
    dealId: raw.dealId || affectedDeals?.[0]?.dealId,
    affectedDeals,
  };
}

/** The deal reduced, closed or deleted something that already existed. */
export function isReducingConfirmation(
  confirmation: Pick<TradeConfirmation, 'affectedDeals' | 'positionStatus'>,
): boolean {
  return (
    (confirmation.affectedDeals ?? []).some(d => !!d.status && REDUCING_STATUSES.has(d.status)) ||
    (!!confirmation.positionStatus && REDUCING_STATUSES.has(confirmation.positionStatus))
  );
}

/** A request that acts on an existing position / working order. */
export type DealActionKind = 'close' | 'cancel' | 'amend';

export type DealVerdict =
  | { verdict: 'ACCEPTED' | 'PARTIAL' | 'INCONCLUSIVE' }
  | { verdict: 'REJECTED'; reason: string };

/** Statuses saying the deal / order is gone, as sent without a dealStatus. */
const REMOVED_STATUSES = new Set(['CLOSED', 'DELETED', 'FULLY_CLOSED', 'CANCELLED']);
/** affectedDeals / position statuses that do not close anything. */
const NOT_CLOSING_STATUSES = new Set(['OPEN', 'OPENED', 'AMENDED']);

/** What a (normalized) confirmation says about a close, cancel or amendment of `dealId`. */
export function evaluateDealAction(kind: DealActionKind, dealId: string, confirmation: TradeConfirmation): DealVerdict {
  const status = String(confirmation.status ?? '');
  const { positionStatus, affectedDeals = [] } = confirmation;
  if (status === 'REJECTED') return { verdict: 'REJECTED', reason: confirmation.reason || 'no reason given' };

  const accepted = status === 'ACCEPTED';
  if (kind === 'amend') return { verdict: accepted ? 'ACCEPTED' : 'INCONCLUSIVE' };

  const own = affectedDeals.filter(d => d.dealId === dealId);
  const affected = (own.length ? own : affectedDeals).map(d => d.status).filter((s): s is string => !!s);
  const statuses = affected.length ? affected : [positionStatus].filter((s): s is string => !!s);

  if (kind === 'cancel') {
    if (!accepted && !REMOVED_STATUSES.has(status)) return { verdict: 'INCONCLUSIVE' };
    // Capital.com answers a cancel under the working order's own dealReference, which already
    // reads ACCEPTED (status OPEN) from the placement. Seen on Demo: the same reference reads
    // status OPEN after placing and DELETED after the cancel. Only a removal proves the cancel.
    if (accepted && statuses.length > 0 && statuses.every(s => NOT_CLOSING_STATUSES.has(s))) return { verdict: 'INCONCLUSIVE' };
    return { verdict: 'ACCEPTED' };
  }

  if (status === 'PARTIALLY_CLOSED' || statuses.includes('PARTIALLY_CLOSED')) return { verdict: 'PARTIAL' };
  if (!accepted && !REMOVED_STATUSES.has(status)) return { verdict: 'INCONCLUSIVE' };
  // Accepted, but it opened or amended something instead of closing (e.g. a counter-order that
  // did not net against the position): that is no proof the position is closed.
  if (accepted && statuses.length > 0 && statuses.every(s => NOT_CLOSING_STATUSES.has(s))) return { verdict: 'INCONCLUSIVE' };
  return { verdict: 'ACCEPTED' };
}

/** Keys under which a processed confirmation is remembered, so duplicates become no-ops. */
export function confirmationKeys(dealReference: string, confirmation: Pick<TradeConfirmation, 'dealId'>): string[] {
  const keys = [`ref:${dealReference}`];
  if (confirmation.dealId) keys.push(`deal:${confirmation.dealId}`);
  return keys;
}

export interface ConfirmationNotice {
  kind: 'success' | 'error' | 'warning';
  message: string;
}

export interface ConfirmationOutcome {
  /** Fields to merge into the pending order */
  orderPatch: Partial<Order> & { status: OrderStatus };
  /** Position to add optimistically (MARKET fills that open a position only) */
  position?: Position;
  /** The broker-side result can't be represented optimistically: ask syncPositions to reconcile */
  reconcile: boolean;
  notices: ConfirmationNotice[];
}

/**
 * Decide what a confirmation means for an order. Single source of truth for:
 * - MARKET vs working order (ACCEPTED LIMIT/STOP = WORKING, never a position)
 * - REJECTED toast
 * - slippage and SL-risk checks
 * - orders that reduce / net against an existing position (no phantom opposite position)
 */
export function evaluateConfirmation(
  order: Order,
  confirmation: TradeConfirmation,
  positions: Position[],
): ConfirmationOutcome {
  const { status, dealId, entryPrice } = confirmation;
  const working = isWorkingOrderType(order.type);

  if (status === 'REJECTED') {
    const reason = confirmation.reason;
    return {
      orderPatch: { status: 'REJECTED', dealId, workingOrderId: confirmation.workingOrderId, reason },
      reconcile: false,
      notices: [{ kind: 'error', message: `Order Rejected: ${reason || 'Unknown reason'}` }],
    };
  }

  if (status !== 'ACCEPTED') {
    // Unknown/other statuses: record them, no side effects
    return {
      orderPatch: { status, dealId, workingOrderId: confirmation.workingOrderId, reason: confirmation.reason },
      reconcile: false,
      notices: [],
    };
  }

  if (working) {
    // For working orders Capital.com echoes the ORDER level, not a fill price.
    const level = entryPrice ?? order.level;
    let reason = confirmation.reason;
    if (level && order.stopLevel && Math.abs(level - order.stopLevel) / level < SL_RISK_LIMIT) {
      reason = reason || 'SL risk: order level too close to stop level';
    }
    const notices: ConfirmationNotice[] = [
      { kind: 'success', message: `Order Working: ${order.type} ${order.direction}${level ? ` @ ${level}` : ''}` },
    ];
    if (reason) notices.push({ kind: 'warning', message: reason });
    return {
      orderPatch: {
        status: 'WORKING',
        dealId,
        workingOrderId: confirmation.workingOrderId || dealId,
        reason,
      },
      reconcile: false,
      notices,
    };
  }

  // MARKET fill
  let reason = confirmation.reason;
  if (entryPrice) {
    const targetPrice = order.direction === 'BUY' ? order.ofr : order.bid;
    if (targetPrice) {
      const slippage = Math.abs(entryPrice - targetPrice) / targetPrice;
      if (slippage > SLIPPAGE_LIMIT) {
        reason = reason || `Slippage: ${(slippage * 100).toFixed(2)}%`;
      }
    }
    if (order.stopLevel) {
      const stopPercent = Math.abs(entryPrice - order.stopLevel) / entryPrice;
      if (stopPercent < SL_RISK_LIMIT) {
        reason = reason || 'SL risk: fill price too close to stop level';
      }
    }
  }

  const epic = confirmation.epic || order.epic;
  const affected = confirmation.affectedDeals ?? [];
  const reducesByPayload = isReducingConfirmation(confirmation);
  // Without affectedDeals we can't tell netting from hedging: if an opposite position exists, let sync decide.
  const mayNetAgainstOpenPosition =
    affected.length === 0 && positions.some(p => p.epic === epic && p.direction !== order.direction);

  let position: Position | undefined;
  let reconcile = false;
  if (reducesByPayload || mayNetAgainstOpenPosition) {
    reconcile = true;
  } else if (dealId && entryPrice) {
    position = {
      dealId,
      epic,
      size: confirmation.size || order.size,
      direction: order.direction,
      entryPrice,
      stopLevel: confirmation.stopLevel || order.stopLevel,
      timestamp: confirmation.timestamp || Date.now(),
    };
  } else {
    // Accepted but without fill details: the position exists at the broker, fetch it.
    reconcile = true;
  }

  const notices: ConfirmationNotice[] = [{ kind: 'success', message: `Order Confirmed: ${order.type} ${order.direction}` }];
  if (reason) notices.push({ kind: 'warning', message: reason });

  return {
    orderPatch: { status: 'ACCEPTED', dealId, workingOrderId: confirmation.workingOrderId, reason },
    position,
    reconcile,
    notices,
  };
}

/**
 * Validate an explicit LIMIT/STOP choice against the live quote. Never flips the type:
 * returns a user-facing error message, or null when the order is consistent.
 *   BUY  LIMIT <= ask < BUY  STOP
 *   SELL STOP  <  bid <= SELL LIMIT
 */
export function validateWorkingOrder(input: {
  epic: string;
  direction: OrderDirection;
  type: OrderType;
  level?: number;
  bid?: number;
  ask?: number;
}): string | null {
  const { epic, direction, type, level, bid, ask } = input;
  if (!level || !(level > 0)) {
    return `Enter a valid price level for the ${direction} ${type} order.`;
  }
  const reference = direction === 'BUY' ? ask : bid;
  if (!reference || !(reference > 0)) {
    return `No live quote for ${epic}: cannot validate the ${direction} ${type} order. Wait for a price and try again.`;
  }

  if (direction === 'BUY' && type === 'LIMIT' && level > reference) {
    return `A BUY LIMIT must be at or below the ask (${reference}); ${level} is above it. Use a BUY STOP to buy above the market.`;
  }
  if (direction === 'BUY' && type === 'STOP' && level <= reference) {
    return `A BUY STOP must be above the ask (${reference}); ${level} is not. Use a BUY LIMIT to buy at or below the market.`;
  }
  if (direction === 'SELL' && type === 'LIMIT' && level < reference) {
    return `A SELL LIMIT must be at or above the bid (${reference}); ${level} is below it. Use a SELL STOP to sell below the market.`;
  }
  if (direction === 'SELL' && type === 'STOP' && level >= reference) {
    return `A SELL STOP must be below the bid (${reference}); ${level} is not. Use a SELL LIMIT to sell at or above the market.`;
  }
  return null;
}

/**
 * After an order POST with an unknown outcome, find the confirmation that the WS may already
 * have delivered (buffered, because the dealReference was never registered). Only an
 * unambiguous match is returned.
 */
export function findBufferedConfirmation(
  buffer: Record<string, TradeConfirmation>,
  order: Pick<Order, 'epic' | 'direction' | 'size'>,
  since: number,
): string | null {
  const matches = Object.entries(buffer).filter(([, c]) => {
    // Closes and cancels also produce unregistered (buffered) confirmations, e.g. the SELL that
    // closes a long. Claiming one would report an order that may never have executed as done.
    if (isReducingConfirmation(c)) return false;
    if (c.epic !== order.epic) return false;
    if ((c.receivedAt ?? 0) < since) return false;
    if (c.direction === undefined && c.size === undefined) return false; // too weak to claim
    if (c.direction !== undefined && c.direction !== order.direction) return false;
    if (c.size !== undefined && Math.abs(Number(c.size) - order.size) > 1e-9) return false;
    return true;
  });
  return matches.length === 1 ? matches[0][0] : null;
}

/**
 * Reconcile locally tracked WORKING orders with the broker's working-order list
 * (called from syncPositions with the raw /workingorders payload):
 * - a WORKING order the broker still lists absorbs the sync-generated copy keyed by its dealId
 *   (prevents duplicate rows / chart lines);
 * - a WORKING order the broker no longer lists (filled or cancelled elsewhere) is dropped after
 *   a short grace period, mirroring the PENDING cleanup rule. Keys in `changedSinceRequest`
 *   (created/confirmed after the snapshot was requested) are never dropped by it.
 * Mutates and returns `pending`.
 */
export function reconcileWorkingOrders(
  pending: Record<string, Order>,
  rawOrders: any[],
  now: number,
  graceMs = 5000,
  changedSinceRequest: ReadonlySet<string> = new Set(),
): Record<string, Order> {
  const apiOrders = rawOrders.map(raw => raw?.workingOrderData || raw || {});
  const apiIds = new Set<string>(apiOrders.map(d => d.dealId).filter(Boolean));
  const apiRefs = new Set<string>(apiOrders.map(d => d.dealReference).filter(Boolean));

  for (const [key, order] of Object.entries(pending)) {
    if (order.status !== 'WORKING') continue;
    const workingId = order.workingOrderId || order.dealId;
    const listed = (!!workingId && apiIds.has(workingId)) || apiRefs.has(order.dealReference);

    if (!listed) {
      if (!changedSinceRequest.has(key) && now - order.timestamp > graceMs) delete pending[key];
      continue;
    }

    if (!workingId) continue;
    for (const [otherKey, other] of Object.entries(pending)) {
      if (otherKey === key || other.status !== 'PENDING') continue;
      if (otherKey === workingId || other.dealId === workingId || other.workingOrderId === workingId) {
        delete pending[otherKey];
      }
    }
  }
  return pending;
}
