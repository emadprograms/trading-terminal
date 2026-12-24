import fs from 'node:fs';
import path from 'node:path';
import { defaultStateDir } from './state-store';

/**
 * What automatic breakeven has already done, kept on this Mac, so a stop is moved once per trade
 * whatever is reloaded, restarted or opened on another device.
 *
 * File: breakeven.json next to state.json, readable by the owner only. It holds deal ids, the DEMO
 * account the terminal is on, and the last messages. When it cannot be read nothing is moved: an
 * empty record would move stops again that the trader has put back.
 */

export const RETRY_AFTER_MS = 30_000;
export const MAX_TRIES = 3;
const KEEP_EVENTS = 20;
const FORGET_AFTER_MS = 365 * 86_400_000;

export type Env = 'DEMO' | 'LIVE';

interface Deal {
  /** When this was first written. */
  at: number;
  /** Points between the entry and the first stop. */
  risk?: number;
  tries?: number;
  /** Not again before this time. */
  nextAt?: number;
  /** Finished: moved, already at breakeven, or given up. Never touched again. */
  done?: 'moved' | 'already' | 'gave-up';
}

export interface BreakevenEvent { id: number; at: number; kind: 'moved' | 'failed'; message: string }

interface LedgerFile { version: 1; account: string | null; deals: Record<string, Deal>; events: BreakevenEvent[]; lastEvent: number }

const isObject = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v);

export class BreakevenLedger {
  private data: LedgerFile | null = null;
  private readonly listeners = new Set<() => void>();
  constructor(readonly dir: string = defaultStateDir()) {}

  private get file() { return path.join(this.dir, 'breakeven.json'); }

  private load(): LedgerFile {
    if (this.data) return this.data;
    let text: string | null = null;
    try {
      text = fs.readFileSync(this.file, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error(`${this.file} cannot be read`);
    }
    if (text === null) return (this.data = { version: 1, account: null, deals: {}, events: [], lastEvent: 0 });
    let raw: unknown;
    try { raw = JSON.parse(text); } catch { /* answered below */ }
    if (!isObject(raw) || raw.version !== 1 || !isObject(raw.deals) || !Array.isArray(raw.events) || !Number.isSafeInteger(raw.lastEvent)) {
      throw new Error(`${this.file} cannot be read`);
    }
    return (this.data = raw as LedgerFile);
  }

  /** Written next to the file and renamed, so a crash never leaves half of it. */
  private save(next: LedgerFile): void {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const temp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(next), { mode: 0o600 });
    fs.renameSync(temp, this.file);
    this.data = next;
  }

  private deal(env: Env, dealId: string): Deal | undefined {
    const { deals } = this.load();
    const key = `${env}:${dealId}`;
    return Object.hasOwn(deals, key) ? deals[key] : undefined;
  }

  private setDeal(env: Env, dealId: string, patch: Partial<Deal>, now: number): void {
    const data = this.load();
    const deals = Object.fromEntries(Object.entries(data.deals).filter(([, d]) => now - d.at < FORGET_AFTER_MS));
    const before = this.deal(env, dealId);
    this.save({ ...data, deals: { ...deals, [`${env}:${dealId}`]: { at: now, ...before, ...patch } } });
  }

  /** Throws when the record cannot be read. */
  check(): void { this.load(); }

  account(): string | null { return this.load().account; }
  setAccount(account: string): void {
    const data = this.load();
    if (data.account === account) return;
    this.save({ ...data, account });
    this.listeners.forEach((listener) => listener());
  }
  /** Called when the terminal is on another account. Returns a function that stops it. */
  onAccount(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  risk(env: Env, dealId: string): number | undefined { return this.deal(env, dealId)?.risk; }
  setRisk(env: Env, dealId: string, risk: number, now = Date.now()): void { this.setDeal(env, dealId, { risk }, now); }

  isDone(env: Env, dealId: string): boolean { return !!this.deal(env, dealId)?.done; }
  tries(env: Env, dealId: string): number { return this.deal(env, dealId)?.tries ?? 0; }

  /** When the next try may start: now or a time to come, or null when there is none left. */
  nextTry(env: Env, dealId: string, now = Date.now()): number | null {
    const deal = this.deal(env, dealId);
    if (deal?.done || (deal?.tries ?? 0) >= MAX_TRIES) return null;
    return Math.max(now, deal?.nextAt ?? 0);
  }

  /** Take the next try, before anything is sent: true for one caller only, also after a crash. */
  begin(env: Env, dealId: string, now = Date.now()): boolean {
    if (this.nextTry(env, dealId, now) !== now) return false;
    this.setDeal(env, dealId, { tries: this.tries(env, dealId) + 1, nextAt: now + RETRY_AFTER_MS }, now);
    return true;
  }

  finish(env: Env, dealId: string, done: NonNullable<Deal['done']>, now = Date.now()): void {
    if (!this.isDone(env, dealId)) this.setDeal(env, dealId, { done }, now);
  }

  addEvent(kind: BreakevenEvent['kind'], message: string, now = Date.now()): void {
    const data = this.load();
    const id = data.lastEvent + 1;
    this.save({ ...data, lastEvent: id, events: [...data.events, { id, at: now, kind, message }].slice(-KEEP_EVENTS) });
  }
  events(since: number): { last: number; events: BreakevenEvent[] } {
    const { lastEvent, events } = this.load();
    return { last: lastEvent, events: events.filter((e) => e.id > since) };
  }
}

/** How the watcher is doing, for the page. */
export interface BreakevenStatus { on: boolean; problem: string | null }

// The API handler and the watcher can be loaded as separate copies in one process (state-store.ts).
const SHARED = Symbol.for('trading-terminal.breakeven');
interface SharedBreakeven { ledger: BreakevenLedger; status: () => BreakevenStatus }

export function sharedBreakeven(): SharedBreakeven {
  const g = globalThis as typeof globalThis & { [SHARED]?: SharedBreakeven };
  if (g[SHARED]?.ledger.dir !== defaultStateDir()) {
    g[SHARED] = { ledger: new BreakevenLedger(), status: () => ({ on: false, problem: 'it is not running on the Mac' }) };
  }
  return g[SHARED]!;
}
