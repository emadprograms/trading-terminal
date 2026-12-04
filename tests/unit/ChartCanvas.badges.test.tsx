import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/react';
import { ChartCanvas } from '../../src/components/ChartCanvas';
import type { ChartMarker } from '../../src/lib/TradePlugin';

/**
 * Regression test for issue (7) of chart-execution-markers:
 * position/order badges (zIndex 20) used to float above the loading overlay (zIndex 10)
 * while the chart was (re)loading after a symbol switch.
 */

const markers: ChartMarker[] = [
  { id: 'A1', epic: 'AAPL', price: 100, direction: 'BUY', size: 3, type: 'POSITION' },
  { id: 'A1_SL', epic: 'AAPL', price: 95, direction: 'SELL', size: 3, type: 'ORDER', label: 'SL', isDashed: true, parentPrice: 100 },
];

function renderCanvas(isHydrated: boolean) {
  const utils = render(
    <ChartCanvas
      chartContainerRef={{ current: null }}
      chartRef={{ current: null }}
      priceSeriesRef={{ current: null }}
      isDrawingMode={false}
      isViewModified={false}
      resetView={vi.fn()}
      markers={markers}
      onRegisterBadge={vi.fn()}
      isHydrated={isHydrated}
    />
  );
  // Simulate TradePlugin positioning/revealing the badge roots on its next paint
  const badges = Array.from(utils.container.querySelectorAll<HTMLElement>('.trade-badge-tv'));
  badges.forEach(b => { (b.parentElement as HTMLElement).style.display = 'flex'; });
  return { ...utils, badges };
}

describe('ChartCanvas trade badges', () => {
  it('hides trade badges while the chart is loading', () => {
    const { badges } = renderCanvas(false);
    expect(badges).toHaveLength(2);
    badges.forEach(b => expect(b).not.toBeVisible());
  });

  it('shows trade badges once the chart is hydrated', () => {
    const { badges } = renderCanvas(true);
    expect(badges).toHaveLength(2);
    badges.forEach(b => expect(b).toBeVisible());
  });

  it('keeps new badges hidden until TradePlugin positions them (no flash at top:0)', () => {
    const { container } = render(
      <ChartCanvas
        chartContainerRef={{ current: null }}
        chartRef={{ current: null }}
        priceSeriesRef={{ current: null }}
        isDrawingMode={false}
        isViewModified={false}
        resetView={vi.fn()}
        markers={markers}
        onRegisterBadge={vi.fn()}
        isHydrated={true}
      />
    );
    container.querySelectorAll<HTMLElement>('.trade-badge-tv').forEach(b => expect(b).not.toBeVisible());
  });
});
