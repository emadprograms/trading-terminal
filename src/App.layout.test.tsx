/**
 * App layout: no top bar. Settings and the chart layout sit at the bottom of a thin left bar;
 * the bottom bar holds the panel tabs (left), the clock (middle) and the account figures (right).
 */
import React from 'react'
import { render, within, fireEvent, screen } from '@testing-library/react'
import { describe, it, expect, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { sessionState, syncWithRemote } = vi.hoisted(() => ({
  sessionState: { isAuthenticated: true },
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
vi.mock('./components/ChartWorkspace', () => ({ ChartWorkspace: () => <main className="workspace" data-testid="charts" /> }))

vi.mock('./components/AccountHeader', () => ({
  AccountHeader: () => (
    <div className="account-header" data-testid="account-figures">EQUITY MARGIN AVAILABLE PnL</div>
  ),
}))
vi.mock('./components/OrderPanel', () => ({ OrderPanel: () => <aside className="order-panel" data-testid="order-panel" /> }))
vi.mock('./components/OrderHistory', () => ({ OrderHistory: () => <div>order-history-body</div> }))
vi.mock('./components/Watchlist', () => ({ Watchlist: () => <div>watchlist-body</div> }))
vi.mock('./components/TradeLog', () => ({ TradeLog: () => <div>trade-log-body</div> }))

import App from './App'

const renderApp = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <App />
    </QueryClientProvider>
  )

describe('App layout: left bar and bottom bar, no top bar', () => {
  it('has no top bar: the charts come first in the chart column and the bottom bar last', () => {
    renderApp()
    expect(document.querySelector('.top-bar')).toBeNull()
    expect(document.querySelector('.terminal-header')).toBeNull()
    const main = document.querySelector('.main-content') as HTMLElement
    const kids = Array.from(main.children) as HTMLElement[]
    expect(kids[0]).toHaveClass('workspace')
    expect(kids[kids.length - 1]).toHaveClass('bottom-panel')
    expect(kids[kids.length - 1].querySelector('.bottom-bar')).not.toBeNull()
  })

  it('has a left bar before the charts, with the chart layout and Settings at its bottom', () => {
    renderApp()
    const app = document.querySelector('.app-container') as HTMLElement
    const rail = app.firstElementChild as HTMLElement
    expect(rail).toHaveClass('left-rail')
    expect(rail.nextElementSibling).toHaveClass('main-content')
    const bottom = rail.querySelector('.left-rail-bottom') as HTMLElement
    expect(rail.lastElementChild).toBe(bottom)
    expect(within(bottom).getByRole('button', { name: 'Chart layout' })).toBeInTheDocument()
    expect(within(bottom).getByRole('button', { name: 'Settings' })).toBeInTheDocument()
    expect(within(bottom).getByText('DEMO')).toBeInTheDocument()
  })

  it('puts the clock in the middle of the bottom bar and the account figures on the right', () => {
    renderApp()
    const bar = document.querySelector('.bottom-bar') as HTMLElement
    const parts = Array.from(bar.children) as HTMLElement[]
    expect(parts.map((p) => p.className)).toEqual(['bottom-bar-tabs', 'bottom-bar-center', 'bottom-bar-right'])
    expect(within(parts[1]).getByTestId('clock')).toBeInTheDocument()
    expect(within(parts[2]).getByTestId('account-figures')).toHaveTextContent('EQUITY MARGIN AVAILABLE')
    expect(document.querySelectorAll('[data-testid="clock"]')).toHaveLength(1)
  })

  it('opens the chart layout list outside the left bar', () => {
    renderApp()
    const rail = document.querySelector('.left-rail') as HTMLElement
    fireEvent.click(within(rail).getByRole('button', { name: 'Chart layout' }))
    const menu = screen.getByRole('menu', { name: 'Chart layouts' })
    expect(within(menu).getByTitle('Layout 1')).toBeInTheDocument()
    expect(within(menu).getByTitle('Layout 4')).toBeInTheDocument()
    expect(rail.contains(menu)).toBe(false)
  })

  it('keeps the market session dot beside the clock in the middle of the bottom bar', () => {
    renderApp()
    const center = document.querySelector('.bottom-bar .bottom-bar-center') as HTMLElement
    const dot = center.querySelector('.market-session') as HTMLElement
    expect(dot).not.toBeNull()
    expect(dot.nextElementSibling).toBe(within(center).getByTestId('clock'))
  })

  it('opens the panel full width under the charts, inside the chart column', () => {
    renderApp()
    const bottom = document.querySelector('.bottom-bar') as HTMLElement
    fireEvent.click(within(bottom).getByTitle('Order History'))
    const panel = document.querySelector('.bottom-panel.open') as HTMLElement
    expect(panel).not.toBeNull()
    expect(panel.parentElement).toHaveClass('main-content')
    expect(panel.previousElementSibling).toHaveClass('workspace')
    expect(within(panel).getByRole('region', { name: 'Order History' })).toHaveTextContent('order-history-body')
  })

  it('puts the watchlist on the right rail under Order, not in the bottom bar', () => {
    renderApp()
    const bottom = document.querySelector('.bottom-bar') as HTMLElement
    expect(within(bottom).queryByTitle('Watchlist')).toBeNull()

    const rail = document.querySelector('.right-rail') as HTMLElement
    expect(within(rail).getAllByRole('button').map((b) => b.getAttribute('title'))).toEqual(['Order', 'Watchlist'])
    // The right side comes after the chart column.
    const app = document.querySelector('.app-container') as HTMLElement
    const kids = Array.from(app.children)
    expect(kids.indexOf(document.querySelector('.right-dock')!)).toBeGreaterThan(kids.indexOf(document.querySelector('.main-content')!))
  })
})
