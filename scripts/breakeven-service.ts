import type { Logger } from 'vite';
import { showOnMac } from './alert-notify';
import { sharedBreakeven } from './breakeven-ledger';
import { startBreakevenWatcher } from './breakeven-watcher';
import { isOpenOnThisMac } from './open-pages';
import { sharedStateStore } from './state-store';

/**
 * Runs automatic breakeven for as long as the server listens, one per process, like the alert
 * watcher (alert-service.ts). Its messages go to the open page or to the Mac, never to the phone:
 * that would send the trade through another company's server.
 */
const RUNNING = Symbol.for('trading-terminal.breakeven-watcher');
type Shared = typeof globalThis & { [RUNNING]?: () => void };

interface Listening {
  listening?: boolean;
  once(event: 'listening' | 'close', run: () => void): unknown;
}

export function runBreakevenWatcher(httpServer: Listening | null, logger: Pick<Logger, 'info' | 'warn'>): void {
  if (!httpServer) return;
  const log = {
    info: (message: string) => logger.info(message, { timestamp: true }),
    warn: (message: string) => logger.warn(message, { timestamp: true }),
  };
  const shared = globalThis as Shared;
  let mine: (() => void) | undefined;

  const start = () => {
    shared[RUNNING]?.();
    try {
      const breakeven = sharedBreakeven();
      const watcher = startBreakevenWatcher({
        store: sharedStateStore(),
        ledger: breakeven.ledger,
        log,
        announce: (message) => {
          if (!isOpenOnThisMac()) showOnMac(message, undefined, undefined, 'Automatic breakeven').catch(() => log.warn('[breakeven] macOS did not show the notification.'));
        },
      });
      breakeven.status = watcher.status;
      shared[RUNNING] = mine = () => {
        watcher.stop();
        breakeven.status = () => ({ on: false, problem: 'it is not running on the Mac' });
      };
    } catch (err) {
      // The terminal itself must start whatever happens here.
      log.warn(`[breakeven] not running: ${err instanceof Error ? err.message : err}`);
    }
  };

  if (httpServer.listening) start();
  else httpServer.once('listening', start);
  httpServer.once('close', () => {
    if (shared[RUNNING] !== mine) return;
    mine?.();
    delete shared[RUNNING];
  });
}
