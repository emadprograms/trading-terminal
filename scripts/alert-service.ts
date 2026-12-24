import type { Logger } from 'vite';
import { phoneSettings, sendToPhone, showOnMac } from './alert-notify';
import { startAlertWatcher, type WatcherLog } from './alert-watcher';
import { isOpenOnThisMac } from './open-pages';
import { sharedStateStore } from './state-store';

/**
 * Runs the alert watcher for as long as the server listens. One per process: Vite makes a new
 * server when the config or .env.local changes, and the old watcher stops then.
 * ALERTS_IN_BACKGROUND=false in .env.local turns it off.
 */
const RUNNING = Symbol.for('trading-terminal.alert-watcher');
type Shared = typeof globalThis & { [RUNNING]?: () => void };

interface Listening {
  listening?: boolean;
  once(event: 'listening' | 'close', run: () => void): unknown;
}

export function runAlertWatcher(httpServer: Listening | null, logger: Pick<Logger, 'info' | 'warn'>): void {
  if (!httpServer) return;
  const log: WatcherLog = {
    info: (message) => logger.info(message, { timestamp: true }),
    warn: (message) => logger.warn(message, { timestamp: true }),
  };
  const shared = globalThis as Shared;
  let mine: (() => void) | undefined;

  const start = () => {
    shared[RUNNING]?.();
    if (process.env.ALERTS_IN_BACKGROUND === 'false') return;
    const phone = phoneSettings();
    if (phone && 'problem' in phone) log.warn(`[alerts] nothing is sent to the phone: ${phone.problem}.`);
    const failed = (err: unknown) => log.warn(`[alerts] ${err instanceof Error ? err.message : 'not announced'}`);
    try {
      mine = startAlertWatcher({
        store: sharedStateStore(),
        log,
        announce: (message) => {
          if (phone && 'url' in phone) sendToPhone(phone, message).catch(failed);
          if (!isOpenOnThisMac()) showOnMac(message).catch(failed);
        },
      });
      shared[RUNNING] = mine;
    } catch (err) {
      // The terminal itself must start whatever happens here.
      log.warn(`[alerts] not watching with the page closed: ${err instanceof Error ? err.message : err}`);
    }
  };

  if (httpServer.listening) start();
  else httpServer.once('listening', start);
  httpServer.once('close', () => {
    mine?.();
    if (shared[RUNNING] === mine) delete shared[RUNNING];
  });
}
