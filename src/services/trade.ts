import { api } from './client';
import { OrderDirection, OrderType } from '../types/trade';
import { sanitizeErrorMessage } from '../lib/api-utils';
import { AccountNotConfirmedError, CounterOrderError, TradeApiError, isUnknownStatus } from './tradeError';
import { brokerRateLimiter, endpointGroup } from './rateLimiter';
import { blockCounterOrder, isCounterOrderBlocked } from './counterOrderGuard';
import { useSessionStore } from '../store/useSessionStore';

export interface MarketOrderParams {
  epic: string;
  size: number;
  direction: OrderDirection;
  type?: OrderType;
  guaranteedStop?: boolean;
  stopLevel?: number;
  stopDistance?: number;
  profitLevel?: number;
  /** Take profit as a distance from the fill (market orders). */
  profitDistance?: number;
}

export interface LimitOrderParams extends MarketOrderParams {
  level: number;
  type: 'LIMIT' | 'STOP';
}

export { TradeApiError };

/** A position as currently reported by the broker (authoritative, not the local store snapshot). */
export interface LivePosition {
  dealId: string;
  epic: string;
  size: number;
  direction: OrderDirection;
}

export interface ClosePositionResult {
  /**
   * HTTP success only means the request was received: confirm this reference to learn the
   * broker's verdict. Absent when the broker returned none (the outcome is then unknown).
   */
  dealReference?: string;
  usedFallback: boolean;
  /** True when the close request failed but the broker no longer lists the position (already closed). */
  alreadyClosed?: boolean;
}

/**
 * True only when the broker answered that it REFUSED the request (a 4xx other than 408).
 * Anything else - no response, 408, 5xx, an unreadable success - may have been executed.
 */
function isDefiniteRejection(error: unknown): boolean {
  if (!(error instanceof TradeApiError) || error.outcomeUnknown || isUnknownStatus(error.status)) return false;
  return error.status! >= 400 && error.status! < 500;
}

/**
 * True when the broker definitively answered that the deal does not exist: HTTP 404, or another
 * 4xx whose error code says "not found" (e.g. error.not-found.dealId). Requires an actual HTTP
 * response so a network failure such as "getaddrinfo ENOTFOUND" is never mistaken for it.
 */
function isNotFound(error: unknown): boolean {
  if (!(error instanceof TradeApiError) || error.status === undefined) return false;
  if (error.status === 404) return true;
  return error.status >= 400 && error.status < 500 && /not[-_. ]?found/i.test(error.message);
}

function toLivePosition(raw: any): LivePosition {
  const p = raw?.position || raw || {};
  const m = raw?.market || raw || {};
  return {
    dealId: p.dealId,
    epic: m.epic || p.epic,
    size: Number(p.size),
    direction: p.direction,
  };
}

// Single-flight guard: concurrent close requests for the same dealId (e.g. click + keyboard
// shortcut, or flattenPosition racing flattenSymbol/flattenAll) share one DELETE instead of
// letting the loser hit 404 on an already-closed deal.
const inFlightCloses = new Map<string, Promise<ClosePositionResult>>();

/**
 * Waits after a 429 before the same request is sent again. A 429 means the broker refused it
 * without acting, so re-sending is safe for reads, amendments (absolute levels) and closes of a
 * named deal. New orders (POST) are never re-sent automatically: the caller reports the refusal.
 */
export const RATE_LIMITED_RETRY_DELAYS_MS = [250, 500, 1000];

/** Sends once, after taking a rate-limit slot. Never sends to an account other than the caller's. */
async function sendTradeRequest(method: 'get'|'post'|'put'|'delete', path: string, options: any): Promise<Response> {
  const slot = brokerRateLimiter.acquire(endpointGroup(path));
  try {
    // A free slot is taken synchronously, so the request leaves in the caller's tick (no gap in
    // which the session could change between the caller's checks and the send).
    if (slot.wait) {
      const intendedRoute = routedTo();
      await slot.wait;
      if (routedTo() !== intendedRoute) {
        // Refused here, before sending: a definite failure, nothing reached the broker.
        throw new AccountNotConfirmedError('Not sent: the account or environment changed while the request was waiting for the broker rate limit.');
      }
    }
    return await api[method](path, options);
  } finally {
    // The broker counts a request as it handles it: the slot stays taken until the answer.
    slot.release();
  }
}

