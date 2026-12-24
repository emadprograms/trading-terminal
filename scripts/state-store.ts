import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * The trader's setup (settings, chart layout, drawings, alerts, journal), kept in one file on
 * this Mac so every browser and device that opens the terminal has the same one.
 *
 * File: ~/.trading-terminal/state.json (TERMINAL_STATE_DIR moves the folder), readable by the
 * owner only and outside the repo. Before the first change of a day the file is copied to
 * backups/, where the newest KEEP_BACKUPS days stay.
 *
 * Only the parts in STATE_KEYS are accepted. None of them holds a login, session token or key.
 * Who may call this over HTTP is decided in request-guard.ts, before api/state.ts runs.
 */

export const STATE_KEYS = ['settings', 'orders', 'layout', 'appearance', 'alerts', 'drawings', 'journal', 'dailyLoss'] as const;
export type StateKey = (typeof STATE_KEYS)[number];
export const isStateKey = (key: unknown): key is StateKey => (STATE_KEYS as readonly unknown[]).includes(key);

export interface StateEntry {
  /** Number of the change that wrote this part. Grows across all parts. */
  rev: number;
  value: unknown;
}

interface StateFile {
  version: 1;
  /** Identifies this file; a new one means the old state is gone. */
  id: string;
  rev: number;
  entries: Partial<Record<StateKey, StateEntry>>;
}

export type PutResult = { ok: true; rev: number } | { ok: false; current: StateEntry };

export const KEEP_BACKUPS = 14;
export const KEEP_DEVICE_COPIES = 20;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function defaultStateDir(): string {
  return process.env.TERMINAL_STATE_DIR || path.join(os.homedir(), '.trading-terminal');
}

function parseState(text: string): StateFile | null {
  try {
    const raw: unknown = JSON.parse(text);
    if (!isObject(raw) || raw.version !== 1 || typeof raw.id !== 'string' || !Number.isSafeInteger(raw.rev) || !isObject(raw.entries)) return null;
    const entries: StateFile['entries'] = {};
    for (const [key, entry] of Object.entries(raw.entries)) {
      if (isStateKey(key) && isObject(entry) && Number.isSafeInteger(entry.rev) && isObject(entry.value)) {
        entries[key] = { rev: entry.rev as number, value: entry.value };
      }
    }
    return { version: 1, id: raw.id, rev: raw.rev as number, entries };
  } catch {
    return null;
  }
}

const day = (now: number) => new Date(now).toISOString().slice(0, 10);
const stamp = (now: number) => new Date(now).toISOString().replace(/[:.]/g, '-');

export class StateStore {
  private state: StateFile | null = null;
  private readonly listeners = new Set<(key: StateKey) => void>();

  constructor(readonly dir: string = defaultStateDir()) {}

  private get file() { return path.join(this.dir, 'state.json'); }
  private get backupDir() { return path.join(this.dir, 'backups'); }

  private backups(prefix: string): string[] {
    try {
      return fs.readdirSync(this.backupDir).filter((f) => f.startsWith(prefix) && f.endsWith('.json')).sort();
    } catch {
      return [];
    }
  }

  /** Written next to the target and renamed, so a crash never leaves half a file. */
  private write(target: string, text: string): void {
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    const temp = `${target}.${process.pid}.tmp`;
    fs.writeFileSync(temp, text, { mode: 0o600 });
    fs.renameSync(temp, target);
  }

  private prune(prefix: string, keep: number): void {
    const files = this.backups(prefix);
    for (const file of files.slice(0, Math.max(0, files.length - keep))) {
      try { fs.unlinkSync(path.join(this.backupDir, file)); } catch { /* already gone */ }
    }
  }

  private load(): StateFile {
    if (this.state) return this.state;
    let text: string | null = null;
    try {
      text = fs.readFileSync(this.file, 'utf8');
    } catch (err) {
      // Only "there is no file" means empty. Anything else (no permission, disk error) must not
      // look like an empty setup, which the next save would then write over the real one.
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    if (text !== null) {
      this.state = parseState(text);
      if (!this.state) {
        // Unreadable: keep it aside and go back to the newest backup that can be read.
        this.write(path.join(this.backupDir, `unreadable-${stamp(Date.now())}.json`), text);
        for (const file of this.backups('state-').reverse()) {
          this.state = parseState(fs.readFileSync(path.join(this.backupDir, file), 'utf8'));
          if (this.state) break;
        }
        console.error(`[state] ${this.file} could not be read; ${this.state ? 'using the newest backup' : 'starting empty'}.`);
      }
    }
    return (this.state ??= { version: 1, id: randomUUID(), rev: 0, entries: {} });
  }

  private backUpOncePerDay(now: number): void {
    const target = path.join(this.backupDir, `state-${day(now)}.json`);
    if (fs.existsSync(target) || !fs.existsSync(this.file)) return;
    this.write(target, fs.readFileSync(this.file, 'utf8'));
    this.prune('state-', KEEP_BACKUPS);
  }

  /** The parts changed after `since`, and where the state stands now. */
  read(since = 0): { id: string; rev: number; entries: Partial<Record<StateKey, StateEntry>> } {
    const { id, rev, entries } = this.load();
    return { id, rev, entries: Object.fromEntries(Object.entries(entries).filter(([, e]) => e.rev > since)) };
  }

  get(key: StateKey): StateEntry | undefined {
    return this.load().entries[key];
  }

  /**
   * Save one part. `baseRev` is the change the writer started from (0 when it saw none): when the
   * part has moved on since, nothing is written and the current one is returned to merge with.
   */
  put(key: StateKey, baseRev: number, value: object, now = Date.now()): PutResult {
    const state = this.load();
    const current = state.entries[key];
    if (current && current.rev !== baseRev) return { ok: false, current };
    const rev = state.rev + 1;
    const next: StateFile = { ...state, rev, entries: { ...state.entries, [key]: { rev, value } } };
    this.backUpOncePerDay(now);
    this.write(this.file, JSON.stringify(next));
    this.state = next;
    for (const listener of this.listeners) listener(key);
    return { ok: true, rev };
  }

  /** What a browser had before it switched to the setup on the Mac. */
  saveDeviceCopy(copy: object, now = Date.now()): void {
    this.write(path.join(this.backupDir, `browser-${stamp(now)}.json`), JSON.stringify(copy));
    this.prune('browser-', KEEP_DEVICE_COPIES);
  }

  /** Called after each save. Returns a function that stops it. */
  onChange(listener: (key: StateKey) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

// api/state.ts is loaded through Vite and the alert watcher with the config, so this module can
// exist twice in one process. Both must use the same store.
const SHARED = Symbol.for('trading-terminal.state-store');

export function sharedStateStore(): StateStore {
  const g = globalThis as typeof globalThis & { [SHARED]?: StateStore };
  if (g[SHARED]?.dir !== defaultStateDir()) g[SHARED] = new StateStore();
  return g[SHARED]!;
}
