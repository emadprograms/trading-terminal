/**
 * App layout: account figures and the session controls sit in the top bar above the charts;
 * the panel tabs (left) and the clock (right) sit in the bottom bar under them.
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
vi.mock('./components/ChartWorkspace', () => ({ ChartWorkspace: () => null }))

vi.mock('./components/AccountHeader', () => ({
  AccountHeader: () => (
    <div className="account-header" data-testid="account-figures">EQUITY MARGIN AVAILABLE MARGIN LVL PnL</div>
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

describe('App layout: top bar and bottom bar', () => {
  it('puts the top bar first and the bottom bar last in the chart column', () => {
    renderApp()
    const main = document.querySelector('.main-content') as HTMLElement
    const kids = Array.from(main.children) as HTMLElement[]
    expect(kids[0]).toHaveClass('top-bar')
    expect(kids[kids.length - 1]).toHaveClass('bottom-panel')
    expect(kids[kids.length - 1].querySelector('.bottom-bar')).not.toBeNull()
  })

  it('shows the account figures and session controls in the top bar, without the clock', () => {
    renderApp()
    const top = document.querySelector('.top-bar') as HTMLElement
    expect(within(top).getByTestId('account-figures')).toHaveTextContent('EQUITY MARGIN AVAILABLE')
    expect(within(top).getByRole('button', { name: 'Settings' })).toBeInTheDocument()
    expect(within(top).getByText('DEMO')).toBeInTheDocument()
    expect(within(top).queryByTestId('clock')).toBeNull()
  })

  it('puts the account figures on the right, just before the settings button', () => {
    renderApp()
    const top = document.querySelector('.top-bar') as HTMLElement
    const right = top.lastElementChild as HTMLElement
    const figures = within(top).getByTestId('account-figures')
    const settings = within(top).getByRole('button', { name: 'Settings' })
    expect(right).toContainElement(figures)
    expect(right).toContainElement(settings)
    expect(figures.compareDocumentPosition(settings) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // The chart layout choice stays on the left.
    expect(top.firstElementChild).toContainElement(within(top).getByRole('button', { name: 'Chart layout' }))
  })

  it('shows the clock only in the bottom bar, on its right side', () => {
    renderApp()
    const clocks = document.querySelectorAll('[data-testid="clock"]')
    expect(clocks).toHaveLength(1)
    const bottom = document.querySelector('.bottom-bar') as HTMLElement
    expect(bottom.lastElementChild).toContainElement(clocks[0] as HTMLElement)
    expect(within(bottom).queryByTestId('account-figures')).toBeNull()
  })

  it('has no left sidebar: the charts start at the left edge', () => {
    renderApp()
    expect(document.querySelector('.sidebar')).toBeNull()
    const app = document.querySelector('.app-container') as HTMLElement
    expect(app.firstElementChild).toHaveClass('main-content')
  })

  it('puts the chart layout choice in the top bar', () => {
    renderApp()
    const top = document.querySelector('.top-bar') as HTMLElement
    fireEvent.click(within(top).getByRole('button', { name: 'Chart layout' }))
    const menu = screen.getByRole('menu', { name: 'Chart layouts' })
    expect(within(menu).getByTitle('Layout 1')).toBeInTheDocument()
    expect(within(menu).getByTitle('Layout 4')).toBeInTheDocument()
    // The top bar clips whatever hangs below it, so the list must not live inside it.
    expect(top.contains(menu)).toBe(false)
  })

  it('puts the Online dot on the right of the bottom bar, not in the top bar', () => {
    renderApp()
    const top = document.querySelector('.top-bar') as HTMLElement
    expect(within(top).queryByTestId('online-indicator')).toBeNull()
    const bottom = document.querySelector('.bottom-bar') as HTMLElement
    expect(bottom.lastElementChild!.querySelector('[data-testid="online-indicator"]')).not.toBeNull()
  })

  it('opens the panel full width under the charts, inside the chart column', () => {
    renderApp()
    const bottom = document.querySelector('.bottom-bar') as HTMLElement
    fireEvent.click(within(bottom).getByTitle('Order History'))
    const panel = document.querySelector('.bottom-panel.open') as HTMLElement
    expect(panel).not.toBeNull()
    expect(panel.parentElement).toHaveClass('main-content')
    expect(panel.previousElementSibling).not.toBeNull()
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