async function fetchTradeApi(method: 'get'|'post'|'put'|'delete', path: string, jsonParams?: any): Promise<any> {
  let response;
  try {
    const options: any = { throwHttpErrors: false };
    if (jsonParams !== undefined && method !== 'get') {
      options.json = jsonParams;
    }
    response = await sendTradeRequest(method, path, options);
    for (const delay of method === 'post' ? [] : RATE_LIMITED_RETRY_DELAYS_MS) {
      if (response.status !== 429) break;
      console.warn(`[TradeAPI] ${method.toUpperCase()} ${path} rate-limited (429); retrying in ${delay} ms`);
      await new Promise(resolve => setTimeout(resolve, delay));
      response = await sendTradeRequest(method, path, options);
    }
  } catch (error: any) {
    // Raised on purpose by the client (e.g. a refused replay): already classified.
    if (error instanceof TradeApiError) throw error;
    // Network errors or blocked requests: no HTTP status, outcome unknown
    throw new TradeApiError(sanitizeErrorMessage(error));
  }

  let textBody: string;
  try {
    textBody = await response.text();
  } catch (error: any) {
    // The server answered, but what it said is lost: after a success status it may well have acted.
    throw new TradeApiError(
      `HTTP ${response.status}: the response could not be read (${sanitizeErrorMessage(error)})`,
      response.status,
      { outcomeUnknown: response.ok }
    );
  }
  let data: any = null;
  if (textBody) {
    try { data = JSON.parse(textBody); } catch(e) {}
  }
  
  if (!response.ok) {
    let msg = '';
    if (data) {
      const code = data.errorCode || data.code || '';
      const desc = data.developerMessage || data.message || data.reason || data.error || '';
      if (code || desc) {
        if (code === 'PROXY_VALIDATION_ERROR') {
          msg = `Proxy Validation Error: ${desc}`;
        } else {
          msg = (code && desc) ? `Capital.com Rejection: ${code}: ${desc}` : `Capital.com Rejection: ${code || desc}`;
        }
      }
    }
    if (!msg) {
      msg = textBody ? textBody.substring(0, 200) : `HTTP ${response.status}`;
    }
    console.error(`[TradeAPI] ${method.toUpperCase()} ${path} FAILED:`, msg);
    throw new TradeApiError(msg, response.status);
  }
  
  return data || {};
}

