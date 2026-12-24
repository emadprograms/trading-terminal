import { useSessionStore } from '../store/useSessionStore';
import { usePriceStore } from '../store/usePriceStore';
import { newId } from './newId';

// WebSocket readyState values (spelled out so test doubles without the static
// constants still compare correctly).
const WS_CONNECTING = 0;
const WS_OPEN = 1;

const STREAMING_URL = 'wss://api-streaming-capital.backend-capital.com/connect';
/** Batch window for marketData.subscribe / marketData.unsubscribe. */
const BATCH_WINDOW_MS = 50;
/** A connection must stay up this long before the reconnect backoff resets. */
const STABLE_CONNECTION_MS = 10_000;
/**
 * Capital.com closes a streaming connection after 5 minutes with no messages in either
 * direction (open-api.capital.com, "Do you have any limitations on your API?"). Pinging exactly
 * every 5 minutes raced that cut-off on quiet markets; ping well inside it.
 */
const STREAMING_PING_INTERVAL_MS = 4 * 60 * 1000;

/**
 * A connection can die without a close event (Wi-Fi change, the Mac waking up, a router that drops
 * it): the socket still says OPEN while nothing arrives, which looks like a quiet market. After
 * this long without any message a ping asks whether the server is still there.
 */
export const SILENCE_CHECK_MS = 10_000;
/** No answer to that ping within this long: the connection is dead. */
export const PING_ANSWER_MS = 5_000;
const LIVENESS_TICK_MS = 1_000;

const noop = () => {};

export interface BufferedTick {
  bid: number;
  ofr: number;
  timestamp: number;
}

class WebSocketManager {
  private static instance: WebSocketManager;
  private socket: WebSocket | null = null;
  /** Identity of the session the current socket was opened for (env|cst|token). */
  private socketKey: string | null = null;
  private activeEpics: Map<string, number> = new Map();
  // Per-request tick buffers: epic -> (token -> ticks). Each sync owns its own
  // buffer, so concurrent syncs of one epic never reset or steal each other's ticks.
  private tickBuffers: Map<string, Map<number, BufferedTick[]>> = new Map();
  private nextTickBufferToken = 1;
  // Token behind the legacy setBuffering/getAndClearBuffer API (one per epic).
  private legacyBufferTokens: Map<string, number> = new Map();
  private reconnectAttempts: number = 0;
  private maxReconnectDelay = 30000;
  private baseReconnectDelay = 1000;

  // Pending subscribe/unsubscribe batches. An epic is never in both sets: the
  // most recent call wins, so sub -> unsub -> sub inside one window nets out to
  // "subscribed" (and vice versa) regardless of timer ordering.
  private pendingSubscribes: Set<string> = new Set();
  private pendingUnsubscribes: Set<string> = new Set();
  private batchTimeout: ReturnType<typeof setTimeout> | null = null;

  private onConnectListeners: Set<() => void> = new Set();
  private onDisconnectListeners: Set<() => void> = new Set();
  private onReconnectListeners: Set<() => void> = new Set();

  private reconnectTimeout: ReturnType<typeof setTimeout> | null = null;
  private stableTimeout: ReturnType<typeof setTimeout> | null = null;
  private pingInterval: ReturnType<typeof setInterval> | null = null;
  private livenessInterval: ReturnType<typeof setInterval> | null = null;
  /** When the current socket last delivered any message. */
  private lastMessageAt = 0;
  /** When an unanswered liveness ping was sent; null while none is waiting. */
  private livenessPingAt: number | null = null;
  /** This server answers pings (it answered one on this socket), so silence after one means dead. */
  private answersPings = false;

  private constructor() {
    if (typeof window !== 'undefined') {
      window.addEventListener('offline', () => {
        if (this.socket) {
          this.socket.close();
        }
      });

      window.addEventListener('online', () => {
        if (!this.isExplicitlyDisconnected && this.socket?.readyState !== WS_OPEN && this.socket?.readyState !== WS_CONNECTING) {
          this.clearReconnectTimer();
          this.reconnectAttempts = Math.max(1, this.reconnectAttempts);
          this.connect();
        }
      });
    }
  }

  public onConnect(cb: () => void): () => void {
    this.onConnectListeners.add(cb);
    return () => {
      this.onConnectListeners.delete(cb);
    };
  }

  public onDisconnect(cb: () => void): () => void {
    this.onDisconnectListeners.add(cb);
    return () => {
      this.onDisconnectListeners.delete(cb);
    };
  }

  public onReconnect(cb: () => void): () => void {
    this.onReconnectListeners.add(cb);
    return () => {
      this.onReconnectListeners.delete(cb);
    };
  }

