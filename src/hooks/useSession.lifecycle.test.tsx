/**
 * useSession lifecycle tests (debug session: session-websocket-lifecycle; B1 hook wiring, 14, 2).
 */
import { renderHook, act, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { http, HttpResponse } from 'msw'
import React from 'react'
import { server } from '../../tests/setup'

vi.mock('../lib/ws-manager', () => ({
  wsManager: {
    connect: vi.fn(),
    disconnect: vi.fn(),
    restart: vi.fn(),
    syncEnvironment: vi.fn(),
  },
}))

vi.mock('../services/trade', () => ({
  tradeApi: {
    fetchPositions: vi.fn().mockResolvedValue([]),
    fetchWorkingOrders: vi.fn().mockResolvedValue([]),
    fetchActivityHistoryRange: vi.fn().mockResolvedValue([]),
    getConfirmation: vi.fn(),
  },
}))

import { useSession } from './useSession'
import { useSessionStore } from '../store/useSessionStore'
import { useTradeStore } from '../store/useTradeStore'
import { wsManager } from '../lib/ws-manager'

const OWNER_KEY = 'trade-storage-owner'

const createWrapper = () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )
}

const seedTradeState = () =>
  useTradeStore.setState({
    positions: [{ dealId: 'OLD-POS', epic: 'SPY', size: 1, direction: 'BUY', entryPrice: 1, timestamp: 1 } as any],
    pendingOrders: { OLDREF: { dealReference: 'OLDREF', status: 'ACCEPTED', epic: 'SPY' } as any },
    executions: [{ id: 'OLD-EXEC', dealId: 'OLD-POS', action: 'ENTRY' } as any],
  })

const tradeIsEmpty = () => {
  const s = useTradeStore.getState()
  return s.positions.length === 0 && Object.keys(s.pendingOrders).length === 0 && s.executions.length === 0
}

const sessionResponse = (cst: string, tok: string, currentAccountId?: string) =>
  new HttpResponse(JSON.stringify(currentAccountId ? { currentAccountId } : {}), {
    status: 200,
    headers: { 'Content-Type': 'application/json', CST: cst, 'X-SECURITY-TOKEN': tok },
  })

