/**
 * Records the order requests one test run sends to the broker, and afterwards
 * closes / cancels ONLY the deals those requests created. The broker account may
 * hold positions and orders that are not ours: whenever it cannot be established
 * what a request created, nothing is touched and the user is told.
 *
 * The deal ids come from GET /confirms/{dealReference} -> affectedDeals with
 * status OPENED. A request can also reduce or close an existing position (it then
 * shows up with another status); those deals are never ours to delete.
 */
import { redact } from './redact';

export type DealKind = 'position' | 'workingorder';

export interface BrokerAnswer {
  status: number;
  body: unknown;
}

export interface CleanupBroker {
  /** GET /confirms/{dealReference} */
  confirm(dealReference: string): Promise<BrokerAnswer>;
  /** DELETE /positions/{dealId} or /workingorders/{dealId} */
  remove(kind: DealKind, dealId: string): Promise<BrokerAnswer>;
}

export interface CleanupReport {
  removed: string[];
  /** Everything the user has to check by hand. Empty when cleanup is complete. */
  unresolved: string[];
}

export interface PendingRequest {
  answered(status: number, body: unknown): void;
  failed(): void;
}

/** Which kind of deal a request would create, or `null` when it creates none. */
export function creationKind(method: string, pathname: string): DealKind | null {
  if (method !== 'POST') return null;
  const match = /\/(positions|workingorders)\/?$/.exec(pathname);
  if (!match) return null;
  return match[1] === 'positions' ? 'position' : 'workingorder';
}

const DEAL_ID_RE = /^[A-Za-z0-9._\-]+$/;

export type ConfirmReading =
  | { outcome: 'rejected' }
  | { outcome: 'accepted'; opened: string[]; others: string[] }
  | { outcome: 'unknown' };

export function readConfirm(body: unknown, dealReference: string): ConfirmReading {
  const confirm = (body ?? {}) as { dealStatus?: unknown; dealReference?: unknown; affectedDeals?: unknown };
  if (confirm.dealReference !== undefined && confirm.dealReference !== dealReference) return { outcome: 'unknown' };
  if (confirm.dealStatus === 'REJECTED') return { outcome: 'rejected' };
  if (confirm.dealStatus !== 'ACCEPTED') return { outcome: 'unknown' };

  const opened: string[] = [];
  const others: string[] = [];
  for (const deal of Array.isArray(confirm.affectedDeals) ? confirm.affectedDeals : []) {
    const { dealId, status } = (deal ?? {}) as { dealId?: unknown; status?: unknown };
    if (typeof dealId !== 'string' || !DEAL_ID_RE.test(dealId) || dealId === '.' || dealId === '..') continue;
    if (status === 'OPENED') opened.push(dealId);
    else others.push(`${dealId} (${String(status ?? 'no status')})`);
  }
  return { outcome: 'accepted', opened, others };
}

interface Entry {
  kind: DealKind;
  answer?: BrokerAnswer;
  settled: Promise<void>;
}

export interface CleanupTiming {
  /** How long to wait for order requests that are still in flight. */
  inFlightMs: number;
  confirmAttempts: number;
  retryDelayMs: number;
}

const DEFAULT_TIMING: CleanupTiming = { inFlightMs: 10_000, confirmAttempts: 3, retryDelayMs: 1_000 };

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const isOk = (status: number) => status >= 200 && status < 300;

export class RunDeals {
  private entries: Entry[] = [];

  /** Call before forwarding a request that creates a deal. */
  begin(kind: DealKind): PendingRequest {
    let settle!: () => void;
    const entry: Entry = { kind, settled: new Promise<void>((resolve) => (settle = resolve)) };
    this.entries.push(entry);
    return {
      answered: (status, body) => {
        entry.answer = { status, body };
        settle();
      },
      failed: () => settle(),
    };
  }

  get requestCount(): number {
    return this.entries.length;
  }

  async cleanUp(
    broker: CleanupBroker,
    say: (line: string) => void,
    timing: CleanupTiming = DEFAULT_TIMING,
  ): Promise<CleanupReport> {
    const report: CleanupReport = { removed: [], unresolved: [] };
    const leaveAlone = (why: string) => {
      const line = `${why} Leaving positions and orders alone; check the DEMO account by hand.`;
      report.unresolved.push(line);
      say(`[cleanup] ${line}`);
    };

    if (this.entries.length === 0) {
      say('[cleanup] This run sent no order requests: nothing to close or cancel.');
      return report;
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.all(this.entries.map((entry) => entry.settled)),
      new Promise<void>((resolve) => (timer = setTimeout(resolve, timing.inFlightMs))),
    ]);
    clearTimeout(timer);

    for (const { kind, answer } of this.entries) {
      if (!answer) {
        leaveAlone(`A ${kind} request got no answer, so it is unknown whether it created a deal.`);
        continue;
      }
      if (answer.status >= 400 && answer.status < 500 && answer.status !== 408) {
        say(`[cleanup] A ${kind} request was refused (HTTP ${answer.status}): it created nothing.`);
        continue;
      }
      const dealReference = (answer.body as { dealReference?: unknown } | null | undefined)?.dealReference;
      if (!isOk(answer.status) || typeof dealReference !== 'string' || !dealReference) {
        leaveAlone(`A ${kind} request ended with HTTP ${answer.status} and no usable deal reference.`);
        continue;
      }

      const reading = await this.confirm(broker, dealReference, timing);
      if (reading.outcome === 'rejected') {
        say(`[cleanup] ${dealReference} was rejected by the broker: it created nothing.`);
        continue;
      }
      if (reading.outcome === 'unknown') {
        leaveAlone(`Could not read a confirmation for ${dealReference} (${kind}).`);
        continue;
      }
      if (reading.others.length > 0) {
        leaveAlone(`${dealReference} also changed deals this run did not open: ${reading.others.join(', ')}.`);
      }
      if (reading.opened.length === 0) {
        if (reading.others.length === 0) leaveAlone(`${dealReference} was accepted but names no deal it opened.`);
        continue;
      }

      for (const dealId of reading.opened) {
        try {
          const { status } = await broker.remove(kind, dealId);
          if (isOk(status)) {
            report.removed.push(dealId);
            say(`[cleanup] ${kind === 'position' ? 'Closed position' : 'Cancelled working order'} ${dealId}.`);
          } else {
            leaveAlone(`Removing ${kind} ${dealId}, opened by this run, failed with HTTP ${status}.`);
          }
        } catch (error) {
          leaveAlone(`Removing ${kind} ${dealId}, opened by this run, failed: ${redact(error)}.`);
        }
      }
    }
    return report;
  }

  private async confirm(broker: CleanupBroker, dealReference: string, timing: CleanupTiming): Promise<ConfirmReading> {
    for (let attempt = 1; attempt <= timing.confirmAttempts; attempt++) {
      try {
        const { status, body } = await broker.confirm(dealReference);
        if (isOk(status)) {
          const reading = readConfirm(body, dealReference);
          if (reading.outcome !== 'unknown') return reading;
        }
      } catch (error) {
        console.warn(`[cleanup] Reading the confirmation of ${dealReference} failed: ${redact(error)}`);
      }
      if (attempt < timing.confirmAttempts) await sleep(timing.retryDelayMs);
    }
    return { outcome: 'unknown' };
  }
}
