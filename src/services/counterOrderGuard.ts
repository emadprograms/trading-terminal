/**
 * SAFETY: a close or fallback counter-order whose outcome is unknown may have executed, or still
 * execute. Until the broker has had ample time to settle it, no counter-order is sent for that
 * deal - on top of the earlier request it could open a reverse position. (The DELETE itself may
 * still be retried.)
 *
 * Deliberately not cleared on account/environment switches: dealIds are unique, and switching
 * back must not re-arm the fallback.
 */
export const COUNTER_ORDER_BLOCK_MS = 5 * 60 * 1000;

const blockedUntil = new Map<string, number>();

export function blockCounterOrder(dealId: string): void {
  blockedUntil.set(dealId, Date.now() + COUNTER_ORDER_BLOCK_MS);
}

export function isCounterOrderBlocked(dealId: string): boolean {
  const until = blockedUntil.get(dealId);
  if (until === undefined) return false;
  if (Date.now() < until) return true;
  blockedUntil.delete(dealId);
  return false;
}
