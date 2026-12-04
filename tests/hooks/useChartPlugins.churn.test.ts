import { renderHook } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useChartPlugins } from '../../src/hooks/chart/useChartPlugins';

// Lightweight plugin fakes: these tests are about hook identity/effect churn,
// not about plugin rendering.
const fakes = vi.hoisted(() => ({ setRays: vi.fn(), setRects: vi.fn(), setConfig: vi.fn() }));
vi.mock('../../src/lib/SessionShading', () => ({
  SessionShadingPlugin: class { setConfig = fakes.setConfig; },
}));
vi.mock('../../src/lib/VolumeProfilePlugin', () => ({
  VolumeProfilePlugin: class { setEnabled = vi.fn(); setData = vi.fn(); },
}));
vi.mock('../../src/lib/HorizontalRayPlugin', () => ({
  HorizontalRayPlugin: class { setRays = fakes.setRays; },
}));
vi.mock('../../src/lib/RectanglePlugin', () => ({
  RectanglePlugin: class { setRects = fakes.setRects; },
}));
vi.mock('../../src/lib/TradePlugin', () => ({ TradePlugin: class {} }));
vi.mock('../../src/lib/BoundaryLinePlugin', () => ({
  BoundaryLinePlugin: class { setBoundaryTime = vi.fn(); },
}));

describe('useChartPlugins churn', () => {
  const priceSeriesRef = { current: { attachPrimitive: vi.fn(), detachPrimitive: vi.fn() } as any };
  const drawings = { rays: [], rects: [] };
  const props = {
    priceSeriesRef,
    ticker: 'AAPL',
    timeframe: '5min' as const,
    showEth: false,
    showVP: false,
    boundaryTime: null,
    drawings,
  };

  beforeEach(() => vi.clearAllMocks());

  it('returns a stable updateShadingConfig while timeframe/showEth are unchanged', () => {
    const { result, rerender } = renderHook(p => useChartPlugins(p), { initialProps: props });
    const first = result.current.updateShadingConfig;
    rerender({ ...props });
    expect(result.current.updateShadingConfig).toBe(first);

    rerender({ ...props, showEth: true });
    expect(result.current.updateShadingConfig).not.toBe(first);
    result.current.updateShadingConfig(true);
    expect(fakes.setConfig).toHaveBeenLastCalledWith('5min', true);
  });
});
