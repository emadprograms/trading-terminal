import { api } from './client';
import { OrderDirection, OrderType } from '../types/trade';
import { sanitizeErrorMessage } from '../lib/api-utils';

export interface MarketOrderParams {
  epic: string;
  size: number;
  direction: OrderDirection;
  type?: OrderType;
  guaranteedStop?: boolean;
  stopLevel?: number;
  stopDistance?: number;
  profitLevel?: number;
}

export interface LimitOrderParams extends MarketOrderParams {
  level: number;
  type: 'LIMIT' | 'STOP';
}

async function fetchTradeApi(method: 'get'|'post'|'put'|'delete', path: string, jsonParams?: any): Promise<any> {
  let response;
  try {
    const options: any = { throwHttpErrors: false };
    if (jsonParams !== undefined && method !== 'get') {
      options.json = jsonParams;
    }
    response = await api[method](path, options);
  } catch (error: any) {
    // Network errors or blocked requests
    throw new Error(sanitizeErrorMessage(error));
  }
  
  const textBody = await response.text();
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
    throw new Error(msg);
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
    if (!data.dealReference) {
      throw new Error('API response missing dealReference');
    }
    console.log('[TradeAPI] placeMarketOrder success:', data.dealReference);
    return data.dealReference;
  },

  /**
   * Place a limit or stop order.
   * POST /api/v1/workingorders
   */
  async placeLimitOrder(params: LimitOrderParams): Promise<string> {
    console.log('[TradeAPI] placeLimitOrder:', JSON.stringify(params));
    const data = await fetchTradeApi('post', 'order/v1/workingorders', params);
    if (!data.dealReference) {
      throw new Error('API response missing dealReference');
    }
    console.log('[TradeAPI] placeLimitOrder success:', data.dealReference);
    return data.dealReference;
  },

  /**
   * Get confirmation for a specific deal.
   * GET /api/v1/confirms/{dealReference}
   */
  async getConfirmation(dealReference: string): Promise<any> {
    return await fetchTradeApi('get', `order/v1/confirms/${dealReference}`);
  },

  /**
   * Close an active position using the proper DELETE endpoint.
   * DELETE /api/v1/positions/{dealId}
   * 
   * Falls back to placing an opposite market order if DELETE fails.
   */
  async closePosition(dealId: string, position?: any): Promise<{ dealReference: string, usedFallback: boolean }> {
    console.log(`[TradeAPI] closePosition DELETE order/v1/positions/${dealId}`);
    
    // Try the proper DELETE endpoint first
    try {
      const data = await fetchTradeApi('delete', `order/v1/positions/${dealId}`);
      console.log('[TradeAPI] closePosition DELETE success:', data);
      return { dealReference: data.dealReference || dealId, usedFallback: false };
    } catch (deleteError: any) {
      console.warn(`[TradeAPI] closePosition DELETE failed, trying counter-order fallback...`);
      
      // Fallback: place an opposite market order to net the position
      if (!position) {
        throw new Error('Position details required to close via counter-order fallback.');
      }
      
      const oppositeDirection = position.direction === 'BUY' ? 'SELL' : 'BUY';
      const data = await fetchTradeApi('post', 'order/v1/positions', { 
        epic: position.epic,
        size: position.size,
        direction: oppositeDirection
      });
      console.log('[TradeAPI] closePosition counter-order success:', data.dealReference);
      return { dealReference: data.dealReference, usedFallback: true };
    }
  },

  /**
   * @deprecated Use closePosition instead. Kept for backward compatibility.
   */
  async flattenPosition(dealId: string, position?: any): Promise<{ dealReference: string, usedFallback: boolean }> {
    return this.closePosition(dealId, position);
  },

  /**
   * Cancel a working order.
   * DELETE /api/v1/workingorders/{dealId}
   */
  async cancelWorkingOrder(id: string): Promise<string> {
    console.log(`[TradeAPI] cancelWorkingOrder DELETE order/v1/workingorders/${id}`);
    const data = await fetchTradeApi('delete', `order/v1/workingorders/${id}`);
    console.log('[TradeAPI] cancelWorkingOrder success:', data);
    return data.dealReference || id;
  },

  /**
   * Update an existing position (Stop Loss / Take Profit).
   * PUT /api/v1/positions/{dealId}
   * 
   * IMPORTANT: Do NOT include guaranteedStop in params —
   * Capital.com can reject it on instruments that don't support guaranteed stops.
   */
  async updatePosition(dealId: string, params: { stopLevel?: number | null, profitLevel?: number | null }): Promise<string> {
    console.log(`[TradeAPI] updatePosition PUT order/v1/positions/${dealId}`, JSON.stringify(params));
    const data = await fetchTradeApi('put', `order/v1/positions/${dealId}`, params);
    console.log('[TradeAPI] updatePosition success:', data);
    return data.dealReference || dealId;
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
    throw new Error(msg);
  }
  return value;
}
