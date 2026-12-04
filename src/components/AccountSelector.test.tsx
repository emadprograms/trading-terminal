/**
 * Account switching (debug session: session-websocket-lifecycle, defect 7).
 */
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { http, HttpResponse } from 'msw'
import React from 'react'
import { server } from '../../tests/setup'

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock('../lib/ws-manager', () => ({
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

import { toast } from 'sonner'
import { AccountSelector } from './AccountSelector'
import { useSessionStore } from '../store/useSessionStore'
import { useTradeStore } from '../store/useTradeStore'
import { wsManager } from '../lib/ws-manager'
import { installSessionLifecycle } from '../lib/session-lifecycle'

const accounts = [
  { accountId: 'ACC-A', accountName: 'Alpha', preferred: true, balance: { balance: 1, available: 1, deposit: 0, profitLoss: 0 } },
  { accountId: 'ACC-B', accountName: 'Bravo', preferred: false, balance: { balance: 2, available: 2, deposit: 0, profitLoss: 0 } },
]

const Wrapper = ({ children }: { children: React.ReactNode }) => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
}

describe('AccountSelector', () => {
  let uninstall: () => void

  beforeEach(() => {
    vi.mocked(toast.error).mockClear()
    vi.mocked(wsManager.restart).mockClear()
    localStorage.removeItem('trade-storage-owner')
    useSessionStore.setState({ cst: 'c', securityToken: 't', isAuthenticated: true, environment: 'DEMO', selectedAccountId: 'ACC-A' })
    uninstall = installSessionLifecycle()
    useTradeStore.setState({
      positions: [{ dealId: 'A-POS', epic: 'SPY', size: 1, direction: 'BUY', entryPrice: 1, timestamp: 1 } as any],
      pendingOrders: { AREF: { dealReference: 'AREF', status: 'ACCEPTED' } as any },
      executions: [{ id: 'A-EXEC', dealId: 'A-POS', action: 'ENTRY' } as any],
    })
    server.use(http.get('*/api/accounts/v1/accounts', () => HttpResponse.json({ accounts })))
  })

  afterEach(() => {
    uninstall()
  })

  it('switches the Capital.com session account (PUT /session) and resets the old account state', async () => {
    let putBody: any = null
    server.use(
      http.put('*/api/session', async ({ request }) => {
        putBody = await request.json()
        return HttpResponse.json({ dealingEnabled: true })
      }),
    )
    render(<AccountSelector />, { wrapper: Wrapper })
    const select = await screen.findByRole('combobox')
    await screen.findByRole('option', { name: 'Bravo' })

    fireEvent.change(select, { target: { value: 'ACC-B' } })

    await waitFor(() => expect(useSessionStore.getState().selectedAccountId).toBe('ACC-B'))
    expect(putBody).toEqual({ accountId: 'ACC-B' })
    const trade = useTradeStore.getState()
    expect(trade.positions).toEqual([])
    expect(trade.pendingOrders).toEqual({})
    expect(trade.executions).toEqual([])
    expect(wsManager.restart).toHaveBeenCalledTimes(1)
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('reverts the selection and shows a toast when the switch fails', async () => {
    server.use(
      http.put('*/api/session', () => HttpResponse.json({ errorCode: 'error.invalid.accountId' }, { status: 400 })),
    )
    render(<AccountSelector />, { wrapper: Wrapper })
    const select = (await screen.findByRole('combobox')) as HTMLSelectElement
    await screen.findByRole('option', { name: 'Bravo' })

    fireEvent.change(select, { target: { value: 'ACC-B' } })

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(select.value).toBe('ACC-A'))
    expect(useSessionStore.getState().selectedAccountId).toBe('ACC-A')
    expect(useTradeStore.getState().pendingOrders.AREF).toBeDefined()
    expect(wsManager.restart).not.toHaveBeenCalled()
  })
})
