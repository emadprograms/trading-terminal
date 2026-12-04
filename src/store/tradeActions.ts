/**
 * What the close / cancel / amend actions tell their caller.
 *
 * Every action resolves with a TradeActionReport or rejects with a TradeActionError that says
 * what did NOT happen. Nothing is reported as done unless it is.
 */
import { toast } from 'sonner';

/** UNKNOWN: it may or may not have happened. PARTIAL: only part of it happened. */
export type TradeActionFailure = 'FAILED' | 'REJECTED' | 'UNKNOWN' | 'PARTIAL';

export interface TradeActionReport {
  /** NOTHING: no request was sent (nothing to do, or already in progress). */
  status: 'DONE' | 'NOTHING';
  message: string;
}

export class TradeActionError extends Error {
  constructor(readonly status: TradeActionFailure, message: string) {
    super(message);
    this.name = 'TradeActionError';
  }
}

export interface TradeActionOptions {
  /** The store toasts the result itself (default: keyboard, chart). False when the caller shows it. */
  notify?: boolean;
}

export interface ActionOutcome {
  status: TradeActionReport['status'] | TradeActionFailure;
  message: string;
  /** Worth a neutral notice although it is not a success. */
  info?: boolean;
}

/** Toast (unless the caller does) and turn an outcome into the action's result. */
export function conclude(outcome: ActionOutcome, options: TradeActionOptions = {}): TradeActionReport {
  const { status, message, info } = outcome;
  const notify = options.notify ?? true;
  if (status === 'DONE' || status === 'NOTHING') {
    if (notify && info) toast.info(message);
    else if (notify && status === 'DONE') toast.success(message);
    return { status, message };
  }
  if (notify) {
    if (status === 'UNKNOWN' || status === 'PARTIAL') toast.warning(message);
    else toast.error(message);
  }
  throw new TradeActionError(status, message);
}

/**
 * Keyboard and chart callers ignore the returned promise. The failure has been shown already, so
 * it must not become an unhandled rejection; callers that await still see it.
 */
export function preHandled<T>(promise: Promise<T>): Promise<T> {
  promise.catch(() => undefined);
  return promise;
}

export type LegStatus = 'DONE' | 'FAILED' | 'REJECTED' | 'UNKNOWN' | 'PARTIAL' | 'SKIPPED' | 'NOT_ATTEMPTED';

/** One position to close, or one working order to cancel. */
export interface LegResult {
  /** Human readable: what this leg is. */
  label: string;
  status: LegStatus;
  detail?: string;
}

export interface BatchWording {
  /** "Closed" / "Cancelled" */
  done: string;
  /** "position" / "order" */
  noun: string;
  /** "Still open" / "Still working" */
  remaining: string;
  nothing: string;
}

export const CLOSE_WORDING: BatchWording = {
  done: 'Closed', noun: 'position', remaining: 'Still open', nothing: 'No open positions to close.',
};
export const CANCEL_WORDING: BatchWording = {
  done: 'Cancelled', noun: 'order', remaining: 'Still working', nothing: 'No working orders to cancel.',
};

/** `text` as a sentence, whether or not it already ends like one. */
export const sentence = (text: string): string => (/[.!?]$/.test(text) ? text : `${text}.`);

/** Summarise a batch: any leg that is not confirmed done makes it a failure that names the leg. */
export function batchOutcome(legs: LegResult[], wording: BatchWording): ActionOutcome {
  const having = (...statuses: LegStatus[]) => legs.filter(l => statuses.includes(l.status));
  const done = having('DONE');
  const skipped = having('SKIPPED');
  const remaining = having('FAILED', 'REJECTED', 'PARTIAL');
  const unknown = having('UNKNOWN');
  const notAttempted = having('NOT_ATTEMPTED');
  const elsewhere = skipped.length ? ` ${skipped.length} left to another action already working on it.` : '';
  const list = (items: LegResult[]) => items.map(l => (l.detail ? `${l.label} (${l.detail})` : l.label)).join('; ');
  // Done, but with something the user should know (e.g. the order vanished and may have filled).
  const remarkable = done.filter(l => l.detail);
  const remarks = remarkable.length ? ` Check: ${list(remarkable)}.` : '';

  if (!remaining.length && !unknown.length && !notAttempted.length) {
    if (!done.length) {
      return { status: 'NOTHING', message: skipped.length ? `Nothing sent.${elsewhere}` : wording.nothing };
    }
    return { status: 'DONE', message: `${wording.done} ${done.length} ${wording.noun}(s).${remarks}${elsewhere}` };
  }

  const parts = [`${wording.done} ${done.length} of ${legs.length} ${wording.noun}(s).`];
  if (remaining.length) parts.push(`${wording.remaining}: ${list(remaining)}.`);
  if (unknown.length) parts.push(`Status unknown: ${list(unknown)}.`);
  if (notAttempted.length) parts.push(`Not attempted: ${list(notAttempted)}.`);
  if (remarks) parts.push(remarks.trim());
  if (elsewhere) parts.push(elsewhere.trim());
  const status = unknown.length ? 'UNKNOWN' : done.length ? 'PARTIAL' : 'FAILED';
  return { status, message: parts.join(' ') };
}