describe('useSession lifecycle', () => {
  beforeEach(() => {
    vi.mocked(wsManager.connect).mockClear()
    vi.mocked(wsManager.disconnect).mockClear()
    vi.mocked(wsManager.restart).mockClear()
    vi.mocked(wsManager.syncEnvironment).mockClear()
    localStorage.removeItem(OWNER_KEY)
    useSessionStore.setState({
      cst: null,
      securityToken: null,
      isAuthenticated: false,
      selectedAccountId: null,
      environment: 'DEMO',
    })
    useTradeStore.setState({ positions: [], pendingOrders: {}, executions: [] })
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('B1: authenticating opens the stream once, without a forced restart', async () => {
    renderHook(() => useSession(['SPY']), { wrapper: createWrapper() })

    act(() => {
      useSessionStore.getState().setTokens('cst-1', 'tok-1')
    })

    await waitFor(() => expect(wsManager.connect).toHaveBeenCalledTimes(1))
    expect(wsManager.syncEnvironment).not.toHaveBeenCalled()
    expect(wsManager.restart).not.toHaveBeenCalled()
    expect(wsManager.disconnect).not.toHaveBeenCalled()
  })

  it('(2) login sends no client-side credentials even when VITE_CAPITAL_* are defined', async () => {
    vi.stubEnv('VITE_CAPITAL_USER', 'leak@example.com')
    vi.stubEnv('VITE_CAPITAL_PASSWORD', 'hunter2')
    let body = ''
    server.use(
      http.post('*/api/session', async ({ request }) => {
        body = await request.text()
        return sessionResponse('c', 't', 'ACC-1')
      }),
    )
    const { result } = renderHook(() => useSession(['SPY']), { wrapper: createWrapper() })

    await act(async () => {
      await result.current.login()
    })

    expect(body).toBe('{}')
    expect(body).not.toContain('leak@example.com')
    expect(body).not.toContain('hunter2')
  })

  it('(14) a failed environment switch keeps the current session intact', async () => {
    server.use(
      http.post('*/api/session', ({ request }) =>
        request.headers.get('X-Environment') === 'LIVE'
          ? HttpResponse.json({ errorCode: 'error.invalid.details' }, { status: 401 })
          : sessionResponse('demo-cst', 'demo-tok', 'DEMO-ACC'),
      ),
    )
    const { result } = renderHook(() => useSession(['SPY']), { wrapper: createWrapper() })
    await act(async () => {
      await result.current.login()
    })
    expect(useSessionStore.getState().cst).toBe('demo-cst')

    await act(async () => {
      await expect(result.current.login({ environment: 'LIVE' })).rejects.toBeTruthy()
    })

    const s = useSessionStore.getState()
    expect(s.environment).toBe('DEMO')
    expect(s.cst).toBe('demo-cst')
    expect(s.isAuthenticated).toBe(true)
    expect(s.selectedAccountId).toBe('DEMO-ACC')
  })

  it('(14) a successful environment switch publishes the new session atomically and resets the old trade state', async () => {
    server.use(
      http.post('*/api/session', ({ request }) =>
        request.headers.get('X-Environment') === 'LIVE'
          ? sessionResponse('live-cst', 'live-tok', 'LIVE-ACC')
          : sessionResponse('demo-cst', 'demo-tok', 'DEMO-ACC'),
      ),
    )
    const { result } = renderHook(() => useSession(['SPY']), { wrapper: createWrapper() })
    await act(async () => {
      await result.current.login()
    })
    seedTradeState()

    const observed: string[] = []
    const unsub = useSessionStore.subscribe(s => observed.push(`${s.environment}:${s.cst}`))
    await act(async () => {
      await result.current.login({ environment: 'LIVE' })
    })
    unsub()

    const s = useSessionStore.getState()
    expect(s.environment).toBe('LIVE')
    expect(s.cst).toBe('live-cst')
    expect(s.selectedAccountId).toBe('LIVE-ACC')
    // Never an intermediate state pairing one environment with the other's tokens (or none).
    observed.forEach(pair => expect(['DEMO:demo-cst', 'LIVE:live-cst']).toContain(pair))
    expect(tradeIsEmpty()).toBe(true)
  })

  it('(14) logout resets the trade state', async () => {
    const { result } = renderHook(() => useSession(['SPY']), { wrapper: createWrapper() })
    act(() => {
      useSessionStore.getState().setSession({ cst: 'c', securityToken: 't', environment: 'DEMO', accountId: 'A' })
    })
    seedTradeState()

    act(() => {
      result.current.logout()
    })

    expect(useSessionStore.getState().isAuthenticated).toBe(false)
    expect(tradeIsEmpty()).toBe(true)
  })

  it('(14) persisted trade state from another environment/account is discarded at login', async () => {
    localStorage.setItem(OWNER_KEY, JSON.stringify({ env: 'LIVE', accountId: 'LIVE-ACC' }))
    seedTradeState()
    server.use(http.post('*/api/session', () => sessionResponse('demo-cst', 'demo-tok', 'DEMO-ACC')))
    const { result } = renderHook(() => useSession(['SPY']), { wrapper: createWrapper() })

    await act(async () => {
      await result.current.login()
    })

    expect(tradeIsEmpty()).toBe(true)
    expect(JSON.parse(localStorage.getItem(OWNER_KEY) || 'null')).toEqual({ env: 'DEMO', accountId: 'DEMO-ACC' })
  })

  it('(14) persisted trade state for the same environment/account survives a reload login', async () => {
    localStorage.setItem(OWNER_KEY, JSON.stringify({ env: 'DEMO', accountId: 'DEMO-ACC' }))
    seedTradeState()
    server.use(http.post('*/api/session', () => sessionResponse('demo-cst', 'demo-tok', 'DEMO-ACC')))
    const { result } = renderHook(() => useSession(['SPY']), { wrapper: createWrapper() })

    await act(async () => {
      await result.current.login()
    })

    expect(useTradeStore.getState().pendingOrders.OLDREF).toBeDefined()
  })
})
