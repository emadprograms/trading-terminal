import { render, screen, act, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { server } from '../../tests/setup'
import { AccountHeader } from './AccountHeader'
import { useSessionStore } from '../store/useSessionStore'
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
  })

  it('should show offline state when not authenticated', () => {
    render(<AccountHeader />, { wrapper: Wrapper })

    expect(screen.getByText('DISCONNECTED')).toBeInTheDocument()
    expect(screen.getByTestId('online-indicator')).not.toHaveClass('status-online')
    })

    it('should show online state and account data when authenticated', async () => {
    useSessionStore.getState().setTokens('test-cst', 'test-token')
    useSessionStore.setState({ isWsConnected: true })

    render(<AccountHeader />, { wrapper: Wrapper })

    expect(screen.getByText('ONLINE')).toBeInTheDocument()
    expect(screen.getByTestId('online-indicator')).toHaveClass('status-online')

    
    // Wait for query to resolve (MSW handles the response)
    const balanceValues = await screen.findAllByText(/\$10,000\.00/i)
    expect(balanceValues.length).toBeGreaterThan(0)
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
            { accountId: 'ACC-A', balance: { balance: 11111, available: 1, deposit: 0, profitLoss: 0 } },
            { accountId: 'ACC-B', balance: { balance: 22222, available: 2, deposit: 0, profitLoss: 0 } },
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
