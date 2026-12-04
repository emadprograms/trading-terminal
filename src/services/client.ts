import ky, { isNetworkError, isTimeoutError, type Options } from 'ky'
import { useSessionStore } from '../store/useSessionStore'

const DEFAULT_PREFIX = '/api'

/** ky's default per-request timeout, kept for idempotent requests (GET/PUT/DELETE). */
export const DEFAULT_REQUEST_TIMEOUT_MS = 10_000
/**
 * POSTs (order placement, counter-orders) are not idempotent: a client-side timeout does not
 * stop the broker from filling the order, it only hides the result. Give them a longer
 * timeout so a slow fill is not reported as a failure (and then re-sent by the user).
 */
export const ORDER_REQUEST_TIMEOUT_MS = 30_000

/** ky `init` hook: choose the timeout from the method unless the caller set one explicitly. */
export function applyRequestTimeout(options: Options): void {
  if (options.timeout !== undefined) return
  const method = String(options.method ?? 'GET').toUpperCase()
  options.timeout = method === 'POST' ? ORDER_REQUEST_TIMEOUT_MS : DEFAULT_REQUEST_TIMEOUT_MS
}

const OUTCOME_UNKNOWN_PATTERNS = [
  /request timed out/i, // ky TimeoutError (message survives trade.ts sanitizing)
  /network error/i, // ky NetworkError
  /failed to fetch/i, // Chrome
  /load failed/i, // Safari
  /networkerror when attempting to fetch/i, // Firefox
  /FUNCTION_INVOCATION_TIMEOUT/, // serverless proxy timed out after forwarding
  /^HTTP 50[24]$/, // empty-bodied gateway errors from the proxy
]

/**
 * True when a request failed in a way that does NOT tell us whether the server acted on it
 * (timeout, connection drop, gateway timeout). For order POSTs this is an UNKNOWN outcome,
 * not a failure.
 */
export function isOutcomeUnknownError(error: unknown): boolean {
  if (isTimeoutError(error) || isNetworkError(error)) return true
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  return OUTCOME_UNKNOWN_PATTERNS.some(pattern => pattern.test(message))
}

/**
 * API client configured to use the Vercel serverless proxy.
 * Secrets (X-CAP-API-KEY) are injected server-side by the proxy.
 * The client only sends session tokens (CST, X-SECURITY-TOKEN) and environment selection.
 */
const isTestEnv = typeof process !== 'undefined' && process.env.NODE_ENV === 'test';

const isVitest = typeof process !== 'undefined' && process.env.VITEST === 'true';

export const api = ky.create({
  prefix: isVitest ? 'http://localhost/api' : DEFAULT_PREFIX,
  retry: 0,
  hooks: {
    init: [applyRequestTimeout],
    beforeRequest: [
      (requestWrapper: any) => {
        const request = requestWrapper.request || requestWrapper;

        if (!request.url || request.url === 'undefined' || request.url.includes('/undefined')) {
          console.error('[API] Blocked request to undefined path:', request.url);
          throw new Error(`Blocked malformed API request to: ${request.url}`);
        }

        const { cst, securityToken, environment } = useSessionStore.getState()
        
        // Pass through session tokens (obtained via /session login)
        if (cst) request.headers.set('CST', cst)
        if (securityToken) request.headers.set('X-SECURITY-TOKEN', securityToken)
        
        // Pass through environment selection (LIVE vs DEMO)
        if (environment) request.headers.set('X-Environment', environment)

        return request;
      }
    ],
    afterResponse: [
      async (requestOrWrapper: any, _optionsOrUndefined?: any, responseOrUndefined?: any) => {
        let response = responseOrUndefined || requestOrWrapper.response;
        try {
          if (!response) return;

          const url = response.url || ''
          const isSession = url.includes('/session')
          
          if (response.status === 401 && !isSession) {
            console.warn('[API] Token expired (401). Clearing session to trigger re-login.');
            useSessionStore.getState().clearTokens();
          }

          if (isSession && response.ok) {
            const cst = response.headers.get('CST')
            const securityToken = response.headers.get('X-SECURITY-TOKEN')
            
            if (cst && securityToken) {
              useSessionStore.getState().setTokens(cst, securityToken)
            }
          }
        } catch (e) {
          console.error('[API] Token capture failed:', e)
        }
        return response;
      }
    ]
  }
})
