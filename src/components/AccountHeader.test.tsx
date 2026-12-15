import { render, screen, act, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { server } from '../../tests/setup'
import { AccountHeader } from './AccountHeader'
import { useSessionStore } from '../store/useSessionStore'
import { useWorkspaceStore, DEFAULT_BOTTOM_BAR_FIGURES } from '../store/useWorkspaceStore'
import { describe, it, expect, beforeEach } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import React from 'react'

const Wrapper = ({ children }: { children: React.ReactNode }) => {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  })
  return (
    <QueryClientProvider client={queryClient}>
      {children}
    </QueryClientProvider>
  )
}

describe('AccountHeader', () => {
  beforeEach(() => {
    useSessionStore.getState().clearTokens()
    useWorkspaceStore.setState({ bottomBarFigures: { ...DEFAULT_BOTTOM_BAR_FIGURES } })
  })

  it('has no PnL on/off button in the top bar: it lives in Settings', () => {
    render(<AccountHeader />, { wrapper: Wrapper })
    expect(screen.queryByRole('button', { name: /PnL/i })).toBeNull()
  })

  it('shows no session when not authenticated', () => {
    render(<AccountHeader />, { wrapper: Wrapper })

    expect(screen.getByText('No Active Session')).toBeInTheDocument()
    })

  it('no longer holds the Online indicator: it moved to the bottom bar', () => {
    render(<AccountHeader />, { wrapper: Wrapper })

    expect(screen.queryByTestId('online-indicator')).toBeNull()
    expect(screen.queryByText('ONLINE')).toBeNull()
    expect(screen.queryByText('DISCONNECTED')).toBeNull()
    })

    it('shows account data when authenticated', async () => {
    useSessionStore.getState().setTokens('test-cst', 'test-token')
    useSessionStore.setState({ isWsConnected: true })

    render(<AccountHeader />, { wrapper: Wrapper })


    // Wait for query to resolve (MSW handles the response)
    const balanceValues = await screen.findAllByText(/\$10,000\.00/i)
    expect(balanceValues.length).toBeGreaterThan(0)
  })

  describe('metrics derived from the Capital.com accounts payload', () => {
    const serveAccounts = (accounts: unknown[]) =>
      server.use(http.get('*/api/accounts/v1/accounts', () => HttpResponse.json({ accounts })))

    const login = (accountId: string | null = 'ACC') =>
      useSessionStore.getState().setSession({ cst: 'c', securityToken: 't', environment: 'DEMO', accountId })

    /** Text under a metric label, or null when the metric is not shown. */
    const metric = (label: string) =>
      screen.queryByText(label, { selector: '.label' })?.parentElement?.querySelector('.value')?.textContent ?? null

    const loaded = () => waitFor(() => expect(metric('EQUITY') ?? metric('STATUS')).not.toBe('...'))

    it('shows equity, used margin and margin level for the documented payload shape (balance already includes P&L)', async () => {
      // Sample from open-api.capital.com: balance = deposit + profitLoss.
      serveAccounts([{ accountId: 'ACC', currency: 'USD', balance: { balance: 92.89, deposit: 90.38, profitLoss: 2.51, available: 64.66 } }])
      login()
      render(<AccountHeader />, { wrapper: Wrapper })
      await loaded()

      expect(metric('EQUITY')).toBe('$92.89') // P&L is not added twice
      expect(metric('MARGIN')).toBe('$28.23') // equity - available, not the deposit
      expect(metric('AVAILABLE')).toBe('$64.66')
      expect(metric('MARGIN LVL')).toBe('329.05%')
      expect(metric('PnL')).toBe('$2.51')
    })

    it('shows demo figures in blue with a Demo account hover label, and no LIVE word', async () => {
      serveAccounts([{ accountId: 'ACC', currency: 'USD', balance: { balance: 92.89, deposit: 90.38, profitLoss: 2.51, available: 64.66 } }])
      login()
      const { container } = render(<AccountHeader />, { wrapper: Wrapper })
      await loaded()

      const header = container.querySelector('.account-header')!
      expect(header).toHaveClass('env-demo')
      expect(header).toHaveAttribute('title', 'Demo account')
      expect(screen.queryByText('LIVE')).toBeNull()
    })

    it('shows live figures in red with a visible LIVE word and a Live account hover label', async () => {
      serveAccounts([{ accountId: 'ACC', currency: 'USD', balance: { balance: 92.89, deposit: 90.38, profitLoss: 2.51, available: 64.66 } }])
      useSessionStore.getState().setSession({ cst: 'c', securityToken: 't', environment: 'LIVE', accountId: 'ACC' })
      const { container } = render(<AccountHeader />, { wrapper: Wrapper })
      await loaded()

      const header = container.querySelector('.account-header')!
      expect(header).toHaveClass('env-live')
      expect(header).toHaveAttribute('title', 'Live account')
      expect(screen.getByText('LIVE')).toHaveClass('live-badge')
      expect(metric('EQUITY')).toBe('$92.89')
    })

    it('shows a loss as |x| with no minus sign, in plain grey', async () => {
      serveAccounts([{ accountId: 'ACC', currency: 'USD', balance: { balance: 87.88, deposit: 90.38, profitLoss: -2.5, available: 60 } }])
      login()
      render(<AccountHeader />, { wrapper: Wrapper })
      await loaded()

      expect(metric('PnL')).toBe('|$2.50|')
      const value = screen.queryByText('PnL', { selector: '.label' })!.parentElement!.querySelector('.value')!
      expect(value).toHaveClass('pnl-value')
      expect(value).not.toHaveClass('neg')
      expect(value).not.toHaveClass('pos')
    })

    it('shows a profit plainly, with no plus sign or pipes', async () => {
      serveAccounts([{ accountId: 'ACC', currency: 'USD', balance: { balance: 92.89, deposit: 90.38, profitLoss: 2.51, available: 64.66 } }])
      login()
      render(<AccountHeader />, { wrapper: Wrapper })
      await loaded()

      expect(metric('PnL')).toBe('$2.51')
    })

    it('shows only the figures picked in Settings', async () => {
      useWorkspaceStore.setState({ bottomBarFigures: { equity: true, margin: false, available: true, marginLevel: false, pnl: false } })
      serveAccounts([{ accountId: 'ACC', currency: 'USD', balance: { balance: 92.89, deposit: 90.38, profitLoss: 2.51, available: 64.66 } }])
      login()
      render(<AccountHeader />, { wrapper: Wrapper })
      await loaded()

      expect(metric('EQUITY')).toBe('$92.89')
      expect(metric('AVAILABLE')).toBe('$64.66')
      expect(metric('MARGIN')).toBeNull()
      expect(metric('MARGIN LVL')).toBeNull()
      expect(metric('PnL')).toBeNull()
    })

    it('hides the PnL when it is turned off in Settings', async () => {
      useWorkspaceStore.setState({ bottomBarFigures: { ...DEFAULT_BOTTOM_BAR_FIGURES, pnl: false } })
      serveAccounts([{ accountId: 'ACC', currency: 'USD', balance: { balance: 92.89, deposit: 90.38, profitLoss: 2.51, available: 64.66 } }])
      login()
      render(<AccountHeader />, { wrapper: Wrapper })
      await loaded()

      expect(metric('EQUITY')).toBe('$92.89')
      expect(metric('PnL')).toBeNull()
    })

    it('adds open P&L to equity when the payload balance equals the funds alone', async () => {
      serveAccounts([{ accountId: 'ACC', currency: 'USD', balance: { balance: 1000, deposit: 1000, profitLoss: -150, available: 650 } }])
      login()
      render(<AccountHeader />, { wrapper: Wrapper })
      await loaded()

      expect(metric('EQUITY')).toBe('$850.00')
      expect(metric('MARGIN')).toBe('$200.00')
      expect(metric('MARGIN LVL')).toBe('425.00%')
    })

    it('formats in the account currency', async () => {
      serveAccounts([{ accountId: 'ACC', currency: 'EUR', balance: { balance: 1234.5, deposit: 1200, profitLoss: 34.5, available: 1000 } }])
      login()
      render(<AccountHeader />, { wrapper: Wrapper })
      await loaded()

      expect(metric('EQUITY')).toBe('€1,234.50')
      expect(metric('MARGIN')).toBe('€234.50')
      expect(metric('AVAILABLE')).toBe('€1,000.00')
      expect(metric('PnL')).toBe('€34.50')
    })

    it('does not assume US dollars when the payload names no currency', async () => {
      serveAccounts([{ accountId: 'ACC', balance: { balance: 1500, deposit: 1500, profitLoss: 0, available: 1500 } }])
      login()
      render(<AccountHeader />, { wrapper: Wrapper })
      await loaded()

      expect(metric('EQUITY')).toBe('1,500.00')
    })

    it('hides the margin level when no margin is in use', async () => {
      serveAccounts([{ accountId: 'ACC', currency: 'USD', balance: { balance: 500, deposit: 500, profitLoss: 0, available: 500 } }])
      login()
      render(<AccountHeader />, { wrapper: Wrapper })
      await loaded()

      expect(metric('MARGIN')).toBe('$0.00')
      expect(metric('MARGIN LVL')).toBeNull()
    })

    it('hides what cannot be computed instead of showing zeros', async () => {
      serveAccounts([{ accountId: 'ACC', currency: 'USD', balance: { balance: 500, deposit: 500 } }])
      login()
      render(<AccountHeader />, { wrapper: Wrapper })
      await loaded()

      expect(metric('EQUITY')).toBe('$500.00')
      expect(metric('MARGIN')).toBeNull()
      expect(metric('AVAILABLE')).toBeNull()
      expect(metric('MARGIN LVL')).toBeNull()
      expect(metric('PnL')).toBeNull()
    })

    it('says the data is unavailable when the request fails', async () => {
      server.use(http.get('*/api/accounts/v1/accounts', () => new HttpResponse(null, { status: 500 })))
      login()
      render(<AccountHeader />, { wrapper: Wrapper })

      expect(await screen.findByText('Account data unavailable')).toBeInTheDocument()
      expect(screen.queryByText('$0.00')).toBeNull()
    })

    it('never shows another account\'s numbers when the selected account is missing from the list', async () => {
      serveAccounts([{ accountId: 'OTHER', currency: 'USD', balance: { balance: 777, deposit: 777, profitLoss: 0, available: 777 } }])
      login('ACC')
      render(<AccountHeader />, { wrapper: Wrapper })

      expect(await screen.findByText('Account data unavailable')).toBeInTheDocument()
      expect(screen.queryByText('$777.00')).toBeNull()
    })
  })

  it('does not show the previous account balance under a newly selected account (no keepPreviousData across keys)', async () => {
    let calls = 0
    let releaseSecond: () => void = () => {}
    const secondGate = new Promise<void>(r => { releaseSecond = r })
    server.use(
      http.get('*/api/accounts/v1/accounts', async () => {
        calls++
        if (calls > 1) await secondGate
        return HttpResponse.json({
          accounts: [
            { accountId: 'ACC-A', currency: 'USD', balance: { balance: 11111, available: 1, deposit: 11111, profitLoss: 0 } },
            { accountId: 'ACC-B', currency: 'USD', balance: { balance: 22222, available: 2, deposit: 22222, profitLoss: 0 } },
          ],
        })
      }),
    )
    useSessionStore.getState().setSession({ cst: 'c', securityToken: 't', environment: 'DEMO', accountId: 'ACC-A' })

    render(<AccountHeader />, { wrapper: Wrapper })
    expect((await screen.findAllByText('$11,111.00')).length).toBeGreaterThan(0)

    act(() => {
      useSessionStore.getState().setSelectedAccountId('ACC-B')
    })

    await waitFor(() => expect(screen.queryByText('$11,111.00')).toBeNull())
    releaseSecond()
    expect((await screen.findAllByText('$22,222.00')).length).toBeGreaterThan(0)
  })
})