  public static getInstance(): WebSocketManager {
    if (!WebSocketManager.instance) {
      WebSocketManager.instance = new WebSocketManager();
    }
    return WebSocketManager.instance;
  }

  /**
   * Opens the streaming connection for the current session.
   *
   * Idempotent: a no-op while the current socket is OPEN or CONNECTING for the
   * same environment + tokens. Otherwise the previous socket's handlers are
   * detached before it is closed, so its (asynchronous) close event can never
   * schedule a reconnect or deliver messages into the stores.
   */
  public connect(): void {
    const { cst, securityToken, environment } = useSessionStore.getState();

    if (!cst || !securityToken) {
      console.warn('[WSManager] Missing tokens, skipping connection');
      return;
    }

    const key = `${environment}|${cst}|${securityToken}`;
    const state = this.socket?.readyState;
    if (this.socket && this.socketKey === key && (state === WS_OPEN || state === WS_CONNECTING)) {
      this.isExplicitlyDisconnected = false;
      return;
    }

    this.clearReconnectTimer();
    this.teardownSocket();
    this.isExplicitlyDisconnected = false;

    const socket = new WebSocket(STREAMING_URL);
    // Assign before wiring handlers: every handler checks it still owns the manager.
    this.socket = socket;
    this.socketKey = key;

    socket.onopen = () => {
      if (socket !== this.socket) return;
      this.clearReconnectTimer();
      useSessionStore.getState().setIsWsConnected(true);

      if (this.reconnectAttempts > 0) {
        this.onReconnectListeners.forEach(cb => {
          try {
            cb();
          } catch (e) {
            console.error('[WSManager] Error in onReconnect listener:', e);
          }
        });
      }

      // Only forgive past failures once the connection has proven stable; a server
      // that accepts then immediately drops us (e.g. expired CST) must back off.
      this.clearStableTimer();
      this.stableTimeout = setTimeout(() => {
        this.stableTimeout = null;
        if (socket === this.socket) this.reconnectAttempts = 0;
      }, STABLE_CONNECTION_MS);

      this.sendPing();
      this.startPingInterval();
      this.startLivenessCheck(socket);

      // No trade confirmations here: Capital.com streams only market data (marketData.*,
      // OHLCMarketData.*, ping) and refuses confirms.subscribe with BAD_REQUEST. Order outcomes
      // are read from GET /confirms right after each order (useTradeStore / dealTracker).

      // Auto-resubscribe to active epics upon (re)connection
      Array.from(this.activeEpics.keys()).forEach(epic => {
        this.queueSubscribe(epic);
      });

      // Notify connection listeners
      this.onConnectListeners.forEach(cb => {
        try {
          cb();
        } catch (e) {
          console.error('[WSManager] Error in onConnect listener:', e);
        }
      });
    };

    socket.onmessage = (event) => {
      if (socket !== this.socket) return;
      this.lastMessageAt = Date.now();
      this.livenessPingAt = null;
      this.handleMessage(event.data);
    };

    socket.onclose = (event) => {
      if (socket !== this.socket) return;
      this.handleLostConnection();
    };

    socket.onerror = (error) => {
      if (socket !== this.socket) return;
      console.error('[WSManager] WebSocket error:', error);
    };
  }

  /** The stream is gone (closed, or dead without a close event): say so and try again. */
  private handleLostConnection(): void {
    this.clearStableTimer();
    this.clearPingInterval();
    this.clearLivenessCheck();
    useSessionStore.getState().setIsWsConnected(false);
    if (this.isExplicitlyDisconnected) return;
    this.onDisconnectListeners.forEach(cb => {
      try {
        cb();
      } catch (e) {
        console.error('[WSManager] Error in onDisconnect listener:', e);
      }
    });
    this.scheduleReconnect();
  }

  private startLivenessCheck(socket: WebSocket): void {
    this.clearLivenessCheck();
    this.lastMessageAt = Date.now();
    this.answersPings = false;
    this.livenessInterval = setInterval(() => {
      if (socket !== this.socket || !this.answersPings) return;
      const now = Date.now();
      if (this.livenessPingAt !== null) {
        if (now - this.livenessPingAt < PING_ANSWER_MS) return;
        console.warn('[WSManager] The stream stopped answering; reconnecting.');
        this.teardownSocket();
        this.handleLostConnection();
      } else if (now - this.lastMessageAt >= SILENCE_CHECK_MS) {
        this.livenessPingAt = now;
        this.sendPing();
      }
    }, LIVENESS_TICK_MS);
  }

