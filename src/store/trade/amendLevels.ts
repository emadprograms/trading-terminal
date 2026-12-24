import { toast } from 'sonner';
import { tradeApi } from '../../services/trade';
import { isUnconfirmed } from '../../services/tradeError';
import type { Position } from '../../types/trade';
import { TradeActionError, conclude, sentence, type ActionOutcome, type TradeActionOptions, type TradeActionReport } from '../tradeActions';
import { mapRawPosition } from '../tradeSync';
import { usePriceStore } from '../usePriceStore';
import { isDealNotFoundError, withOperation, SESSION_CHANGED, errorText, positionLabel, confirmDeal, reread } from './shared';
import { type TradeGet, type TradeSet, tradeGeneration } from './state';

/** Changing the stop loss or take profit of an open position, and stop to breakeven. */

const LEVELS = {
  stopLevel: { name: 'Stop Loss', lock: 'updateSL', other: 'profitLevel' },
  profitLevel: { name: 'Take Profit', lock: 'updateTP', other: 'stopLevel' },
} as const;
type LevelField = keyof typeof LEVELS;

/** The amendment got no verdict: show what the broker holds and compare it with what was asked. */
async function reconcileAmendment(
  get: TradeGet,
  set: TradeSet,
  field: LevelField,
  dealId: string,
  requested: number | null,
  why: string,
): Promise<ActionOutcome> {
  const { name } = LEVELS[field];
  const generation = tradeGeneration;
  const unknown = (detail: string): ActionOutcome => ({ status: 'UNKNOWN', message: `${name} status unknown (${why}): ${detail}` });
  let broker: Position | null | undefined;
  try {
    broker = (await tradeApi.fetchPositions()).map(mapRawPosition).find(p => p?.dealId === dealId);
  } catch (error) {
    console.error(`[TradeStore] Could not read position ${dealId} after an unconfirmed change:`, error);
    return unknown('the position could not be read.');
  }
  if (generation !== tradeGeneration) return unknown(SESSION_CHANGED);
  if (!broker) {
    reread(get);
    return unknown('the broker no longer lists the position.');
  }
  const { stopLevel, profitLevel } = broker;
  set(state => ({ positions: state.positions.map(p => (p.dealId === dealId ? { ...p, stopLevel, profitLevel } : p)) }));
  const shown = broker[field] ?? null;
  const matches = requested === null ? shown === null : shown !== null && Math.abs(shown - requested) < 1e-6;
  return matches
    ? { status: 'DONE', message: `${name} updated (confirmed by the positions list)` }
    : unknown(`the broker currently shows ${shown ?? 'none'}.`);
}

/** PUT one level of an open position; local state changes only when the broker accepted it. */
async function sendAmendment(get: TradeGet, set: TradeSet, field: LevelField, position: Position, level: number): Promise<ActionOutcome> {
  const { name, other } = LEVELS[field];
  const { dealId, epic } = position;
  const generation = tradeGeneration;
  const startedAt = Date.now();
  const stale = () => generation !== tradeGeneration;
  const sessionChanged: ActionOutcome = { status: 'UNKNOWN', message: `${name} status unknown: ${SESSION_CHANGED}` };
  let value: number | null = null;
  let why = 'no confirmation from the broker';
  try {
    // Format the level to prevent API errors. Use null to clear it.
    value = level === 0 ? null : parseFloat(level.toFixed(5));
    // Do NOT send guaranteedStop: false — Capital.com rejects it with 403
    // on instruments that don't support guaranteed stops
    const params: Record<string, any> = { [field]: value };
    // Also send the current other level to avoid it being cleared
    if (position[other]) params[other] = position[other];

    const dealReference = await tradeApi.updatePosition(dealId, params);
    if (stale()) return sessionChanged;

    const outcome = await confirmDeal(get, set, {
      kind: 'amend', dealId, dealReference, startedAt,
      onLate: late => {
        if (late.state === 'REJECTED') toast.error(`${name} change on ${epic} was rejected by the broker: ${sentence(late.reason)}`);
        else toast.success(`${name} change on ${epic} confirmed.`);
        reread(get);
      },
    });
    if (stale() || outcome.state === 'SESSION_CHANGED') return sessionChanged;
    if (outcome.state === 'ACCEPTED') {
      set(state => ({ positions: state.positions.map(p => (p.dealId === dealId ? { ...p, [field]: value ?? undefined } : p)) }));
      return { status: 'DONE', message: `${name} updated` };
    }
    if (outcome.state === 'REJECTED') {
      reread(get);
      return { status: 'REJECTED', message: `Failed: ${name} change rejected by the broker: ${sentence(outcome.reason)}` };
    }
  } catch (error: any) {
    console.error(`Failed to update ${name} of ${dealId}:`, error);
    if (stale()) return sessionChanged;
    if (!isUnconfirmed(error)) {
      if (isDealNotFoundError(error)) reread(get); // let the broker's snapshot decide
      return { status: 'FAILED', message: `Failed: ${errorText(error)}` };
    }
    why = errorText(error);
  }
  return reconcileAmendment(get, set, field, dealId, value, why);
}

/**
 * Per position: the amendment in progress. Each PUT resends the other level, so a second change
 * must wait for the first one's verdict. Resolves true when it ended unconfirmed.
 */
export const amendmentTails = new Map<string, Promise<boolean>>();

interface TurnResult {
  outcome: ActionOutcome;
  /** The local levels cannot be trusted: nothing queued behind may be sent. */
  unconfirmed: boolean;
}