export const tradeApi = {
  /**
   * Place a market order.
   * POST /api/v1/positions
   */
  async placeMarketOrder(params: MarketOrderParams): Promise<string> {
    console.log('[TradeAPI] placeMarketOrder:', JSON.stringify(params));
    const data = await fetchTradeApi('post', 'order/v1/positions', params);
    const dealReference = requireDealReference(data);
    console.log('[TradeAPI] placeMarketOrder success:', dealReference);
    return dealReference;
  },

  /**
   * Place a limit or stop order.
   * POST /api/v1/workingorders
   */
  async placeLimitOrder(params: LimitOrderParams): Promise<string> {
    console.log('[TradeAPI] placeLimitOrder:', JSON.stringify(params));
    const data = await fetchTradeApi('post', 'order/v1/workingorders', params);
    const dealReference = requireDealReference(data);
    console.log('[TradeAPI] placeLimitOrder success:', dealReference);
    return dealReference;
  },

  /**
   * Get confirmation for a specific deal.
   * GET /api/v1/confirms/{dealReference}
   *
   * Rejects on ANY failure, including a 200 that is not a confirmation (empty or
   * non-JSON body): that must not be applied to an order as its outcome.
   */
  async getConfirmation(dealReference: string): Promise<any> {
    const data = await fetchTradeApi('get', `order/v1/confirms/${dealReference}`);
    if (!data.dealStatus && !data.status) {
      throw new TradeApiError(`GET order/v1/confirms/${dealReference}: response has no deal status`);
    }
    return data;
  },

  /**
   * Close an active position using the proper DELETE endpoint.
   * DELETE /api/v1/positions/{dealId}
   *
   * SAFETY INVARIANT: a close must never be able to open an opposite position.
   * - 404 / "not found": the deal is already closed -> resolves `alreadyClosed`, no order.
   * - Any other DELETE failure: the opposite-direction counter-order fallback fires ONLY when
   *   1. the broker definitively rejected the DELETE (a 4xx response other than 404/408 -
   *      not a timeout, network error or 5xx whose outcome is unknown), AND
   *   2. a fresh positions fetch confirms the deal is still open,
   *   and it is sized from that confirmed live position, never from the caller's
   *   (possibly stale) snapshot. If the broker no longer lists the position it is
   *   treated as already closed and no order is sent. If its state cannot be
   *   verified, or the DELETE outcome is unknown, the call rejects without sending any order.
   * - Concurrent calls for the same dealId share a single request.
   *
   * @param position Optional local snapshot; informational only.
   */
  closePosition(dealId: string, position?: any): Promise<ClosePositionResult> {
    const inFlight = inFlightCloses.get(dealId);
    if (inFlight) {
      console.warn(`[TradeAPI] closePosition ${dealId} already in flight - joining existing request`);
      return inFlight;
    }
    const attempt = closePositionOnce(dealId, position).finally(() => {
      inFlightCloses.delete(dealId);
    });
    inFlightCloses.set(dealId, attempt);
    return attempt;
  },

  /**
   * @deprecated Use closePosition instead. Kept for backward compatibility.
   */
  async flattenPosition(dealId: string, position?: any): Promise<ClosePositionResult> {
    return this.closePosition(dealId, position);
  },

  /**
   * Open positions in the flat shape the close paths decide orders from.
   * Same read as fetchPositions (there is exactly one positions fetcher), so it
   * THROWS on any failure.
   */
  async fetchLivePositions(): Promise<LivePosition[]> {
    const positions = await tradeApi.fetchPositions();
    return positions.map(toLivePosition);
  },

  /**
   * Cancel a working order.
   * DELETE /api/v1/workingorders/{dealId}
   */
  async cancelWorkingOrder(id: string): Promise<string | undefined> {
    console.log(`[TradeAPI] cancelWorkingOrder DELETE order/v1/workingorders/${id}`);
    const data = await fetchTradeApi('delete', `order/v1/workingorders/${id}`);
    console.log('[TradeAPI] cancelWorkingOrder received:', data);
    return optionalDealReference(data);
  },

  /**
   * Update an existing position (Stop Loss / Take Profit).
   * PUT /api/v1/positions/{dealId}
   * 
   * IMPORTANT: Do NOT include guaranteedStop in params —
   * Capital.com can reject it on instruments that don't support guaranteed stops.
   */
  async updatePosition(dealId: string, params: { stopLevel?: number | null, profitLevel?: number | null }): Promise<string | undefined> {
    console.log(`[TradeAPI] updatePosition PUT order/v1/positions/${dealId}`, JSON.stringify(params));
    const data = await fetchTradeApi('put', `order/v1/positions/${dealId}`, params);
    console.log('[TradeAPI] updatePosition received:', data);
    return optionalDealReference(data);
  },

  /**
   * Fetch all open positions.
   * GET /api/v1/positions
   *
   * Rejects on ANY failure (HTTP error, network error, malformed body). An empty
   * array means the broker reported a flat account — never "the request failed".
   */
  async fetchPositions(): Promise<any[]> {
    const data = await fetchTradeApi('get', `order/v1/positions?_t=${Date.now()}`);
    return requireArrayField(data, 'positions', 'GET order/v1/positions');
  },

  /**
   * Fetch all working orders.
   * GET /api/v1/workingorders
   *
   * Rejects on ANY failure; an empty array means "no working orders".
   */
  async fetchWorkingOrders(): Promise<any[]> {
    const data = await fetchTradeApi('get', `order/v1/workingorders?_t=${Date.now()}`);
    return requireArrayField(data, 'workingOrders', 'GET order/v1/workingorders');
  },

  /**
   * Fetch detailed activity history for executions.
   * GET /api/v1/history/activity
   *
   * Rejects on failure; callers decide whether a partial history is acceptable.
   */
  async fetchActivityHistory(lastPeriodSeconds = 86400): Promise<any[]> {
    const data = await fetchTradeApi('get', `order/v1/history/activity?detailed=true&lastPeriod=${lastPeriodSeconds}&_t=${Date.now()}`);
    return requireArrayField(data, 'activities', 'GET order/v1/history/activity');
  },

  /**
   * Fetch detailed activity history for a specific date range.
   * GET /api/v1/history/activity
   *
   * Rejects on failure; callers decide whether a partial history is acceptable.
   */
  async fetchActivityHistoryRange(from: string, to: string): Promise<any[]> {
    const data = await fetchTradeApi('get', `order/v1/history/activity?detailed=true&from=${from}&to=${to}&_t=${Date.now()}`);
    return requireArrayField(data, 'activities', 'GET order/v1/history/activity');
  },
};

