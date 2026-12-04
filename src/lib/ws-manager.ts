import { useSessionStore } from '../store/useSessionStore';
import { usePriceStore } from '../store/usePriceStore';
import { useTradeStore } from '../store/useTradeStore';

export interface BufferedTick {
  bid: number;
  ofr: number;
  timestamp: number;
}

class WebSocketManager {
  private static instance: WebSocketManager;
  private socket: WebSocket | null = null;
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

  private pendingSubscribes: Set<string> = new Set();
  private subscribeTimeout: number | null = null;
  private pendingUnsubscribes: Set<string> = new Set();
  private unsubscribeTimeout: number | null = null;

  private onConnectListeners: Set<() => void> = new Set();
  private onDisconnectListeners: Set<() => void> = new Set();
  private onReconnectListeners: Set<() => void> = new Set();

  private reconnectTimeout: number | null = null;

  private constructor() {
    if (typeof window !== 'undefined') {
      window.addEventListener('offline', () => {
        console.log('[WSManager] Network offline detected');
        if (this.socket) {
          this.socket.close();
        }
      });

      window.addEventListener('online', () => {
        console.log('[WSManager] Network online detected');
        if (!this.isExplicitlyDisconnected && this.socket?.readyState !== WebSocket.OPEN && this.socket?.readyState !== WebSocket.CONNECTING) {
          if (this.reconnectTimeout !== null) {
            window.clearTimeout(this.reconnectTimeout);
            this.reconnectTimeout = null;
          }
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

  public connect(): void {
    const { cst, securityToken, environment } = useSessionStore.getState();

    if (!cst || !securityToken) {
      console.warn('[WSManager] Missing tokens, skipping connection');
      return;
    }

    this.isExplicitlyDisconnected = false;
    const url = 'wss://api-streaming-capital.backend-capital.com/connect';

    console.log(`[WSManager] Connecting to ${url}...`);
    this.socket = new WebSocket(url);

    this.socket.onopen = () => {
      console.log('[WSManager] Connection established');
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
      
      this.reconnectAttempts = 0;
      this.authenticate(cst, securityToken);
      
      this.subscribeToConfirmations();

      // Auto-resubscribe to active epics upon reconnection
      Array.from(this.activeEpics.keys()).forEach(epic => {
        console.log(`[WSManager] Auto-resubscribing to ${epic}`);
        this._sendSubscribe(epic);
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

    this.socket.onmessage = (event) => {
      this.handleMessage(event.data);
    };

    this.socket.onclose = (event) => {
      console.log(`[WSManager] Connection closed. Code: ${event.code}`);
      useSessionStore.getState().setIsWsConnected(false);
      if (!this.isExplicitlyDisconnected) {
        this.onDisconnectListeners.forEach(cb => {
          try {
            cb();
          } catch (e) {
            console.error('[WSManager] Error in onDisconnect listener:', e);
          }
        });
        this.scheduleReconnect();
      }
    };

    this.socket.onerror = (error) => {
      console.error('[WSManager] WebSocket error:', error);
    };
  }

  private getTokens() {
    const { cst, securityToken } = useSessionStore.getState();
    return { cst, securityToken };
  }

  private authenticate(cst: string, securityToken: string): void {
    const authPayload = {
      destination: 'ping',
      correlationId: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(),
      cst,
      securityToken,
    };
    this.send(authPayload);
  }

  private subscribeToConfirmations(): void {
    const { cst, securityToken } = this.getTokens();
    if (!cst || !securityToken) return;

    this.send({
      destination: 'confirms.subscribe',
      correlationId: crypto.randomUUID(),
      cst,
      securityToken,
      payload: {}
    });
  }

  public handleMessage(data: string): void {
    try {
      const message = JSON.parse(data);
      
      if (message.destination === 'quote' && message.payload) {
        const { epic, bid, ofr, timestamp } = message.payload;

        // Buffers only feed candle stitching in syncTicker; the live price and
        // alert evaluation keep flowing for every consumer while a sync runs.
        const buffers = this.tickBuffers.get(epic);
        if (buffers) {
          buffers.forEach(buffer => buffer.push({ bid, ofr, timestamp }));
        }

        usePriceStore.getState().updatePrice(epic, bid, ofr, timestamp);

        // Evaluate alerts with the new price
        import('../store/useAlertStore').then(({ useAlertStore }) => {
           useAlertStore.getState().evaluatePrice(epic, bid);
        });
      }

      if (message.destination === 'confirms' && message.payload) {
        useTradeStore.getState().handleConfirmation(message.payload);
      }
      
      if (message.status === 'ERROR' || message.type === 'error') {
        console.error('[WSManager] API Error:', message.errorCode || message.message);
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

  private _sendSubscribe(epic: string) {
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.pendingSubscribes.add(epic);
      if (this.subscribeTimeout === null) {
        this.subscribeTimeout = window.setTimeout(() => {
          const epics = Array.from(this.pendingSubscribes);
          this.pendingSubscribes.clear();
          this.subscribeTimeout = null;
          
          const { cst, securityToken } = this.getTokens();
          if (!cst || !securityToken) return;
          
          console.log(`[WSManager] Batch subscribing to: ${epics.join(', ')}`);
          this.send({
            destination: 'marketData.subscribe',
            correlationId: crypto.randomUUID(),
            cst,
            securityToken,
            payload: { epics }
          });
        }, 50);
      }
    }
  }

  public subscribe(epic: string, bufferFirst = false): void {
    if (bufferFirst) {
      this.setBuffering(epic, true);
    }
    
    const count = this.activeEpics.get(epic) || 0;
    this.activeEpics.set(epic, count + 1);
    
    if (count === 0) {
      this._sendSubscribe(epic);
    }
  }

  public unsubscribe(epic: string): void {
    const count = this.activeEpics.get(epic) || 0;
    if (count <= 1) {
      this.activeEpics.delete(epic);
      if (this.socket?.readyState === WebSocket.OPEN) {
        this.pendingUnsubscribes.add(epic);
        if (this.unsubscribeTimeout === null) {
          this.unsubscribeTimeout = window.setTimeout(() => {
            const epics = Array.from(this.pendingUnsubscribes);
            this.pendingUnsubscribes.clear();
            this.unsubscribeTimeout = null;
            
            const { cst, securityToken } = this.getTokens();
            if (!cst || !securityToken) return;
            
            console.log(`[WSManager] Batch unsubscribing from: ${epics.join(', ')}`);
            this.send({
              destination: 'marketData.unsubscribe',
              correlationId: crypto.randomUUID(),
              cst,
              securityToken,
              payload: { epics }
            });
          }, 50);
        }
      }
    } else {
      this.activeEpics.set(epic, count - 1);
    }
  }

  private send(payload: any): void {
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify(payload));
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimeout !== null) {
      window.clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
    const delay = Math.min(
      this.baseReconnectDelay * Math.pow(2, this.reconnectAttempts),
      this.maxReconnectDelay
    );
    console.log(`[WSManager] Reconnecting in ${delay}ms...`);
    this.reconnectTimeout = window.setTimeout(() => {
      this.reconnectAttempts++;
      this.connect();
    }, delay);
  }

  private isExplicitlyDisconnected: boolean = false;

  public disconnect(): void {
    this.isExplicitlyDisconnected = true;
    if (this.socket) {
      this.socket.close();
      this.socket = null;
    }
  }

  /**
   * Re-establishes connection and resubscribes to all active epics.
   * Called when environment changes.
   */
  public syncEnvironment(): void {
    console.log('[WSManager] Syncing environment...');
    this.disconnect();
    this.connect();
  }
}

export const wsManager = WebSocketManager.getInstance();

if (typeof window !== 'undefined') {
  (window as any).wsManager = wsManager;
}
