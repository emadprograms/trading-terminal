import { toast } from 'sonner';
import { blockCounterOrder } from '../../services/counterOrderGuard';
import { tradeApi, type ClosePositionResult } from '../../services/trade';
import { isUnconfirmed } from '../../services/tradeError';
import type { Position } from '../../types/trade';
import type { SettledDeal } from '../dealTracker';
import { CLOSE_WORDING, batchOutcome, conclude, sentence, type ActionOutcome, type LegResult, type TradeActionOptions } from '../tradeActions';
import { mapRawPosition, markRecentlyClosed, unmarkRecentlyClosed } from '../tradeSync';
import { usePriceStore } from '../usePriceStore';
import { isDealNotFoundError, withOperation, type Leg, runBatch, SESSION_CHANGED, errorText, failureStatus, positionLabel, confirmDeal, reread, dropPosition } from './shared';
import { OrderOutcomeUnknownError, type TradeState, type TradeGet, type TradeSet, tradeGeneration, SIZE_EPSILON } from './state';

/** Closing positions: one, one symbol, half of it, the worst one, or all. */

// ---------------------------------------------------------------------------
// Close/flatten helpers shared by every close action.
//
// SAFETY: a close must never open an opposite position. Every close action claims each
// dealId in `closingDealIds` (atomically - check + set with no await in between) before
// sending a DELETE and skips deals another action already claimed, so e.g. FLATTEN ALL
// plus a double-Ctrl flattenSymbol can never DELETE the same deal twice.
// ---------------------------------------------------------------------------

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