/** The environment and account requests are routed to right now. */
function routedTo(): string {
  const { environment, selectedAccountId } = useSessionStore.getState();
  return `${environment}:${selectedAccountId}`;
}

async function closePositionOnce(dealId: string, position?: any): Promise<ClosePositionResult> {
  console.log(`[TradeAPI] closePosition DELETE order/v1/positions/${dealId}`);
  const startedOn = routedTo();

  // Try the proper DELETE endpoint first
  try {
    const data = await fetchTradeApi('delete', `order/v1/positions/${dealId}`);
    console.log('[TradeAPI] closePosition DELETE received:', data);
    return { dealReference: optionalDealReference(data), usedFallback: false };
  } catch (deleteError: any) {
    const reason = deleteError?.message || 'Unknown error';

    // 401: not authenticated (or deliberately not re-sent after a re-login). The close did not
    // execute, and anything read now could belong to another account: no re-verification
    // (it could report "already closed"), and certainly no counter-order.
    if (deleteError instanceof TradeApiError && deleteError.status === 401) throw deleteError;

    // 429: the broker only said "too many requests" (the DELETE was already re-sent after
    // backing off). The close did not execute and the position is still open, but this is no
    // reason to trade: a counter-order would open a new, opposite position. Report it instead.
    if (deleteError instanceof TradeApiError && deleteError.status === 429) {
      throw new TradeApiError(
        `Close was refused by Capital.com's request limit (${reason}). The position is still open and no counter-order was placed - please retry.`,
        429
      );
    }

    if (isNotFound(deleteError)) {
      // The broker says this deal does not exist: it is already closed (SL/TP hit, closed
      // elsewhere, or a ghost resurrected in local state by a stale sync / late confirmation).
      // A counter-order here would OPEN a reverse position.
      console.warn(`[TradeAPI] closePosition: ${dealId} not found at the broker (${reason}); treating as already closed, no counter-order`);
      return { dealReference: dealId, usedFallback: false, alreadyClosed: true };
    }

    console.warn(`[TradeAPI] closePosition DELETE failed (${reason}); re-verifying position ${dealId} before any fallback`, position);

    // Positively confirm what the broker still holds before even considering an order.
    let live: LivePosition | undefined;
    try {
      const livePositions = await tradeApi.fetchLivePositions();
      live = livePositions.find(p => p.dealId === dealId);
    } catch (verifyError: any) {
      console.error(`[TradeAPI] closePosition could not re-verify ${dealId}; NOT sending a counter-order`, verifyError);
      throw new TradeApiError(
        `Close failed (${reason}) and the position could not be re-verified. No counter-order was placed - check your positions before retrying.`,
        deleteError instanceof TradeApiError ? deleteError.status : undefined
      );
    }

    if (routedTo() !== startedOn) {
      // What was just read, and any order sent now, would belong to another account.
      throw new CounterOrderError(
        `Close failed (${reason}) and the account or environment changed meanwhile. No counter-order was placed - check your positions.`,
        deleteError instanceof TradeApiError ? deleteError.status : undefined,
        { outcomeUnknown: !isDefiniteRejection(deleteError) }
      );
    }

    if (!live) {
      // Already closed (SL/TP hit, closed elsewhere, or the DELETE actually executed
      // before the error surfaced). Sending a counter-order now would OPEN a reverse position.
      console.warn(`[TradeAPI] closePosition: ${dealId} is no longer open at the broker; treating as closed, no counter-order`);
      return { dealReference: dealId, usedFallback: false, alreadyClosed: true };
    }

    if (!isDefiniteRejection(deleteError)) {
      // The broker may still be processing the close (timeout / network error / 5xx).
      // A counter-order here could double-close into a reverse position.
      console.error(`[TradeAPI] closePosition: outcome of DELETE ${dealId} is unknown and it is still listed; NOT sending a counter-order`);
      throw new TradeApiError(
        `Close was not confirmed (${reason}) and the position is still listed as open; it may still be closing. No counter-order was placed - please retry.`,
        deleteError instanceof TradeApiError ? deleteError.status : undefined,
        { outcomeUnknown: true }
      );
    }

    if (!live.epic || !(live.size > 0) || (live.direction !== 'BUY' && live.direction !== 'SELL')) {
      throw new TradeApiError(`Close failed (${reason}) and the live position data is incomplete. No counter-order was placed.`, deleteError.status);
    }

    // Definitive rejection + confirmed still open: net it out with the CONFIRMED live size.
    return sendCounterOrder(dealId, live, reason, deleteError.status);
  }
}

