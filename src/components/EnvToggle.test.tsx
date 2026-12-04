import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { EnvToggle } from './EnvToggle'
import { useSessionStore } from '../store/useSessionStore'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import React from 'react'

const Wrapper = ({ children }: { children: React.ReactNode }) => {
  const queryClient = new QueryClient()
  return (
    <QueryClientProvider client={queryClient}>
      {children}
    </QueryClientProvider>
  )
}

import { api } from '../services/client'

vi.mock('../services/client', () => ({
  api: { get: vi.fn() }
}))

/** What the local server answers on GET /api/config. */
const serverAnswers = (answer: Promise<unknown>) =>
  vi.mocked(api.get).mockReturnValue({ json: () => answer } as any)

describe('EnvToggle', () => {
  const mockLogin = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    serverAnswers(Promise.resolve({ liveTradingAllowed: true }))
    useSessionStore.getState().setEnvironment('DEMO')
  })

  it('should display current environment as active', async () => {
    render(<EnvToggle login={mockLogin} isLoggingIn={false} />, { wrapper: Wrapper })

    const demoBtn = screen.getByRole('button', { name: /DEMO/i })
    const liveBtn = screen.getByRole('button', { name: /LIVE/i })

    expect(demoBtn).toHaveAttribute('data-active', 'true')
    expect(liveBtn).toHaveAttribute('data-active', 'false')
    await waitFor(() => expect(liveBtn).not.toBeDisabled())
  })

  it('should call login when toggling environment', async () => {
    render(<EnvToggle login={mockLogin} isLoggingIn={false} />, { wrapper: Wrapper })

    const liveBtn = screen.getByRole('button', { name: /LIVE/i })

    await waitFor(() => {
      expect(liveBtn).not.toBeDisabled()
    })
    expect(api.get).toHaveBeenCalledWith('config')

    fireEvent.click(liveBtn)

    expect(mockLogin).toHaveBeenCalledWith({ environment: 'LIVE' })
  })

  it.each([
    ['the server does not allow LIVE', () => Promise.resolve({ liveTradingAllowed: false })],
    ['the answer has no verdict', () => Promise.resolve({ status: 'OK' })],
    ['the server cannot be asked', () => Promise.reject(new Error('offline'))],
  ])('keeps LIVE disabled when %s', async (_case, answer) => {
    const reply = answer()
    serverAnswers(reply)
    render(<EnvToggle login={mockLogin} isLoggingIn={false} />, { wrapper: Wrapper })
    await reply.catch(() => undefined)

    const liveBtn = screen.getByRole('button', { name: /LIVE/i })
    expect(liveBtn).toBeDisabled()
    expect(liveBtn.getAttribute('title')).toContain('ALLOW_LIVE_TRADING')
    fireEvent.click(liveBtn)
    expect(mockLogin).not.toHaveBeenCalled()
  })

  it('should show loading spinner when isLoggingIn is true', () => {
    render(<EnvToggle login={mockLogin} isLoggingIn={true} />, { wrapper: Wrapper })

    expect(screen.getByTestId('loading-spinner')).toBeInTheDocument()
  })

  it('should disable buttons when isLoggingIn is true', () => {
    render(<EnvToggle login={mockLogin} isLoggingIn={true} />, { wrapper: Wrapper })

    expect(screen.getByRole('button', { name: /DEMO/i })).toBeDisabled()
    expect(screen.getByRole('button', { name: /LIVE/i })).toBeDisabled()
  })
})
