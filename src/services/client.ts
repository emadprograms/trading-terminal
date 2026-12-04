import ky, { isNetworkError, isTimeoutError, type Options } from 'ky'
import { toast } from 'sonner'
import { useSessionStore, type Environment } from '../store/useSessionStore'
import { TradeApiError } from './tradeError'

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

/** HTTP statuses after which an order may still have reached the broker. */
const OUTCOME_UNKNOWN_STATUSES = new Set([408, 502, 504])

/**
 * True when a request failed in a way that does NOT tell us whether the server acted on it
 * (timeout, connection drop, gateway timeout). For order POSTs this is an UNKNOWN outcome,
 * not a failure.
 *
 * A TradeApiError's status is authoritative: no status (no HTTP response at all) or
 * 408/502/504 is unknown; any other answered status is a definite failure.
 */
export function isOutcomeUnknownError(error: unknown): boolean {
  if (error instanceof TradeApiError) {
    if (error.status === undefined || OUTCOME_UNKNOWN_STATUSES.has(error.status)) return true
    return /FUNCTION_INVOCATION_TIMEOUT/.test(error.message)
  }
  if (isTimeoutError(error) || isNetworkError(error)) return true
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  return OUTCOME_UNKNOWN_PATTERNS.some(pattern => pattern.test(message))
}

/**
 * Vitest runs with mode "test" and needs an absolute URL for Node's fetch.
 * (import.meta.env is typed by vite/client; `process` is not available in the browser bundle.)
 */
const isVitest = import.meta.env.MODE === 'test'

/** Flags understood by the hooks below (passed via ky's `context` option). */
interface ClientContext {
  /** Do not publish tokens from this /session response; the caller publishes them atomically. */
  skipSessionCapture?: boolean
}

/** True for the session endpoint itself (`/api/session`, `/api/session/...`). */
function isSessionEndpoint(url: string): boolean {
  try {
    const { pathname } = new URL(url, 'http://localhost')
    return /\/api\/session(\/|$)/.test(pathname)
  } catch {
    return false
  }
}

/**
 * API client for the local proxy.
 * Secrets (X-CAP-API-KEY, login credentials) are injected server-side by the proxy.
 * The client only sends session tokens (CST, X-SECURITY-TOKEN) and the environment selection.
 */
export const api = ky.create({
  prefix: isVitest ? 'http://localhost/api' : DEFAULT_PREFIX,
  // Ky never retries on its own (methods: []). limit: 1 exists only so the 401
  // handler below can force ONE retry after re-authenticating (ky.retry()).
  retry: { limit: 1, methods: [], statusCodes: [], afterStatusCodes: [] },
  hooks: {
    init: [applyRequestTimeout],
    beforeRequest: [
      (state: any) => {
        const request: Request = state.request || state;

        if (!request.url || request.url === 'undefined' || request.url.includes('/undefined')) {
          console.error('[API] Blocked request to undefined path:', request.url);
          throw new Error(`Blocked malformed API request to: ${request.url}`);
        }

        const { cst, securityToken, environment } = useSessionStore.getState()
        const isLogin = request.method === 'POST' && isSessionEndpoint(request.url)

        // Pass through session tokens unless the caller supplied explicit ones.
        // A login never carries the previous session's tokens.
        if (!isLogin) {
          if (cst && !request.headers.has('CST')) request.headers.set('CST', cst)
          if (securityToken && !request.headers.has('X-SECURITY-TOKEN')) request.headers.set('X-SECURITY-TOKEN', securityToken)
        }

        // Environment selection (LIVE vs DEMO); an explicit per-request value wins
        // (e.g. logging in to the other environment before switching to it).
        if (environment && !request.headers.has('X-Environment')) request.headers.set('X-Environment', environment)

        return request;
      }
    ],
    afterResponse: [
      async (state: any) => {
        const request: Request | undefined = state.request
        const response: Response | undefined = state.response
        const context: ClientContext = state.options?.context ?? {}
        const retryCount: number = state.retryCount ?? 0
        try {
          if (!response || !request) return;

          const isSession = isSessionEndpoint(request.url || response.url || '')

          if (response.status === 401 && !isSession) {
            return await recoverFromUnauthorized(request, retryCount)
          }

          if (isSession && request.method === 'POST' && response.ok && !context.skipSessionCapture) {
            const cst = response.headers.get('CST')
            const securityToken = response.headers.get('X-SECURITY-TOKEN')
            if (cst && securityToken) {
              useSessionStore.getState().setTokens(cst, securityToken)
            }
          }
        } catch (e) {
          console.error('[API] Session handling failed:', e)
        }
        return;
      }
    ]
  }
})

/**
 * 401 handling. Only a request that was sent WITH the current session's token
 * proves the session expired; then re-login once (shared by all concurrent 401s)
 * and retry the original request once with the new tokens.
 */