/** Only for a DELETE the broker definitely refused while the deal is confirmed still open. */
async function sendCounterOrder(dealId: string, live: LivePosition, reason: string, deleteStatus: number | undefined): Promise<ClosePositionResult> {
  if (isCounterOrderBlocked(dealId)) {
    throw new CounterOrderError(
      `Close failed (${reason}). An earlier close or counter-order for this deal is still unconfirmed, so no counter-order was sent - check your positions.`,
      deleteStatus
    );
  }

  const unknown = (detail: string, status?: number) => {
    blockCounterOrder(dealId);
    return new CounterOrderError(
      `Close failed (${reason}) and the outcome of the counter-order is unknown (${detail}). It will not be re-sent - check your positions.`,
      status,
      { outcomeUnknown: true }
    );
  };

  const oppositeDirection: OrderDirection = live.direction === 'BUY' ? 'SELL' : 'BUY';
  console.warn(`[TradeAPI] closePosition: DELETE rejected and ${dealId} confirmed open (${live.direction} ${live.size}); sending counter-order ${oppositeDirection} ${live.size}`);
  let data: any;
  try {
    data = await fetchTradeApi('post', 'order/v1/positions', {
      epic: live.epic,
      size: live.size,
      direction: oppositeDirection
    });
  } catch (error: any) {
    if (isDefiniteRejection(error)) {
      throw new CounterOrderError(`Close failed (${reason}) and the counter-order was rejected: ${error.message}`, error.status);
    }
    throw unknown(error?.message || 'no answer', error instanceof TradeApiError ? error.status : undefined);
  }
  if (typeof data.dealReference !== 'string' || !data.dealReference) {
    throw unknown('the response has no dealReference', 200);
  }
  console.log('[TradeAPI] closePosition counter-order success:', data.dealReference);
  return { dealReference: data.dealReference, usedFallback: true };
}

/** The reference to confirm a DELETE / PUT with, when the broker sent one. */
function optionalDealReference(data: any): string | undefined {
  const dealReference = data?.dealReference;
  return typeof dealReference === 'string' && dealReference ? dealReference : undefined;
}

/**
 * An accepted order POST names its dealReference. A success without one cannot be tracked and
 * may well have executed: that is an unknown outcome, not a failure.
 */
function requireDealReference(data: any): string {
  const dealReference = data?.dealReference;
  if (typeof dealReference !== 'string' || !dealReference) {
    throw new TradeApiError('API response missing dealReference', 200, { outcomeUnknown: true });
  }
  return dealReference;
}

/**
 * Snapshot endpoints always return their list field (empty when there is nothing).
 * A response without it (proxy error page, empty/non-JSON body) is a failed read,
 * not an empty account, so it must not be turned into [].
 */
function requireArrayField(data: any, field: string, label: string): any[] {
  const value = data?.[field];
  if (!Array.isArray(value)) {
    const msg = `${label}: response has no "${field}" array`;
    console.error(`[TradeAPI] ${msg}`);
    throw new TradeApiError(msg);
  }
  return value;
}
