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
import { useWorkspaceStore, DEFAULT_BOTTOM_BAR_FIGURES } from '../store/useWorkspaceStore'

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
    useWorkspaceStore.setState({ theme: 'oled', bottomBarFigures: { ...DEFAULT_BOTTOM_BAR_FIGURES }, clockTimeZone: 'Asia/Bahrain' } as any)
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

  it('picks which account figures the bottom bar shows, in its own Bottom bar group under Appearance', () => {
    renderMenu()
    open()
    const appearance = screen.getByRole('region', { name: 'Appearance' })
    expect(within(appearance).getByRole('group', { name: 'Theme' })).toBeInTheDocument()
    const bottomBar = within(appearance).getByRole('group', { name: 'Bottom bar' })
    const figures = within(bottomBar).getByRole('group', { name: 'Figures shown (pick any)' })
    const buttons = within(figures).getAllByRole('button')
    expect(buttons.map((b) => b.textContent)).toEqual(['Equity', 'Margin', 'Available', 'PnL'])
    buttons.forEach((b) => expect(b).toHaveAttribute('aria-pressed', 'true'))

    // Each one turns on and off by itself; several can be off at once.
    fireEvent.click(within(figures).getByRole('button', { name: 'Margin' }))
    fireEvent.click(within(figures).getByRole('button', { name: 'PnL' }))
    expect(useWorkspaceStore.getState().bottomBarFigures).toEqual({ equity: true, margin: false, available: true, pnl: false })
    expect(within(figures).getByRole('button', { name: 'Margin' })).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(within(figures).getByRole('button', { name: 'PnL' }))
    expect(useWorkspaceStore.getState().bottomBarFigures.pnl).toBe(true)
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

  it('sets the time zone of the clock and chart time axis, Bahrain by default', () => {
    renderMenu()
    open()
    const select = screen.getByRole('combobox', { name: 'Time zone (clock and chart time axis)' }) as HTMLSelectElement
    expect(select.value).toBe('Asia/Bahrain')
    fireEvent.change(select, { target: { value: 'America/New_York' } })
    expect(useWorkspaceStore.getState().clockTimeZone).toBe('America/New_York')
    expect(select.value).toBe('America/New_York')
  })
})
