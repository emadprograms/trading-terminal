import { render, screen, fireEvent, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import React from 'react'

vi.mock('../services/client', () => ({
  api: { get: vi.fn().mockReturnValue({ json: () => Promise.resolve({ liveTradingAllowed: false }) }) },
}))
vi.mock('../services/account', () => ({
  accountApi: { fetchAccounts: vi.fn().mockResolvedValue([]) },
}))

import { SettingsMenu } from './SettingsMenu'
import { useSettingsStore } from '../store/useSettingsStore'
import { useSessionStore } from '../store/useSessionStore'
import { useWorkspaceStore } from '../store/useWorkspaceStore'

const renderMenu = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SettingsMenu login={vi.fn()} isLoggingIn={false} />
    </QueryClientProvider>,
  )

const open = () => fireEvent.click(screen.getByRole('button', { name: 'Settings' }))

describe('SettingsMenu', () => {
  beforeEach(() => {
    useSettingsStore.setState({ orderSettings: {}, bracketDefaults: { startWith: 'both', stopPercent: 0.5, rewardRisk: 2 } } as any)
    useSessionStore.getState().setEnvironment('DEMO')
    useWorkspaceStore.setState({ theme: 'oled', showPnl: true } as any)
  })

  it('shows the mode on the button', () => {
    renderMenu()
    expect(screen.getByRole('button', { name: 'Settings' })).toHaveTextContent('DEMO')
    expect(screen.getByText('DEMO')).toHaveClass('demo')
  })

  it('shows LIVE on the button when live', () => {
    useSessionStore.getState().setEnvironment('LIVE')
    renderMenu()
    expect(screen.getByRole('button', { name: 'Settings' })).toHaveTextContent('LIVE')
    expect(screen.getByText('LIVE')).toHaveClass('live')
  })

  it('opens a menu with the SL / TP default, mode, account and theme', () => {
    renderMenu()
    expect(screen.queryByRole('dialog')).toBeNull()
    open()
    const menu = screen.getByRole('dialog', { name: 'Settings' })
    expect(within(menu).getByRole('radio', { name: 'SL and TP' })).toHaveAttribute('aria-checked', 'true')
    expect(within(menu).getByRole('button', { name: /DEMO/ })).toBeInTheDocument()
    expect(within(menu).getByRole('button', { name: /LIVE/ })).toBeInTheDocument()
    expect(within(menu).getByRole('radio', { name: 'Black' })).toHaveAttribute('aria-checked', 'true')
  })

  it('choosing SL only becomes the default for every chart', () => {
    renderMenu()
    open()
    fireEvent.click(screen.getByRole('radio', { name: 'SL only' }))
    expect(useSettingsStore.getState().bracketDefaults.startWith).toBe('sl')
    expect(screen.getByRole('radio', { name: 'SL only' })).toHaveAttribute('aria-checked', 'true')
  })

  it('edits the auto stop percent and target multiple', () => {
    renderMenu()
    open()
    fireEvent.change(screen.getByLabelText('Stop loss distance (% of price)'), { target: { value: '0.8' } })
    fireEvent.change(screen.getByLabelText('Take profit distance (x the stop)'), { target: { value: '3' } })
    expect(useSettingsStore.getState().bracketDefaults).toMatchObject({ stopPercent: 0.8, rewardRisk: 3, startWith: 'both' })
    expect(screen.getByTestId('settings-example')).toHaveTextContent('on a $200 stock the stop sits $1.6 beyond the closing price (the bid for a buy, the ask for a sell). The spread is added, so with a $0.1 spread the stop is $1.7 from the entry and the target $5.1.')
  })

  it('turns the profit and loss in the bottom bar on and off, in its own Bottom bar group under Appearance', () => {
    renderMenu()
    open()
    const appearance = screen.getByRole('region', { name: 'Appearance' })
    const groups = within(appearance).getAllByRole('group').map((g) => document.getElementById(g.getAttribute('aria-labelledby')!)?.textContent)
    expect(groups).toEqual(['Theme', 'Bottom bar'])
    const theme = within(appearance).getByRole('group', { name: 'Theme' })
    expect(within(theme).queryByRole('switch')).toBeNull()
    const bottomBar = within(appearance).getByRole('group', { name: 'Bottom bar' })
    // One on/off switch, not a Show / Hide pair.
    expect(within(appearance).queryByRole('radio', { name: 'Show' })).toBeNull()
    const toggle = within(bottomBar).getByRole('switch', { name: 'Show profit and loss' })
    expect(toggle).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(toggle)
    expect(useWorkspaceStore.getState().showPnl).toBe(false)
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    fireEvent.click(toggle)
    expect(useWorkspaceStore.getState().showPnl).toBe(true)
  })

  it('lists the sections in order: Account, Appearance, Orders', () => {
    renderMenu()
    open()
    const headings = within(screen.getByRole('dialog')).getAllByRole('heading').map((h) => h.textContent)
    expect(headings).toEqual(['Account', 'Appearance', 'Orders'])
    const orders = screen.getByRole('region', { name: 'Orders' })
    expect(within(orders).getByRole('group', { name: 'Stop loss and take profit' })).toBeInTheDocument()
  })

  it('offers all three themes, Light included', () => {
    renderMenu()
    open()
    fireEvent.click(screen.getByRole('radio', { name: 'Light' }))
    expect(useWorkspaceStore.getState().theme).toBe('light')
    expect(screen.getByRole('radio', { name: 'Light' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('radio', { name: 'Black' })).toHaveAttribute('aria-checked', 'false')
  })


  it('switches the theme', () => {
    renderMenu()
    open()
    fireEvent.click(screen.getByRole('radio', { name: 'Dark' }))
    expect(useWorkspaceStore.getState().theme).toBe('dark')
  })

  it('closes on Escape and on a click outside', () => {
    renderMenu()
    open()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    open()
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
