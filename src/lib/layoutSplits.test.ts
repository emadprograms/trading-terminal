import { describe, it, expect } from 'vitest'
import {
  resizeStrip,
  clampSplit,
  gridSplitFromOffset,
  gridTemplate,
  defaultStripSizes,
  GRID_LAYOUTS,
  GRID_GUTTERS,
  MIN_PANE_PERCENT,
} from './layoutSplits'

describe('layout splits', () => {
  it('starts strip layouts with equal shares', () => {
    expect(defaultStripSizes('2v')).toEqual([50, 50])
    expect(defaultStripSizes('3h').map((n) => Math.round(n * 10) / 10)).toEqual([33.3, 33.3, 33.3])
  })

  it('moves only the two panes beside the divider', () => {
    expect(resizeStrip([50, 50], 0, 30)).toEqual([30, 70])
    const three = resizeStrip([30, 40, 30], 1, 50)
    expect(three).toEqual([30, 20, 50])
    expect(three.reduce((a, b) => a + b, 0)).toBe(100)
  })

  it('keeps every pane at least the minimum share', () => {
    expect(resizeStrip([50, 50], 0, 2)).toEqual([MIN_PANE_PERCENT, 100 - MIN_PANE_PERCENT])
    expect(resizeStrip([50, 50], 0, 99)).toEqual([100 - MIN_PANE_PERCENT, MIN_PANE_PERCENT])
    expect(clampSplit(-5)).toBe(MIN_PANE_PERCENT)
    expect(clampSplit(120)).toBe(100 - MIN_PANE_PERCENT)
  })

  it('ignores a divider that does not exist', () => {
    const sizes = [50, 50]
    expect(resizeStrip(sizes, 1, 40)).toBe(sizes)
    expect(resizeStrip(sizes, 0, NaN)).toBe(sizes)
  })

  it('turns a pointer offset into a grid split that puts the line under the pointer', () => {
    // 1006px wide: 2px padding each side and a 2px gap leave 1000px of tracks.
    expect(gridSplitFromOffset(3 + 250, 1006)).toBeCloseTo(25)
    expect(gridSplitFromOffset(3 + 500, 1006)).toBeCloseTo(50)
    expect(gridSplitFromOffset(0, 1006)).toBe(MIN_PANE_PERCENT)
  })

  it('builds column and row templates from the split', () => {
    expect(gridTemplate({ col: 30, row: 60 })).toEqual({
      gridTemplateColumns: 'minmax(0, 30fr) minmax(0, 70fr)',
      gridTemplateRows: 'minmax(0, 60fr) minmax(0, 40fr)',
    })
  })

  it('has dividers for every grid layout', () => {
    for (const id of GRID_LAYOUTS) expect(GRID_GUTTERS[id]).toBeDefined()
  })
})
