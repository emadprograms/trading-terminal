/**
 * The remote watchlist sync must wait for an authenticated session
 * (debug session: session-websocket-lifecycle, defect 15 race), and the client
 * bundle must never reference broker credentials (defect 2).
 */
import { render, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { sessionState, syncWithRemote } = vi.hoisted(() => ({
  sessionState: { isAuthenticated: false },
  syncWithRemote: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('./store/useWatchlistStore', () => {
  const state = { symbols: [], syncWithRemote }
  const useWatchlistStore: any = (selector?: any) => (typeof selector === 'function' ? selector(state) : state)
  useWatchlistStore.getState = () => state
  useWatchlistStore.subscribe = () => () => {}
  return { useWatchlistStore }
})

vi.mock('./hooks/useDatabase', () => ({
  useDatabase: () => ({ tickers: [], isLoading: false, dbStatus: 'connected', isDbLoaded: true, handleFileUpload: vi.fn() }),
}))
vi.mock('./lib/db', () => ({
  DatabaseWorkerProxy: vi.fn().mockImplementation(() => ({ query: vi.fn().mockResolvedValue([]), close: vi.fn() })),
}))
vi.mock('./hooks/useSession', () => ({
  useSession: () => ({
    sessionTicker: 'AAPL',
    setSessionTicker: vi.fn(),
    login: vi.fn().mockResolvedValue(undefined),
    isAuthenticated: sessionState.isAuthenticated,
    isLoggingIn: false,
    isLoginError: false,
    loginError: null,
    resetLogin: vi.fn(),
  }),
}))
vi.mock('./hooks/useWorkspace', () => ({
  useWorkspace: () => ({
    layoutMode: 'default', setLayoutMode: vi.fn(), maximizedId: null, toggleMaximize: vi.fn(), panelSizes: {},
    activeGutter: null, groupTickers: [], chartGroups: [], workspaceRef: { current: null },
    handlePointerDown: vi.fn(), handlePointerMove: vi.fn(), handlePointerEnd: vi.fn(), handleTickerChange: vi.fn(),
    handleGroupChange: vi.fn(), handleTimeframeChange: vi.fn(), handleSelectChart: vi.fn(), selectedChartId: null,
  }),
}))
vi.mock('./hooks/usePortfolio', () => ({
  usePortfolio: () => ({ totalRealized: 0, totalUnrealized: 0, handlePnLUpdate: vi.fn() }),
}))
vi.mock('./hooks/useDrawings', () => ({
  useDrawings: () => ({ drawings: [], handleUpdateDrawings: vi.fn() }),
}))
vi.mock('./store/useSessionStore', () => {
  const state = { environment: 'DEMO' }
  const useSessionStore: any = (selector?: any) => (typeof selector === 'function' ? selector(state) : state)
  useSessionStore.getState = vi.fn().mockReturnValue(state)
  return { useSessionStore }
})
vi.mock('sonner', () => ({ Toaster: () => null, toast: { error: vi.fn(), success: vi.fn() } }))
// This file is about session ordering. Real charts would paint on jsdom's canvas
// from animation frames and throw unhandled errors after the assertions.
vi.mock('./components/ChartWorkspace', () => ({ ChartWorkspace: () => null }))

import App from './App'

const renderApp = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <App />
    </QueryClientProvider>
  )

describe('App session ordering', () => {
  beforeEach(() => {
    syncWithRemote.mockClear()
  })

  it('does not sync the remote watchlist before the session is authenticated', async () => {
    sessionState.isAuthenticated = false
    renderApp()
    // Give the dynamic import a chance to resolve.
    await new Promise(r => setTimeout(r, 50))
    expect(syncWithRemote).not.toHaveBeenCalled()
  })

  it('syncs the remote watchlist once authenticated', async () => {
    sessionState.isAuthenticated = true
    renderApp()
    await waitFor(() => expect(syncWithRemote).toHaveBeenCalledTimes(1))
  })
})

describe('client bundle credential hygiene', () => {
  it('no source file under src/ reads broker credentials from VITE_ env (Vite would inline them)', () => {
    const sources = import.meta.glob(['./**/*.{ts,tsx,js,jsx}', '!./**/*.test.{ts,tsx}'], {
      query: '?raw',
      import: 'default',
      eager: true,
    }) as Record<string, string>
    expect(Object.keys(sources).length).toBeGreaterThan(20) // the scan actually saw the source tree
    const offenders = Object.entries(sources)
      .filter(([, text]) => /VITE_CAPITAL_(USER|PASSWORD|API_KEY)/.test(text))
      .map(([file]) => file)
    expect(offenders).toEqual([])
  })
})