async function recoverFromUnauthorized(request: Request, retryCount: number) {
  if (retryCount > 0) return // already retried once

  const sentCst = request.headers.get('CST')
  // Sent before login (no token): not a session expiry, and it must not clear a
  // session that was established while it was in flight.
  if (!sentCst) return

  const sentEnv = request.headers.get('X-Environment')
  let current = useSessionStore.getState()
  if (!current.cst) return // logged out / already given up
  // Never replay a request against a different environment than it was meant for.
  if (sentEnv && sentEnv !== current.environment) return

  if (current.cst === sentCst) {
    console.warn('[API] Session expired (401). Re-authenticating...')
    const ok = await reauthenticate()
    if (!ok) return
    current = useSessionStore.getState()
    if (!current.cst || (sentEnv && sentEnv !== current.environment)) return
  }

  // Tokens are newer than the ones this request carried: retry once with them.
  request.headers.set('CST', current.cst)
  if (current.securityToken) request.headers.set('X-SECURITY-TOKEN', current.securityToken)
  return ky.retry({ delay: 0, code: 'SESSION_REFRESHED' })
}

export interface SessionTokens {
  cst: string
  securityToken: string
}

export interface CreatedSession extends SessionTokens {
  currentAccountId: string | null
  body: any
}

/**
 * POST /session for `environment` WITHOUT touching the store. The body is empty:
 * the local proxy injects CAPITAL_USER / CAPITAL_PASSWORD server-side.
 * Optional credentials are only for an explicit, user-typed login.
 */
export async function createSession(
  environment: Environment,
  credentials?: { identifier: string; password: string }
): Promise<CreatedSession> {
  const response = await api.post('session', {
    json: credentials ?? {},
    headers: { 'X-Environment': environment },
    context: { skipSessionCapture: true } satisfies ClientContext,
  })
  const cst = response.headers.get('CST')
  const securityToken = response.headers.get('X-SECURITY-TOKEN')
  if (!cst || !securityToken) {
    throw new Error('Login response did not include session tokens')
  }
  let body: any = {}
  try {
    body = await response.json()
  } catch {
    body = {}
  }
  const currentAccountId = typeof body?.currentAccountId === 'string' ? body.currentAccountId : null
  return { cst, securityToken, currentAccountId, body }
}

/**
 * PUT /session {accountId}: Capital.com's switch-account call. Orders placed
 * afterwards are routed to `accountId`. `tokens` overrides the stored session
 * (used while re-authenticating, before the new tokens are published).
 */
export async function switchSessionAccount(accountId: string, tokens?: SessionTokens): Promise<void> {
  const headers: Record<string, string> = {}
  if (tokens) {
    headers['CST'] = tokens.cst
    headers['X-SECURITY-TOKEN'] = tokens.securityToken
  }
  const response = await api.put('session', { json: { accountId }, headers, throwHttpErrors: false })
  if (response.ok) return

  let errorCode = ''
  try {
    const data: any = await response.json()
    errorCode = data?.errorCode || data?.message || ''
  } catch {
    // non-JSON error body
  }
  // Switching to the account that is already active is not a failure.
  if (errorCode === 'error.not-different.accountId') return
  throw new Error(`Account switch failed: ${errorCode || `HTTP ${response.status}`}`)
}

let reauthInFlight: Promise<boolean> | null = null

/**
 * Single-flight re-login for the current environment. Restores the previously
 * selected account, then publishes the new tokens in one store update.
 * On failure the session is cleared (the UI shows DISCONNECTED and the trade
 * state is reset by the session lifecycle) and the user is told.
 */
export function reauthenticate(): Promise<boolean> {
  if (!reauthInFlight) {
    reauthInFlight = performReauth().finally(() => {
      reauthInFlight = null
    })
  }
  return reauthInFlight
}

async function performReauth(): Promise<boolean> {
  const { environment, selectedAccountId } = useSessionStore.getState()
  try {
    const session = await createSession(environment)
    let accountId = session.currentAccountId
    if (selectedAccountId && accountId !== selectedAccountId) {
      try {
        await switchSessionAccount(selectedAccountId, session)
        accountId = selectedAccountId
      } catch (e) {
        console.warn('[API] Re-login succeeded but the selected account could not be restored:', e)
      }
    }

    const current = useSessionStore.getState()
    if (!current.isAuthenticated || current.environment !== environment) {
      // Logged out or switched environment meanwhile: do not resurrect this session.
      return false
    }
    current.setSession({
      cst: session.cst,
      securityToken: session.securityToken,
      environment,
      accountId: accountId ?? current.selectedAccountId,
    })
    console.log('[API] Session re-established.')
    return true
  } catch (error) {
    console.error('[API] Re-authentication failed:', error)
    const current = useSessionStore.getState()
    if (current.environment === environment && current.isAuthenticated) {
      current.clearTokens()
      toast.error('Session expired and automatic re-login failed. You are disconnected.')
    }
    return false
  }
}