async function recordExitExecution(get: TradeGet, position: Position, confirmedPrice?: number): Promise<void> {
  const currentPriceObj = usePriceStore.getState().prices[position.epic];
  const exitPrice = confirmedPrice || (currentPriceObj
      ? (position.direction === 'BUY' ? currentPriceObj.bid : currentPriceObj.ask)
      : position.currentPrice || position.entryPrice);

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

/** The broker confirmed the close: remember it and record the EXIT. */
async function recordClose(get: TradeGet, dealId: string, position: Position | undefined, exitPrice?: number): Promise<void> {
  markRecentlyClosed(dealId);
  if (!position) return;
  try {
    await recordExitExecution(get, position, exitPrice);
  } catch (markerError) {
    console.error(`[TradeStore] Failed to record EXIT marker for ${dealId}:`, markerError);
  }
}

/** A close verdict that arrived after the action had already reported "unknown". */
function applyLateClose(get: TradeGet, set: TradeSet, dealId: string, position: Position | undefined, label: string, late: SettledDeal): void {
  if (late.state === 'ACCEPTED') {
    void recordClose(get, dealId, position, late.confirmation.entryPrice);
    dropPosition(set, dealId);
    toast.success(`Close of ${label} confirmed.`);
  } else {
    // It did not (fully) happen: undo whatever assumed it had; the broker snapshot decides.
    unmarkRecentlyClosed(dealId);
    if (late.state === 'REJECTED') toast.error(`Close of ${label} was rejected by the broker: ${sentence(late.reason)}`);
    else toast.warning(`Close of ${label} was only partly executed.`);
  }
  reread(get);
}

/** Whether the broker still lists the position; null when that cannot be read. */
async function isPositionListed(dealId: string): Promise<boolean | null> {
  try {
    return (await tradeApi.fetchPositions()).some(raw => mapRawPosition(raw)?.dealId === dealId);
  } catch (error) {
    console.error(`[TradeStore] Could not check whether ${dealId} is still open:`, error);
    return null;
  }
}

interface CloseResult extends LegResult {
  /** The close errored because the broker does not know the deal: cleared locally. */
  ghost?: boolean;
}

/**
 * Close a single deal with per-deal claim and local bookkeeping. `done` never rejects.
 * - SKIPPED (and nothing sent) if another close action already owns this dealId.
 * - The position is removed, remembered as recently closed (so a stale snapshot or late
 *   confirmation cannot resurrect it) and given an EXIT marker only once the broker's
 *   confirmation says ACCEPTED, or the broker reports it already closed.
 * - The claim is held, and the position kept, until then. No follow-up order is ever sent.
 * Pass `alreadyClaimed` when the caller claimed the deal itself (e.g. flattenHalfSymbol).
 * The claim is taken synchronously.
 */
export function closeLeg(
  get: TradeGet,
  set: TradeSet,
  dealId: string,
  position: Position | undefined,
  alreadyClaimed = false
): Leg<CloseResult> {
  const label = positionLabel(position, dealId);
  if (!alreadyClaimed && !claimDealsForClose(get, set, [dealId])) {
    console.warn(`[TradeStore] ${dealId} is already being closed by another action; skipping duplicate close`);
    return { skipped: true, done: Promise.resolve({ label, status: 'SKIPPED' }) };
  }
  return { done: runClose(get, set, dealId, position, label) };
}

async function runClose(
  get: TradeGet,
  set: TradeSet,
  dealId: string,
  position: Position | undefined,
  label: string,
): Promise<CloseResult> {
  const generation = tradeGeneration;
  const startedAt = Date.now();
  // Environment/account changed mid-close: nothing from the old account goes into the new view.
  const stale = () => generation !== tradeGeneration;
  const sessionChanged: CloseResult = { label, status: 'UNKNOWN', detail: SESSION_CHANGED };
  let removeLocally = false;
  let rereadAfter = false;
  try {
    const result: ClosePositionResult = await tradeApi.flattenPosition(dealId, position);
    if (stale()) {
      blockCounterOrder(dealId); // received by the broker, verdict never read
      return sessionChanged;
    }
    // Already closed at the broker: nothing to confirm, and history supplies the real EXIT.
    if (result?.alreadyClosed) {
      markRecentlyClosed(dealId);
      removeLocally = true;
      return { label, status: 'DONE' };
    }

    const outcome = await confirmDeal(get, set, {
      kind: 'close', dealId, dealReference: result?.dealReference, startedAt,
      onLate: late => applyLateClose(get, set, dealId, position, label, late),
    });
    // The broker took a close and gave no verdict: it may still execute, so a retry may repeat
    // the DELETE but must never add an opposite order.
    if (outcome.state === 'UNKNOWN' || outcome.state === 'SESSION_CHANGED') blockCounterOrder(dealId);
    if (stale() || outcome.state === 'SESSION_CHANGED') return sessionChanged;

    if (outcome.state === 'ACCEPTED') {
      removeLocally = true;
      await recordClose(get, dealId, position, outcome.confirmation.entryPrice);
      return { label, status: 'DONE' };
    }
    rereadAfter = true;
    if (outcome.state === 'REJECTED') return { label, status: 'REJECTED', detail: `rejected by the broker: ${outcome.reason}` };
    if (outcome.state === 'PARTIAL') return { label, status: 'PARTIAL', detail: 'the broker closed only part of it' };

    // Unknown: ask the broker what it holds.
    const listed = await isPositionListed(dealId);
    if (stale()) return sessionChanged;
    if (listed === false) {
      markRecentlyClosed(dealId);
      removeLocally = true;
      return { label, status: 'DONE' };
    }
    return {
      label,
      status: 'UNKNOWN',
      detail: listed
        ? 'no confirmation from the broker and the position is still listed.'
        : 'no confirmation from the broker and the positions could not be read.',
    };
  } catch (error) {
    console.error(`Failed to close position ${dealId}:`, error);
    if (isUnconfirmed(error)) blockCounterOrder(dealId); // the request may still execute
    if (stale()) return sessionChanged;
    // A ghost position (already closed at the broker) is cleared locally. Not marked recently
    // closed: tradeApi resolves confirmed "already closed" outcomes, so an error is no proof,
    // and the next snapshot must be able to bring the position back.
    removeLocally = isDealNotFoundError(error);
    if (removeLocally) return { label, status: 'DONE', ghost: true };
    const status = failureStatus(error);
    rereadAfter = status === 'UNKNOWN';
    return { label, status, detail: errorText(error) };
  } finally {
    set(state => {
      const next = new Set(state.closingDealIds);
      next.delete(dealId);
      return removeLocally && !stale()
        ? { closingDealIds: next, positions: state.positions.filter(p => p.dealId !== dealId) }
        : { closingDealIds: next };
    });
    if (rereadAfter && !stale()) reread(get);
  }
}

function closeOutcome(leg: CloseResult): ActionOutcome {
  const detail = sentence(leg.detail ?? '');
  switch (leg.status) {
    case 'DONE':
      return { status: 'DONE', message: leg.ghost ? 'Ghost position cleared' : 'Position closed' };
    case 'SKIPPED':
      return { status: 'NOTHING', message: 'A close is already in progress for this position.' };
    case 'UNKNOWN':
      return { status: 'UNKNOWN', message: `Close status unknown: ${detail} Check your positions before retrying.` };
    case 'PARTIAL':
      return { status: 'PARTIAL', message: `Position only partly closed: ${detail} Check the remaining size.` };
    case 'REJECTED':
      return { status: 'REJECTED', message: `Failed to close: ${detail} The position is still open.` };
    default:
      return { status: 'FAILED', message: `Failed to close: ${leg.detail}` };
  }
}

export async function closeSingle(get: TradeGet, set: TradeSet, dealId: string, options?: TradeActionOptions) {
  const position = get().positions.find(p => p.dealId === dealId);
  const lockKey = `flattenPos_${dealId}`;
  if (get().executingOperations.has(lockKey) || get().closingDealIds.has(dealId)) {
    console.warn(`[TradeStore] flattenPosition: ${dealId} is already being closed; ignoring duplicate request`);
    return conclude(closeOutcome({ label: dealId, status: 'SKIPPED' }), options);
  }
  const leg = await withOperation(set, lockKey, () => closeLeg(get, set, dealId, position).done);
  return conclude(closeOutcome(leg), options);
}

export async function closeMany(get: TradeGet, set: TradeSet, lockKey: string, targets: Position[], options?: TradeActionOptions) {
  if (targets.length === 0) return conclude(batchOutcome([], CLOSE_WORDING), options);
  if (get().executingOperations.has(lockKey)) {
    return conclude({ status: 'NOTHING', message: 'This flatten is already running.' }, options);
  }
  const legs = await withOperation(set, lockKey, () => runBatch(
    targets,
    p => positionLabel(p, p.dealId),
    // A leg already closed/removed by another action since our snapshot needs nothing.
    p => (get().positions.some(held => held.dealId === p.dealId) ? closeLeg(get, set, p.dealId, p) : null),
  ));
  return conclude(batchOutcome(legs, CLOSE_WORDING), options);
}

export const partialCloseActions = (set: TradeSet, get: TradeGet): Pick<TradeState, 'flattenHalfSymbol' | 'closeClosestPosition'> => ({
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
        await get().flattenSymbol(epic).catch(() => undefined); // already shown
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

    const generation = tradeGeneration;
    let fallbackToFullFlatten = false;
    try {
        const priceStore = usePriceStore;
        const currentPriceObj = priceStore.getState().prices[epic];

        // Only legs in the net direction reduce exposure; closing an opposite (hedge) leg would
        // INCREASE it. Smart Worst-Entry First: for BUY the highest entry, for SELL the lowest.
        const reducibleLegs = symbolPositions
            .filter(p => p.direction === netDirection)
            .sort((a, b) => netDirection === 'BUY' ? b.entryPrice - a.entryPrice : a.entryPrice - b.entryPrice);

        let remainingToClose = halfSize;

        // Step 1: fully close worst legs that fit inside the remaining amount. Never close a leg
        // larger than what is left - that would close more than half (it is trimmed in step 2).
        for (const pos of reducibleLegs) {
            if (remainingToClose <= SIZE_EPSILON) break;
            if (pos.size > remainingToClose + SIZE_EPSILON) break;

            const leg = await closeLeg(get, set, pos.dealId, pos, true).done;
            // Stop here: trimming on top of a close that did not verifiably happen could
            // reverse the position.
            if (leg.status !== 'DONE' || leg.ghost) {
                const why = leg.detail ?? 'the broker no longer knows that position.';
                const message = `Halve position stopped at ${leg.label}: ${sentence(why)} No trim order was sent.`;
                if (leg.status === 'UNKNOWN' || leg.status === 'PARTIAL') toast.warning(message);
                else toast.error(message);
                return;
            }
            remainingToClose -= pos.size;
        }

        // Step 2: trim the remainder with an opposite market order.
        if (remainingToClose > SIZE_EPSILON) {
            // SAFETY: the local snapshot can be stale (SL/TP fills, closes elsewhere, pending
            // orders that never filled). Never trim more than the broker confirms is still open
            // in netDirection, otherwise the "trim" opens a reverse position.
            const livePositions = await tradeApi.fetchLivePositions();
            // Environment/account changed mid-way: a trim would now hit the other account.
            if (generation !== tradeGeneration) return;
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
                      ofr: currentPriceObj?.ask,
                      closing: true,
                    });
                } catch (trimError: any) {
                    // The trim may have executed: never follow it with a full flatten.
                    if (trimError instanceof OrderOutcomeUnknownError) throw trimError;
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
        if (error instanceof OrderOutcomeUnknownError) {
          toast.warning(`Halve position: ${error.message}`); // not "failed": it may have executed
        } else {
          toast.error(`Failed to halve position: ${error.message || 'Unknown error'}`);
        }
    } finally {
      releaseDealClaims(set, claimedIds);
      set(state => {
        const ops = new Set(state.executingOperations);
        ops.delete(lockKey);
        return { executingOperations: ops };
      });
    }

    if (fallbackToFullFlatten && generation === tradeGeneration) {
      // Runs after our claims are released so flattenSymbol can close the remaining legs.
      toast.info('Half size rejected by broker. Closing full position instead.');
      await get().flattenSymbol(epic).catch(() => undefined); // all legs; failures already shown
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

    await get().flattenPosition(worstPos.dealId).catch(() => undefined); // already shown
  },
});
