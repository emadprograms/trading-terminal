import { describe, it, expect, beforeEach, vi } from 'vitest'

const load = async (saved: unknown) => {
  localStorage.clear()
  localStorage.setItem('workspace-storage', JSON.stringify({ state: saved, version: 0 }))
  vi.resetModules()
  const { useWorkspaceStore } = await import('./useWorkspaceStore')
  await useWorkspaceStore.persist.rehydrate()
  return useWorkspaceStore.getState()
}

describe('useWorkspaceStore - bottom bar figures', () => {
  beforeEach(() => localStorage.clear())

  it('shows every figure by default', async () => {
    const state = await load({ theme: 'oled' })
    expect(state.bottomBarFigures).toEqual({ equity: true, margin: true, available: true, pnl: true })
  })

  it('carries over an older save that had PnL turned off', async () => {
    const state = await load({ theme: 'oled', showPnl: false })
    expect(state.bottomBarFigures).toEqual({ equity: true, margin: true, available: true, pnl: false })
    expect('showPnl' in state).toBe(false)
  })

  it('keeps the saved choice of figures', async () => {
    const state = await load({ theme: 'oled', bottomBarFigures: { equity: true, margin: false, available: false, pnl: true } })
    expect(state.bottomBarFigures).toEqual({ equity: true, margin: false, available: false, pnl: true })
  })

  it('drops a margin level choice left in an older save', async () => {
    const state = await load({ theme: 'oled', bottomBarFigures: { equity: true, margin: true, available: true, marginLevel: true, pnl: true } })
    expect(state.bottomBarFigures).toEqual({ equity: true, margin: true, available: true, pnl: true })
  })
})
