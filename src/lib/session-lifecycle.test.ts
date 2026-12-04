/**
 * Trade-state ownership rules (debug session: session-websocket-lifecycle, defect 14).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

vi.mock('./ws-manager', () => ({
  wsManager: { connect: vi.fn(), disconnect: vi.fn(), restart: vi.fn(), syncEnvironment: vi.fn() },
}))
vi.mock('../services/trade', () => ({
  tradeApi: {
    fetchPositions: vi.fn().mockResolvedValue([]),
    fetchWorkingOrders: vi.fn().mockResolvedValue([]),
    fetchActivityHistoryRange: vi.fn().mockResolvedValue([]),
    getConfirmation: vi.fn(),
  },
}))

import { installSessionLifecycle, TRADE_OWNER_STORAGE_KEY } from './session-lifecycle'
import { useSessionStore } from '../store/useSessionStore'
import { useTradeStore } from '../store/useTradeStore'

const seed = () =>
  useTradeStore.setState({
    pendingOrders: { REF: { dealReference: 'REF', status: 'ACCEPTED' } as any },
    executions: [{ id: 'E', dealId: 'D', action: 'ENTRY' } as any],
  })
const hasState = () => Object.keys(useTradeStore.getState().pendingOrders).length > 0

describe('installSessionLifecycle', () => {
  let uninstall: () => void

  beforeEach(() => {
    localStorage.removeItem(TRADE_OWNER_STORAGE_KEY)
    useSessionStore.setState({ cst: null, securityToken: null, isAuthenticated: false, selectedAccountId: null, environment: 'DEMO' })
    useTradeStore.setState({ pendingOrders: {}, positions: [], executions: [] })
    uninstall = installSessionLifecycle()
  })

  afterEach(() => uninstall())

  it('does not reset on a token refresh within the same environment/account', () => {
    useSessionStore.getState().setSession({ cst: 'c1', securityToken: 't1', environment: 'DEMO', accountId: 'A' })
    seed()
    useSessionStore.getState().setSession({ cst: 'c2', securityToken: 't2', environment: 'DEMO', accountId: 'A' })
    expect(hasState()).toBe(true)
  })

  it('treats an unknown -> known account in the same environment as a refinement, not a switch', () => {
    // Page reload: the persisted state belongs to DEMO/A ...
    uninstall()
    localStorage.setItem(TRADE_OWNER_STORAGE_KEY, JSON.stringify({ env: 'DEMO', accountId: 'A' }))
    seed()
    uninstall = installSessionLifecycle()
    // ... the login response lacked currentAccountId, then the selector fills it in.
    useSessionStore.getState().setSession({ cst: 'c1', securityToken: 't1', environment: 'DEMO', accountId: null })
    expect(hasState()).toBe(true)
    useSessionStore.getState().setSelectedAccountId('A')
    expect(hasState()).toBe(true)
    // A different account is still a switch.
    useSessionStore.getState().setSelectedAccountId('B')
    expect(hasState()).toBe(false)
  })

  it('resets when the account changes', () => {
    useSessionStore.getState().setSession({ cst: 'c1', securityToken: 't1', environment: 'DEMO', accountId: 'A' })
    seed()
    useSessionStore.getState().setSelectedAccountId('B')
    expect(hasState()).toBe(false)
    expect(JSON.parse(localStorage.getItem(TRADE_OWNER_STORAGE_KEY)!)).toEqual({ env: 'DEMO', accountId: 'B' })
  })

  it('resets when the session is lost (e.g. failed re-login)', () => {
    useSessionStore.getState().setSession({ cst: 'c1', securityToken: 't1', environment: 'DEMO', accountId: 'A' })
    seed()
    useSessionStore.getState().clearTokens()
    expect(hasState()).toBe(false)
  })

  it('treats legacy persisted state with no recorded owner as foreign', () => {
    seed()
    useSessionStore.getState().setSession({ cst: 'c1', securityToken: 't1', environment: 'DEMO', accountId: 'A' })
    expect(hasState()).toBe(false)
  })
})