  private clearLivenessCheck(): void {
    if (this.livenessInterval !== null) {
      clearInterval(this.livenessInterval);
      this.livenessInterval = null;
    }
    this.livenessPingAt = null;
  }

  /** Detach and close the current socket and stop every per-socket timer. */
  private teardownSocket(): void {
    const old = this.socket;
    this.socket = null;
    this.socketKey = null;
    this.clearStableTimer();
    this.clearPingInterval();
    this.clearLivenessCheck();
    this.clearBatches();
    if (old) {
      old.onopen = noop;
      old.onmessage = noop;
      old.onclose = noop;
      old.onerror = noop;
      try {
        old.close();
      } catch (e) {
        console.warn('[WSManager] Error closing previous socket:', e);
      }
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimeout !== null) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
  }

  private clearStableTimer(): void {
    if (this.stableTimeout !== null) {
      clearTimeout(this.stableTimeout);
      this.stableTimeout = null;
    }
  }

  private clearPingInterval(): void {
    if (this.pingInterval !== null) {
      clearInterval(this.pingInterval);
      this.pingInterval = null;
    }
  }

  private clearBatches(): void {
    if (this.batchTimeout !== null) {
      clearTimeout(this.batchTimeout);
      this.batchTimeout = null;
    }
    // A fresh socket resubscribes every active epic on open, so queued work for
    // the old socket is obsolete.
    this.pendingSubscribes.clear();
    this.pendingUnsubscribes.clear();
  }

  private startPingInterval(): void {
    this.clearPingInterval();
    this.pingInterval = setInterval(() => this.sendPing(), STREAMING_PING_INTERVAL_MS);
  }

  private getTokens() {
    const { cst, securityToken } = useSessionStore.getState();
    return { cst, securityToken };
  }

  /** Streaming keep-alive (also the first frame after open). */
  private sendPing(): void {
    const { cst, securityToken } = this.getTokens();
    if (!cst || !securityToken) return;
    this.send({
      destination: 'ping',
      correlationId: newId(),
      cst,
      securityToken,
    });
  }

  public handleMessage(data: string): void {
    try {
      const message = JSON.parse(data);
      if (message.destination === 'ping' && message.status === 'OK') this.answersPings = true;
      
      if (message.destination === 'quote' && message.payload) {
        const { epic, bid, ofr, timestamp } = message.payload;

        // Buffers only feed candle stitching in syncTicker; the live price and
        // alert evaluation keep flowing for every consumer while a sync runs.
        const buffers = this.tickBuffers.get(epic);
        if (buffers) {
          buffers.forEach(buffer => buffer.push({ bid, ofr, timestamp }));
        }

        // Price alerts are evaluated by the alert engine (useAlertStore), which
        // listens to usePriceStore -- no per-tick import or circular dependency.
        usePriceStore.getState().updatePrice(epic, bid, ofr, timestamp);
      }

      if (message.status === 'ERROR' || message.type === 'error') {
        // Capital.com puts the code in the payload: {"status":"ERROR","payload":{"errorCode":...}}
        const code = message.payload?.errorCode || message.errorCode || message.message || 'unknown error';
        console.error(`[WSManager] API Error on ${message.destination || 'request'} (correlationId ${message.correlationId ?? 'none'}): ${code}`);
      }
    } catch (e) {
      console.error('[WSManager] Failed to parse message:', e);
    }
  }

  /**
   * Starts a private tick buffer for `epic` and returns its token. Every quote
   * received for the epic is copied into every open buffer until it is ended.
   */
  public beginTickBuffer(epic: string): number {
    const token = this.nextTickBufferToken++;
    let buffers = this.tickBuffers.get(epic);
    if (!buffers) {
      buffers = new Map();
      this.tickBuffers.set(epic, buffers);
    }
    buffers.set(token, []);
    return token;
  }

  /** Closes the buffer identified by `token` and returns its ticks (empty if unknown/already ended). */
  public endTickBuffer(epic: string, token: number): BufferedTick[] {
    const buffers = this.tickBuffers.get(epic);
    const ticks = buffers?.get(token) ?? [];
    if (buffers) {
      buffers.delete(token);
      if (buffers.size === 0) this.tickBuffers.delete(epic);
    }
    return ticks;
  }

  public isBuffering(epic: string): boolean {
    return (this.tickBuffers.get(epic)?.size ?? 0) > 0;
  }