function inTurn(dealId: string, run: (previousUnconfirmed: boolean) => Promise<TurnResult>): Promise<ActionOutcome> {
  const previous = amendmentTails.get(dealId);
  const turn = previous ? previous.then(run) : run(false);
  const tail = turn.then(result => result.unconfirmed, () => true);
  amendmentTails.set(dealId, tail);
  void tail.then(() => { if (amendmentTails.get(dealId) === tail) amendmentTails.delete(dealId); });
  return turn.then(result => result.outcome);
}

export async function amendLevel(get: TradeGet, set: TradeSet, field: LevelField, dealId: string, level: number, options?: TradeActionOptions) {
  const { name, lock } = LEVELS[field];
  const noPosition: ActionOutcome = { status: 'NOTHING', message: 'That position is no longer open; nothing was changed.', info: true };
  if (!get().positions.some(p => p.dealId === dealId)) return conclude(noPosition, options);
  const lockKey = `${lock}_${dealId}`;
  if (get().executingOperations.has(lockKey)) {
    return conclude({ status: 'NOTHING', message: `A ${name} update is already in progress; this change was not sent.`, info: true }, options);
  }
  const generation = tradeGeneration;
  const notSent = (why: string): ActionOutcome => ({ status: 'FAILED', message: `Failed: ${name} change not sent: ${why}` });

  const outcome = await withOperation(set, lockKey, () => inTurn(dealId, async previousUnconfirmed => {
    if (generation !== tradeGeneration) return { outcome: notSent('the session changed.'), unconfirmed: true };
    if (previousUnconfirmed) {
      return { outcome: notSent('the previous change to this position is unconfirmed. Check it and try again.'), unconfirmed: true };
    }
    // Read the position now: an earlier change in the queue may have altered the other level.
    const position = get().positions.find(p => p.dealId === dealId);
    if (!position) return { outcome: noPosition, unconfirmed: false };
    const result = await sendAmendment(get, set, field, position, level);
    return { outcome: result, unconfirmed: result.status === 'UNKNOWN' };
  }));
  return conclude(outcome, options);
}

// ---------------------------------------------------------------------------
// Stop to breakeven
// ---------------------------------------------------------------------------

const BREAKEVEN_EPSILON = 1e-6;

/** The stop already sits at the entry or on the profit side of it. */
export function stopAtBreakeven(position: Position): boolean {
  const stop = position.stopLevel;
  if (!stop) return false;
  return position.direction === 'BUY'
    ? stop >= position.entryPrice - BREAKEVEN_EPSILON
    : stop <= position.entryPrice + BREAKEVEN_EPSILON;
}

/**
 * Why the stop cannot go to the entry now, or null when it can. The price the stop is hit on
 * (bid for a buy, ask for a sell) must already be past the entry, or the stop would fire at once.
 */
export function breakevenProblem(position: Position, bid?: number, ask?: number): string | null {
  const price = position.direction === 'BUY' ? bid : ask;
  if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) return 'no live price';
  if (position.direction === 'BUY' && !(price > position.entryPrice)) return 'the bid is not above the entry yet';
  if (position.direction === 'SELL' && !(price < position.entryPrice)) return 'the ask is not below the entry yet';
  return null;
}

export async function stopToBreakeven(get: TradeGet, set: TradeSet, dealId: string, options?: TradeActionOptions): Promise<TradeActionReport> {
  const position = get().positions.find(p => p.dealId === dealId);
  if (!position) {
    return conclude({ status: 'NOTHING', message: 'That position is no longer open; nothing was changed.', info: true }, options);
  }
  const label = positionLabel(position, dealId);
  if (stopAtBreakeven(position)) {
    return conclude({ status: 'NOTHING', message: `${label}: the stop is already at breakeven or better.`, info: true }, options);
  }
  const quote = usePriceStore.getState().prices[position.epic];
  const problem = breakevenProblem(position, quote?.bid, quote?.ask);
  if (problem) return conclude({ status: 'FAILED', message: `Stop not moved on ${label}: ${problem}.` }, options);
  try {
    const report = await amendLevel(get, set, 'stopLevel', dealId, position.entryPrice, { notify: false });
    if (report.status === 'NOTHING') return conclude({ ...report, info: true }, options);
  } catch (error) {
    if (error instanceof TradeActionError) return conclude({ status: error.status, message: error.message }, options);
    throw error;
  }
  return conclude({ status: 'DONE', message: `${label}: stop moved to breakeven (${position.entryPrice}).` }, options);
}

/** Keyboard: every open position on the symbol whose stop is not at breakeven yet. One toast. */
export async function stopToBreakevenSymbol(get: TradeGet, set: TradeSet, epic: string): Promise<void> {
  const open = get().positions.filter(p => p.epic === epic);
  if (open.length === 0) {
    toast.info(`No open position on ${epic}.`);
    return;
  }
  const targets = open.filter(p => !stopAtBreakeven(p));
  if (targets.length === 0) {
    toast.info(`${epic}: the stop is already at breakeven or better.`);
    return;
  }
  if (targets.length === 1) {
    await stopToBreakeven(get, set, targets[0].dealId).catch(() => undefined);
    return;
  }
  const results = await Promise.all(targets.map(p =>
    stopToBreakeven(get, set, p.dealId, { notify: false }).then(
      report => ({ ok: report.status === 'DONE', message: report.message }),
      (error: any) => ({ ok: false, message: error?.message || 'Unknown error' }),
    )));
  const moved = results.filter(r => r.ok).length;
  const notMoved = results.filter(r => !r.ok).map(r => r.message);
  if (notMoved.length === 0) toast.success(`${epic}: stop moved to breakeven on ${moved} positions.`);
  else if (moved === 0) toast.error(notMoved.join(' '));
  else toast.warning(`${epic}: stop moved to breakeven on ${moved} of ${results.length} positions. ${notMoved.join(' ')}`);
}
