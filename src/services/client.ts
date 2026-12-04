import ky, { isNetworkError, isTimeoutError, type Options } from 'ky'
import { toast } from 'sonner'
import { useSessionStore, type Environment } from '../store/useSessionStore'
import { AccountNotConfirmedError, TradeApiError, isUnknownStatus } from './tradeError'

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
  /^HTTP 5\d\d$/, // empty-bodied server / gateway errors from the proxy
]

/**
 * True when a request failed in a way that does NOT tell us whether the server acted on it
 * (timeout, connection drop, 408, any 5xx, a success without the expected content). For order
 * POSTs this is an UNKNOWN outcome, not a failure.
 *
 * A TradeApiError's status and outcomeUnknown flag are authoritative: no status (no HTTP
 * response at all), 408 or 5xx is unknown; any other answered status is a definite failure
 * unless the error is flagged.
 */
export function isOutcomeUnknownError(error: unknown): boolean {
  if (error instanceof TradeApiError) {
    if (error.outcomeUnknown || isUnknownStatus(error.status)) return true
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
  /** Account selected when the call was made: the only account it may be re-sent on. */
  intendedAccountId?: string | null
}

/** ky `init` hook: runs synchronously with the call, so it records what the caller was looking at. */
function captureIntendedAccount(options: Options): void {
  options.context = { ...options.context, intendedAccountId: useSessionStore.getState().selectedAccountId }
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
    init: [applyRequestTimeout, captureIntendedAccount],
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
            return await recoverFromUnauthorized(request, retryCount, context)
          }

          if (isSession && request.method === 'POST' && response.ok && !context.skipSessionCapture) {
            const cst = response.headers.get('CST')
            const securityToken = response.headers.get('X-SECURITY-TOKEN')
            if (cst && securityToken) {
              useSessionStore.getState().setTokens(cst, securityToken)
            }
          }
        } catch (e) {
          // A refused replay must reach the caller as this error, not as the bare 401.
          if (e instanceof AccountNotConfirmedError) throw e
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
 *
 * SAFETY: nothing that changes the account (any non-GET: orders, closes, cancels,
 * amendments) is ever re-sent unless the account it was meant for is confirmed active.
 */
async function recoverFromUnauthorized(request: Request, retryCount: number, context: ClientContext) {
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

  // The store only ever names an account the broker confirmed (login, PUT or GET /session).
  const intended = context.intendedAccountId ?? null
  const active = current.selectedAccountId
  const method = request.method.toUpperCase()
  if (method === 'GET' || method === 'HEAD') {
    // A read replayed on another account would describe the wrong account: surface the 401.
    if (intended !== null && active !== intended) return
  } else if (intended === null || active !== intended) {
    const meant = intended === null ? 'it is unknown which account it was meant for' : `account ${intended} is not confirmed active`
    throw new AccountNotConfirmedError(
      `Not re-sent: the session expired and ${meant} (active account: ${active ?? 'unknown'}). Check the account selector before trying again.`
    )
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

/** PUT /session failed. `definite`: the broker refused it, so the active account did not change. */
export class AccountSwitchError extends Error {
  constructor(message: string, readonly definite: boolean) {
    super(message)
    this.name = 'AccountSwitchError'
  }
}

function tokenHeaders(tokens?: SessionTokens): Record<string, string> {
  return tokens ? { CST: tokens.cst, 'X-SECURITY-TOKEN': tokens.securityToken } : {}
}

/**
 * GET /session: the account the broker says this session is on, or null when it cannot be asked.
 * Only a snapshot: while a switch has no definite answer, the account may still change after it.
 */
export async function fetchSessionAccount(tokens?: SessionTokens): Promise<string | null> {
  try {
    const response = await api.get('session', { headers: tokenHeaders(tokens), throwHttpErrors: false })
    if (!response.ok) return null
    const data: any = await response.json()
    return typeof data?.accountId === 'string' && data.accountId ? data.accountId : null
  } catch (error) {
    console.error('[API] Could not read the active account:', error)
    return null
  }
}

/**
 * PUT /session {accountId}: Capital.com's switch-account call. Orders placed
 * afterwards are routed to `accountId`. `tokens` overrides the stored session
 * (used while re-authenticating, before the new tokens are published).
 * Rejects with AccountSwitchError.
 */
export async function switchSessionAccount(accountId: string, tokens?: SessionTokens): Promise<void> {
  let response: Response
  try {
    response = await api.put('session', { json: { accountId }, headers: tokenHeaders(tokens), throwHttpErrors: false })
  } catch (error) {
    // No answer (timeout / network): the switch may or may not have happened.
    throw new AccountSwitchError(`Account switch failed: ${error instanceof Error ? error.message : String(error)}`, false)
  }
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
  const definite = response.status >= 400 && response.status < 500 && response.status !== 408
  throw new AccountSwitchError(`Account switch failed: ${errorCode || `HTTP ${response.status}`}`, definite)
}

/**
 * Put a freshly created session on `wanted` and report the account it is REALLY on
 * afterwards: `wanted` when restored, another id when it could not be, null when
 * that cannot be established.
 */
async function restoreAccount(wanted: string, session: CreatedSession): Promise<string | null> {
  if (session.currentAccountId === wanted) return wanted
  try {
    await switchSessionAccount(wanted, session)
    return wanted
  } catch (error) {
    console.warn('[API] Re-login succeeded but the selected account could not be restored:', error)
    // A lost answer may hide a successful switch: ask the broker.
    const reported = await fetchSessionAccount(session)
    if (reported === wanted) return wanted
    // Without a definite refusal the broker may still apply the switch after that read, so
    // no other answer settles which account this session is on.
    if (!(error instanceof AccountSwitchError && error.definite)) return null
    // Nothing is pending after a refusal: the broker's report, else where the login put it.
    return reported ?? session.currentAccountId
  }
}

let reauthInFlight: Promise<boolean> | null = null

/**
 * Single-flight re-login for the current environment. Restores the previously
 * selected account, then publishes the new tokens together with the account that
 * is REALLY active in one store update (and says so if it is not the selected one).
 * If the login fails, or the active account cannot be determined, the session is
 * cleared (the UI shows DISCONNECTED and the trade state is reset by the session
 * lifecycle) and the user is told.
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
    const accountId = selectedAccountId
      ? await restoreAccount(selectedAccountId, session)
      : session.currentAccountId

    const current = useSessionStore.getState()
    if (!current.isAuthenticated || current.environment !== environment) {
      // Logged out or switched environment meanwhile: do not resurrect this session.
      return false
    }
    if (selectedAccountId && accountId === null) {
      current.clearTokens()
      toast.error(`Re-logged in, but account ${selectedAccountId} could not be restored and the active account is unknown. You are disconnected.`)
      return false
    }
    current.setSession({
      cst: session.cst,
      securityToken: session.securityToken,
      environment,
      accountId,
    })
    if (selectedAccountId && accountId !== selectedAccountId) {
      toast.error(`Re-logged in, but account ${selectedAccountId} could not be restored. Active account is now ${accountId}. Orders were not re-sent.`)
    }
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