  /** @deprecated single-slot legacy API; use beginTickBuffer/endTickBuffer. */
  public setBuffering(epic: string, enabled: boolean): void {
    const existing = this.legacyBufferTokens.get(epic);
    if (existing !== undefined) {
      this.endTickBuffer(epic, existing);
      this.legacyBufferTokens.delete(epic);
    }
    if (enabled) {
      this.legacyBufferTokens.set(epic, this.beginTickBuffer(epic));
    }
  }

  /** @deprecated drains the legacy buffer; only touches the buffer opened via setBuffering. */
  public getAndClearBuffer(epic: string): BufferedTick[] {
    const token = this.legacyBufferTokens.get(epic);
    if (token === undefined) return [];
    const buffer = this.tickBuffers.get(epic)?.get(token);
    if (!buffer) return [];
    const ticks = buffer.splice(0, buffer.length);
    return ticks;
  }

  /** Queue a server-side subscribe; cancels a pending unsubscribe for the same epic. */
  private queueSubscribe(epic: string) {
    this.pendingUnsubscribes.delete(epic);
    // While not OPEN, onopen resubscribes every active epic.
    if (this.socket?.readyState !== WS_OPEN) return;
    this.pendingSubscribes.add(epic);
    this.scheduleBatchFlush();
  }

  /** Queue a server-side unsubscribe; cancels a pending subscribe for the same epic. */
  private queueUnsubscribe(epic: string) {
    this.pendingSubscribes.delete(epic);
    if (this.socket?.readyState !== WS_OPEN) return;
    this.pendingUnsubscribes.add(epic);
    this.scheduleBatchFlush();
  }

  private scheduleBatchFlush() {
    if (this.batchTimeout !== null) return;
    this.batchTimeout = setTimeout(() => this.flushBatches(), BATCH_WINDOW_MS);
  }

  private flushBatches() {
    this.batchTimeout = null;
    const unsubscribes = Array.from(this.pendingUnsubscribes);
    const subscribes = Array.from(this.pendingSubscribes);
    this.pendingUnsubscribes.clear();
    this.pendingSubscribes.clear();

    const { cst, securityToken } = this.getTokens();
    if (!cst || !securityToken) return;

    // The two sets are disjoint, so their relative order cannot change the outcome.
    if (unsubscribes.length > 0) {
      this.send({
        destination: 'marketData.unsubscribe',
        correlationId: newId(),
        cst,
        securityToken,
        payload: { epics: unsubscribes }
      });
    }
    if (subscribes.length > 0) {
      this.send({
        destination: 'marketData.subscribe',
        correlationId: newId(),
        cst,
        securityToken,
        payload: { epics: subscribes }
      });
    }
  }

  public subscribe(epic: string, bufferFirst = false): void {
    if (bufferFirst) {
      this.setBuffering(epic, true);
    }

    const count = this.activeEpics.get(epic) || 0;
    this.activeEpics.set(epic, count + 1);

    if (count === 0) {
      this.queueSubscribe(epic);
    }
  }

  public unsubscribe(epic: string): void {
    const count = this.activeEpics.get(epic) || 0;
    if (count <= 1) {
      this.activeEpics.delete(epic);
      this.queueUnsubscribe(epic);
    } else {
      this.activeEpics.set(epic, count - 1);
    }
  }

  private send(payload: any): void {
    if (this.socket?.readyState === WS_OPEN) {
      this.socket.send(JSON.stringify(payload));
    }
  }

  private scheduleReconnect(): void {
    this.clearReconnectTimer();
    const delay = Math.min(
      this.baseReconnectDelay * Math.pow(2, this.reconnectAttempts),
      this.maxReconnectDelay
    );
    this.reconnectTimeout = setTimeout(() => {
      this.reconnectTimeout = null;
      this.reconnectAttempts++;
      this.connect();
    }, delay);
  }

  private isExplicitlyDisconnected: boolean = false;

  /** Close the stream and cancel any pending reconnect, ping or batch. */
  public disconnect(): void {
    this.isExplicitlyDisconnected = true;
    this.clearReconnectTimer();
    const hadSocket = this.socket !== null;
    this.teardownSocket();
    if (hadSocket) {
      // The detached onclose will not run, so publish the state here.
      useSessionStore.getState().setIsWsConnected(false);
    }
  }

  /**
   * Force a fresh connection (new socket) and resubscribe all active epics.
   * Used after an account switch, where tokens are unchanged but the session's
   * account context is.
   */
  public restart(): void {
    this.disconnect();
    this.connect();
  }

  /** @deprecated use restart(); kept for existing callers. */
  public syncEnvironment(): void {
    this.restart();
  }
}

export const wsManager = WebSocketManager.getInstance();

if (typeof window !== 'undefined') {
  (window as any).wsManager = wsManager;
}
