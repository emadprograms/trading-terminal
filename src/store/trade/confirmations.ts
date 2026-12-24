import { toast } from 'sonner';
import { tradeApi } from '../../services/trade';
import { deliverDealConfirmation } from '../dealTracker';
import { confirmationKeys, evaluateConfirmation, normalizeConfirmation } from '../orderConfirmation';
import { isRecentlyClosed } from '../tradeSync';
import { type TradeState, type TradeGet, type TradeSet, tradeGeneration } from './state';

/** Confirmations of new orders: reading the broker's verdict and applying it once. */

const BUFFER_TTL = 30000; // 30 seconds
/**
 * Waits between reads of GET /confirms for a new order's verdict, after the first read, which goes
 * out as soon as the order POST is answered. Capital.com's stream has no confirmations, so this
 * poll is the only way to learn ACCEPTED / REJECTED. On Demo the verdict was there on the first
 * read every time; the back-off covers a slow broker.
 */
export const ORDER_CONFIRM_POLL_DELAYS = [150, 350, 500, 1000, 2000, 4000];
const PROCESSED_CONFIRMATION_TTL = 60 * 60 * 1000; // remember processed confirmations for 1h

export const confirmationActions = (set: TradeSet, get: TradeGet): Pick<TradeState, 'addPendingOrder' | 'startWatchdog' | 'updateOrderStatus' | 'handleConfirmation' | 'applyConfirmation'> => ({
  addPendingOrder: (dealReference, order) => {
    const existing = get().pendingOrders[dealReference];
    if (existing && existing.status !== 'PENDING') {
      // Already confirmed: re-registering must not reset it to PENDING (that would re-open it to duplicates)
      console.warn(`[TradeStore] Ignoring re-registration of already ${existing.status} order ${dealReference}`);
      return;
    }

    const buffered = get().confirmationBuffer[dealReference];
    set((state) => {
      const newBuffer = { ...state.confirmationBuffer };
      delete newBuffer[dealReference];
      return {
        pendingOrders: {
          ...state.pendingOrders,
          [dealReference]: { ...order, status: 'PENDING' },
        },
        confirmationBuffer: newBuffer,
      };
    });

    if (buffered) {
      // The WS confirmation beat the HTTP response: process it exactly like a late one.
      get().applyConfirmation(dealReference, buffered);
      return;
    }

    get().startWatchdog(dealReference);
  },

  startWatchdog: (dealReference) => {
    const existing = get().watchdogTimers[dealReference];
    if (existing) clearTimeout(existing);

    // Capital.com does not push confirmations, so the outcome is read from GET /confirms:
    // at once (on Demo it was ready on the first read in every test), then on the
    // ORDER_CONFIRM_POLL_DELAYS back-off while it is not there yet.
    const generation = tradeGeneration;
    const stillPending = () => get().pendingOrders[dealReference]?.status === 'PENDING';
    const finish = (reread: boolean) => {
      set(state => {
        if (!(dealReference in state.watchdogTimers)) return {};
        const timers = { ...state.watchdogTimers };
        delete timers[dealReference];
        return { watchdogTimers: timers };
      });
      // The confirmation has no stop/limit levels; the positions snapshot does (and it
      // settles an order whose confirmation never came). Tested on Demo: the snapshot
      // lists a position as soon as its confirmation is ACCEPTED.
      if (reread) void get().syncPositions();
    };
    const schedule = (delay: number, attempt: number) => {
      const timer = setTimeout(() => void poll(attempt), delay);
      set(state => ({ watchdogTimers: { ...state.watchdogTimers, [dealReference]: timer } }));
    };
    const poll = async (attempt: number) => {
      if (generation !== tradeGeneration) return;
      if (!stillPending()) return finish(false);
      try {
        const confirmation = await tradeApi.getConfirmation(dealReference);
        // A late answer for a previous environment/account must not be applied here.
        if (generation !== tradeGeneration) return;
        get().handleConfirmation({ ...confirmation, dealReference: confirmation.dealReference || dealReference });
      } catch (error) {
        if (generation !== tradeGeneration) return;
        // Normal if the broker has not filed the outcome yet: try again shortly.
        console.warn(`[OrderConfirm] No confirmation for ${dealReference} yet (read ${attempt + 1}):`, error);
      }
      if (!stillPending()) return finish(true);
      const delay = ORDER_CONFIRM_POLL_DELAYS[attempt];
      if (delay === undefined) return finish(true); // out of reads: the snapshot decides
      schedule(delay, attempt + 1);
    };
    schedule(0, 0);
  },

  updateOrderStatus: (dealReference, status, details) => 
    set((state) => {
      const order = state.pendingOrders[dealReference];
      if (!order) return { ...state, };

      return {
        
        pendingOrders: {
          ...state.pendingOrders,
          [dealReference]: {
            ...order,
            status,
            ...details,
          },
        },
      };
    }),

  handleConfirmation: (rawPayload: any) => {
    if (rawPayload.dealStatus === 'REJECTED' || rawPayload.status === 'REJECTED') {
      console.warn('[DEBUG-PAYLOAD] Rejected confirmation payload:', JSON.stringify(rawPayload, null, 2));
    }

    // Normalize Capital.com payload (dealStatus/level/affectedDeals, friendly rejection reasons)
    const payload = normalizeConfirmation(rawPayload);

    const { dealReference } = payload;
    if (!dealReference) {
      console.warn('[TradeStore] Confirmation without dealReference ignored');
      return;
    }

    // The verdict on a close / cancel / amendment that is being tracked.
    if (deliverDealConfirmation(payload)) return;

    const timer = get().watchdogTimers[dealReference];
    if (timer) {
      clearTimeout(timer);
      set((state) => {
        const newTimers = { ...state.watchdogTimers };
        delete newTimers[dealReference];
        return { watchdogTimers: newTimers };
      });
    }

    if (!get().pendingOrders[dealReference]) {
      if (get().confirmationBuffer[dealReference]) {
        console.info(`[TradeStore] Duplicate buffered confirmation for ${dealReference} ignored`);
        return;
      }
      // The WS confirmation beat the HTTP response: hold it until addPendingOrder registers the order.
      set((state) => ({
        confirmationBuffer: {
          ...state.confirmationBuffer,
          [dealReference]: { ...payload, receivedAt: Date.now() },
        },
      }));

      setTimeout(() => {
        set((s) => {
          if (s.confirmationBuffer[dealReference]) {
            const cleanedBuffer = { ...s.confirmationBuffer };
            delete cleanedBuffer[dealReference];
            return { confirmationBuffer: cleanedBuffer };
          }
          return s;
        });
      }, BUFFER_TTL);
      return;
    }

    get().applyConfirmation(dealReference, payload);
  },

  applyConfirmation: (dealReference, confirmation) => {
    const state = get();
    const order = state.pendingOrders[dealReference];
    if (!order) return;

    // Idempotent per dealReference / dealId: duplicates (e.g. duplicated WS frames, a watchdog
    // poll racing the WS) must not toast twice or (re)create positions.
    const keys = confirmationKeys(dealReference, confirmation);
    if (order.status !== 'PENDING' || keys.some(key => state.processedConfirmations[key])) {
      console.info(`[TradeStore] Duplicate confirmation for ${dealReference} ignored (order is ${order.status})`);
      return;
    }

    const outcome = evaluateConfirmation(order, confirmation, state.positions);
    const now = Date.now();

    set((s) => {
      const processed: Record<string, number> = {};
      Object.entries(s.processedConfirmations).forEach(([key, at]) => {
        if (now - at < PROCESSED_CONFIRMATION_TTL) processed[key] = at;
      });
      keys.forEach(key => { processed[key] = now; });

      // A first-time but late confirmation (e.g. watchdog) must not re-open a deal that the
      // broker has meanwhile accepted a close for.
      const position = outcome.position && !isRecentlyClosed(outcome.position.dealId)
        ? outcome.position
        : undefined;
      const current = s.pendingOrders[dealReference] ?? order;
      return {
        processedConfirmations: processed,
        pendingOrders: {
          ...s.pendingOrders,
          [dealReference]: { ...current, ...outcome.orderPatch },
        },
        positions: position && !s.positions.some(p => p.dealId === position.dealId)
          ? [...s.positions, position]
          : s.positions,
      };
    });

    if (outcome.orderPatch.status === 'REJECTED') {
      console.error(`[TradeStore] Order ${dealReference} rejected:`, confirmation);
    }
    outcome.notices.forEach(notice => toast[notice.kind](notice.message));

    if (outcome.reconcile) {
      // e.g. the fill reduced/netted an existing position: let the broker state decide
      setTimeout(() => { get().syncPositions(); }, 0);
    }
  },
});
