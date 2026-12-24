/**
 * WebSocket lifecycle regression tests (debug session: session-websocket-lifecycle).
 *
 * Uses a FakeWebSocket that behaves like the browser implementation in the ways
 * that matter here: construction starts in CONNECTING, close() is asynchronous
 * (onclose fires on a later task), and handlers are plain properties.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const updatePrice = vi.fn();
const handleConfirmation = vi.fn();

vi.mock('../../src/store/usePriceStore', () => ({
  usePriceStore: { getState: () => ({ updatePrice }) },
}));
vi.mock('../../src/store/useTradeStore', () => ({
  useTradeStore: { getState: () => ({ handleConfirmation }) },
}));
vi.mock('../../src/store/useAlertStore', () => ({
  useAlertStore: { getState: () => ({ evaluatePrice: vi.fn() }) },
}));

import { wsManager } from '../../src/lib/ws-manager';
import { useSessionStore } from '../../src/store/useSessionStore';

class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  readyState = FakeWebSocket.CONNECTING;
  onopen: ((ev: any) => void) | null = null;
  onmessage: ((ev: any) => void) | null = null;
  onclose: ((ev: any) => void) | null = null;
  onerror: ((ev: any) => void) | null = null;
  sent: any[] = [];

  constructor(public url: string) {
    FakeWebSocket.instances.push(this);
  }

  send(data: string) {
    if (this.readyState !== FakeWebSocket.OPEN) throw new Error('send on non-open socket');
    this.sent.push(JSON.parse(data));
  }

  close() {
    if (this.readyState === FakeWebSocket.CLOSING || this.readyState === FakeWebSocket.CLOSED) return;
    this.readyState = FakeWebSocket.CLOSING;
    // Browsers dispatch the close event asynchronously.
    setTimeout(() => {
      this.readyState = FakeWebSocket.CLOSED;
      this.onclose?.({ code: 1000 });
    }, 0);
  }

  // --- test helpers ---
  serverOpen() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.({});
  }
  serverClose(code = 1006) {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ code });
  }
  serverMessage(obj: unknown) {
    this.onmessage?.({ data: JSON.stringify(obj) });
  }
}

const live = () => FakeWebSocket.instances.filter(s => s.readyState === FakeWebSocket.OPEN || s.readyState === FakeWebSocket.CONNECTING);

function resetManager() {
  wsManager.disconnect(); // also clears pending batches/timers
  const m = wsManager as any;
  m.activeEpics.clear();
  m.reconnectAttempts = 0;
}

describe('WebSocketManager lifecycle', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', FakeWebSocket as any);
    FakeWebSocket.instances = [];
    updatePrice.mockClear();
    handleConfirmation.mockClear();
    useSessionStore.setState({ cst: 'cst-1', securityToken: 'tok-1', isAuthenticated: true, environment: 'DEMO' });
    resetManager();
    FakeWebSocket.instances = [];
  });

  afterEach(() => {
    resetManager();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  describe('B1: duplicate socket per login', () => {
    it('connect() then syncEnvironment() during CONNECTING leaves exactly one live socket and no stray reconnect', () => {
      wsManager.connect(); // effect 1 -> S1 (CONNECTING)
      wsManager.syncEnvironment(); // effect 2 -> disconnect S1, connect S2
      const s2 = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
      s2.serverOpen();

      // Let S1's async onclose fire and any reconnect timer elapse.
      vi.advanceTimersByTime(60_000);

      expect(live()).toHaveLength(1);
      expect(live()[0]).toBe(s2);
      // No third socket was created by a stray reconnect timer.
      expect(FakeWebSocket.instances.length).toBeLessThanOrEqual(2);
    });

    it('processes each streamed message exactly once after the login sequence', () => {
      wsManager.connect();
      wsManager.syncEnvironment();
      FakeWebSocket.instances.forEach(s => s.readyState === FakeWebSocket.CONNECTING && s.serverOpen());
      vi.advanceTimersByTime(60_000);
      // Open anything a stray reconnect may have created.
      FakeWebSocket.instances.forEach(s => s.readyState === FakeWebSocket.CONNECTING && s.serverOpen());

      updatePrice.mockClear();
      const quote = { destination: 'quote', payload: { epic: 'AAPL', bid: 100, ofr: 101, timestamp: 1 } };
      FakeWebSocket.instances.forEach(s => s.serverMessage(quote));

      expect(updatePrice).toHaveBeenCalledTimes(1);
    });

    it('never subscribes to trade confirmations (Capital.com does not stream them)', () => {
      wsManager.connect();
      const socket = FakeWebSocket.instances[0];
      socket.serverOpen();
      expect(socket.sent.some(m => m.destination === 'ping')).toBe(true); // the socket did send
      expect(socket.sent.map(m => m.destination)).not.toContain('confirms.subscribe');
    });

    it('connect() is a no-op while the socket is OPEN or CONNECTING for the same token/env', () => {
      wsManager.connect();
      wsManager.connect();
      expect(FakeWebSocket.instances).toHaveLength(1);
      FakeWebSocket.instances[0].serverOpen();
      wsManager.connect();
      expect(FakeWebSocket.instances).toHaveLength(1);
    });

    it('connect() with new tokens replaces the socket and ignores events from the old one', () => {
      wsManager.connect();
      const s1 = FakeWebSocket.instances[0];
      s1.serverOpen();

      useSessionStore.setState({ cst: 'cst-2', securityToken: 'tok-2' });
      wsManager.connect();
      const s2 = FakeWebSocket.instances[1];
      expect(s2).toBeDefined();
      expect(s1.readyState === FakeWebSocket.CLOSING || s1.readyState === FakeWebSocket.CLOSED).toBe(true);

      // A late message from the old socket must not reach the stores.
      s1.serverMessage({ destination: 'quote', payload: { epic: 'SPY', bid: 1, ofr: 2, timestamp: 1 } });
      expect(updatePrice).not.toHaveBeenCalled();

      // Old socket's close must not schedule a reconnect.
      vi.advanceTimersByTime(60_000);
      expect(FakeWebSocket.instances).toHaveLength(2);
    });

    it('B1a: disconnect() cancels a pending reconnect', () => {
      wsManager.connect();
      FakeWebSocket.instances[0].serverOpen();
      FakeWebSocket.instances[0].serverClose(1006); // unexpected drop -> reconnect scheduled
      wsManager.disconnect();
      vi.advanceTimersByTime(120_000);
      expect(FakeWebSocket.instances).toHaveLength(1);
    });

    it('disconnect() marks the stream as disconnected even though the old onclose is detached', () => {
      wsManager.connect();
      FakeWebSocket.instances[0].serverOpen();
      expect(useSessionStore.getState().isWsConnected).toBe(true);
      wsManager.disconnect();
      expect(useSessionStore.getState().isWsConnected).toBe(false);
    });
  });

  describe('B3: subscribe/unsubscribe batching', () => {
    const netSubscribed = (socket: FakeWebSocket, epic: string) => {
      let subscribed = false;
      for (const msg of socket.sent) {
        if (msg.destination === 'marketData.subscribe' && msg.payload.epics.includes(epic)) subscribed = true;
        if (msg.destination === 'marketData.unsubscribe' && msg.payload.epics.includes(epic)) subscribed = false;
      }
      return subscribed;
    };

    it('subscribe, unsubscribe, subscribe within one batch window leaves the server subscribed', () => {
      wsManager.connect();
      const s = FakeWebSocket.instances[0];
      s.serverOpen();

      wsManager.subscribe('SPY');
      wsManager.unsubscribe('SPY');
      wsManager.subscribe('SPY');
      vi.advanceTimersByTime(200);

      expect((wsManager as any).activeEpics.get('SPY')).toBe(1);
      expect(netSubscribed(s, 'SPY')).toBe(true);
    });

    it('unsubscribe after subscribe within one batch window leaves the server unsubscribed', () => {
      wsManager.connect();
      const s = FakeWebSocket.instances[0];
      s.serverOpen();

      wsManager.subscribe('QQQ');
      vi.advanceTimersByTime(100); // server now subscribed
      wsManager.unsubscribe('QQQ');
      wsManager.subscribe('QQQ');
      wsManager.unsubscribe('QQQ');
      vi.advanceTimersByTime(200);

      expect((wsManager as any).activeEpics.has('QQQ')).toBe(false);
      expect(netSubscribed(s, 'QQQ')).toBe(false);
    });

    it('never sends an empty subscribe/unsubscribe batch', () => {
      wsManager.connect();
      const s = FakeWebSocket.instances[0];
      s.serverOpen();
      wsManager.subscribe('IWM');
      wsManager.unsubscribe('IWM');
      wsManager.subscribe('IWM');
      vi.advanceTimersByTime(200);
      const batches = s.sent.filter(m => m.destination === 'marketData.subscribe' || m.destination === 'marketData.unsubscribe');
      batches.forEach(b => expect(b.payload.epics.length).toBeGreaterThan(0));
    });
  });

  describe('opened over plain http by a Tailscale name (no crypto.randomUUID)', () => {
    it('still pings, subscribes and unsubscribes, with UUID-shaped correlation ids', () => {
      const real = globalThis.crypto;
      vi.stubGlobal('crypto', { getRandomValues: (b: Uint8Array) => real.getRandomValues(b) });
      expect((globalThis as any).crypto.randomUUID).toBeUndefined();

      wsManager.connect();
      const s = FakeWebSocket.instances[0];
      s.serverOpen();
      wsManager.subscribe('SPY');
      vi.advanceTimersByTime(200);
      wsManager.unsubscribe('SPY');
      vi.advanceTimersByTime(200);

      const dests = s.sent.map(m => m.destination);
      expect(dests).toContain('ping');
      expect(dests).toContain('marketData.subscribe');
      expect(dests).toContain('marketData.unsubscribe');
      const ids = s.sent.map(m => m.correlationId);
      ids.forEach(id => expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/));
      expect(new Set(ids).size).toBe(ids.length);
    });
  });

  describe('Reconnect backoff and streaming keep-alive', () => {
    it('backs off exponentially when the server opens then immediately closes', () => {
      wsManager.connect();
      FakeWebSocket.instances[0].serverOpen();
      FakeWebSocket.instances[0].serverClose(1006);

      vi.advanceTimersByTime(1_000); // first retry after 1s
      expect(FakeWebSocket.instances).toHaveLength(2);
      FakeWebSocket.instances[1].serverOpen();
      FakeWebSocket.instances[1].serverClose(1006);

      vi.advanceTimersByTime(1_999);
      expect(FakeWebSocket.instances).toHaveLength(2); // must NOT retry after only ~1s again
      vi.advanceTimersByTime(1);
      expect(FakeWebSocket.instances).toHaveLength(3);
    });

    it('resets the backoff once the connection has been stable', () => {
      wsManager.connect();
      FakeWebSocket.instances[0].serverOpen();
      FakeWebSocket.instances[0].serverClose(1006);
      vi.advanceTimersByTime(1_000);
      FakeWebSocket.instances[1].serverOpen();
      vi.advanceTimersByTime(30_000); // stable
      FakeWebSocket.instances[1].serverClose(1006);
      vi.advanceTimersByTime(1_000);
      expect(FakeWebSocket.instances).toHaveLength(3);
    });

    it('sends a streaming ping periodically and stops after close', () => {
      wsManager.connect();
      const s = FakeWebSocket.instances[0];
      s.serverOpen();
      const pings = () => s.sent.filter(m => m.destination === 'ping').length;
      expect(pings()).toBe(1);

      // Capital.com cuts a connection after 5 silent minutes: a ping must go out before that.
      vi.advanceTimersByTime(4 * 60_000);
      expect(pings()).toBe(2);
      vi.advanceTimersByTime(4 * 60_000);
      expect(pings()).toBe(3);

      wsManager.disconnect();
      vi.advanceTimersByTime(20 * 60_000);
      expect(pings()).toBe(3);
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe('a connection that dies without a close event', () => {
    const wsUp = () => useSessionStore.getState().isWsConnected;
    const pings = (s: FakeWebSocket) => s.sent.filter(m => m.destination === 'ping').length;
    const open = (answers = true) => {
      wsManager.connect();
      const s = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
      s.serverOpen();
      if (answers) s.serverMessage({ status: 'OK', destination: 'ping', payload: {} });
      return s;
    };

    it('is noticed within 16 s, marked disconnected and reconnected', () => {
      wsManager.subscribe('AAPL');
      const s = open();
      expect(wsUp()).toBe(true);
      vi.advanceTimersByTime(9_000);
      expect(pings(s)).toBe(1); // only the opening ping
      vi.advanceTimersByTime(2_000);
      expect(pings(s)).toBe(2); // silent for 10 s: asked
      expect(wsUp()).toBe(true);
      vi.advanceTimersByTime(5_000);
      expect(wsUp()).toBe(false);
      vi.advanceTimersByTime(1_000);
      const next = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
      expect(next).not.toBe(s);
      next.serverOpen();
      vi.advanceTimersByTime(100);
      expect(wsUp()).toBe(true);
      expect(next.sent.some(m => m.destination === 'marketData.subscribe' && m.payload.epics.includes('AAPL'))).toBe(true);
      // The dead socket can no longer touch anything.
      s.serverClose();
      expect(wsUp()).toBe(true);
    });

    it('a quiet market whose server answers stays connected', () => {
      const s = open();
      for (let i = 0; i < 60; i++) {
        const before = pings(s);
        vi.advanceTimersByTime(1_000);
        if (pings(s) > before) s.serverMessage({ status: 'OK', destination: 'ping', payload: {} });
      }
      expect(wsUp()).toBe(true);
      expect(FakeWebSocket.instances).toHaveLength(1);
    });

    it('ticks count as life: no extra pings while prices flow', () => {
      const s = open();
      for (let i = 0; i < 60; i++) {
        vi.advanceTimersByTime(1_000);
        s.serverMessage({ destination: 'quote', payload: { epic: 'AAPL', bid: 1, ofr: 2, timestamp: 1 } });
      }
      expect(pings(s)).toBe(1);
    });

    it('never judges a server that has not answered a ping', () => {
      open(false);
      vi.advanceTimersByTime(60_000);
      expect(wsUp()).toBe(true);
      expect(FakeWebSocket.instances).toHaveLength(1);
    });
  });
});
