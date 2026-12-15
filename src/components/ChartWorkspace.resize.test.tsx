/**
 * Every multi-chart layout can be resized by dragging the dividers between charts.
 */
import React, { useEffect } from 'react'
import { render, fireEvent, screen, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'

// Real charts paint on canvas; a plain box with the style it is given is enough here.
vi.mock('./ChartUnit', () => ({
  default: ({ id, style }: { id: number; style: React.CSSProperties }) => (
    <div data-testid={`chart-${id}`} style={style} />
  ),
}))

import { ChartWorkspace } from './ChartWorkspace'
import { useWorkspace } from '../hooks/useWorkspace'

const RECT = { left: 0, top: 0, width: 1006, height: 806, right: 1006, bottom: 806, x: 0, y: 0, toJSON: () => ({}) }

const Harness: React.FC<{ layout: string; maximize?: number }> = ({ layout, maximize }) => {
  const ws = useWorkspace()
  useEffect(() => {
    ws.setLayoutMode(layout)
  }, [layout])
  useEffect(() => {
    if (maximize !== undefined) ws.toggleMaximize(maximize)
  }, [maximize])
  return (
    <ChartWorkspace
      layoutMode={ws.layoutMode}
      maximizedId={ws.maximizedId}
      panelSizes={ws.panelSizes}
      gridSplits={ws.gridSplits}
      activeGutter={ws.activeGutter}
      tickers={[]}
      sessionTicker="AAPL"
      drawings={{} as any}
      chartGroups={{}}
      groupTickers={{}}
      workspaceRef={ws.workspaceRef}
      selectedChartId={0}
      onSelectChart={() => {}}
      onToggleMaximize={ws.toggleMaximize}
      onUpdateDrawings={() => {}}
      onTickerChange={() => {}}
      onTimeframeChange={() => {}}
      onGroupChange={() => {}}
      onPointerDown={ws.handlePointerDown}
      onPointerMove={ws.handlePointerMove}
      onPointerEnd={ws.handlePointerEnd}
    />
  )
}

const setup = (layout: string) => {
  const utils = render(<Harness layout={layout} />)
  const main = document.querySelector('main.workspace') as HTMLElement
  main.getBoundingClientRect = () => RECT as DOMRect
  return { ...utils, main }
}

const drag = (gutter: HTMLElement, to: { clientX?: number; clientY?: number }) => {
  act(() => {
    fireEvent.pointerDown(gutter, { pointerId: 1, ...to })
    fireEvent.pointerMove(gutter, { pointerId: 1, ...to })
    fireEvent.pointerUp(gutter, { pointerId: 1, ...to })
  })
}

const flexGrow = (el: HTMLElement) => parseFloat(el.style.flex)

beforeEach(() => {
  localStorage.clear()
})

describe('resizing charts in multi-chart layouts', () => {
  it.each(['2v', '3v'])('drags a vertical divider in layout %s', (layout) => {
    setup(layout)
    const before = flexGrow(screen.getByTestId('chart-0'))
    drag(screen.getByTestId('gutter-v-0'), { clientX: 200 })
    const after = flexGrow(screen.getByTestId('chart-0'))
    expect(after).toBeLessThan(before)
    expect(after).toBeCloseTo((200 / RECT.width) * 100, 0)
  })

  it.each(['2h', '3h'])('drags a horizontal divider in layout %s', (layout) => {
    setup(layout)
    drag(screen.getByTestId('gutter-h-0'), { clientY: 300 })
    expect(flexGrow(screen.getByTestId('chart-0'))).toBeCloseTo((300 / RECT.height) * 100, 0)
  })

  it('drags the second divider of a three-chart strip without touching the first chart', () => {
    setup('3v')
    const first = flexGrow(screen.getByTestId('chart-0'))
    drag(screen.getByTestId('gutter-v-1'), { clientX: 900 })
    expect(flexGrow(screen.getByTestId('chart-0'))).toBe(first)
    expect(flexGrow(screen.getByTestId('chart-2'))).toBeLessThan(first)
  })

  it.each(['3', '3b', '3l', '3r', '4'])('drags the column and row dividers in grid layout %s', (layout) => {
    const { main } = setup(layout)
    expect(main.style.gridTemplateColumns).toBe('minmax(0, 50fr) minmax(0, 50fr)')
    // 3px edge + 25% of the 1000px of tracks.
    drag(screen.getByTestId('gutter-col'), { clientX: 253 })
    expect(main.style.gridTemplateColumns).toBe('minmax(0, 25fr) minmax(0, 75fr)')
    // 3px edge + 75% of the 800px of tracks.
    drag(screen.getByTestId('gutter-row'), { clientY: 603 })
    expect(main.style.gridTemplateRows).toBe('minmax(0, 75fr) minmax(0, 25fr)')
    // The dividers follow the new lines.
    expect(screen.getByTestId('gutter-col').style.left).toContain('0.25')
    expect(screen.getByTestId('gutter-row').style.top).toContain('0.75')
  })

  it('keeps each layout’s sizes when switching away and back', () => {
    const { rerender } = setup('4')
    drag(screen.getByTestId('gutter-col'), { clientX: 253 })
    rerender(<Harness layout="2v" />)
    rerender(<Harness layout="4" />)
    const main = document.querySelector('main.workspace') as HTMLElement
    expect(main.style.gridTemplateColumns).toBe('minmax(0, 25fr) minmax(0, 75fr)')
  })

  it('does not move anything once the pointer is released', () => {
    const { main } = setup('4')
    const gutter = screen.getByTestId('gutter-col')
    drag(gutter, { clientX: 253 })
    act(() => {
      fireEvent.pointerMove(gutter, { pointerId: 1, clientX: 800 })
    })
    expect(main.style.gridTemplateColumns).toBe('minmax(0, 25fr) minmax(0, 75fr)')
  })

  it('hides the dividers while a chart is maximized', () => {
    render(<Harness layout="4" maximize={1} />)
    expect(screen.queryByTestId('gutter-col')).toBeNull()
    expect(screen.queryByTestId('gutter-row')).toBeNull()
  })

  it('has no dividers in the single-chart layout', () => {
    setup('1')
    expect(screen.queryAllByRole('separator')).toHaveLength(0)
  })
})
