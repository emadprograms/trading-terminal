import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, fireEvent, screen, cleanup } from '@testing-library/react';

vi.mock('../lib/ws-manager', () => ({
  wsManager: { subscribe: vi.fn(), unsubscribe: vi.fn() },
}));

import { ChartCanvas } from './ChartCanvas';
import { useAlertStore } from '../store/useAlertStore';

type SeriesRef = { current: any };

const makeSeries = (priceAt: (y: number) => number | null) => ({
  coordinateToPrice: vi.fn(priceAt),
});

function renderCanvas(ticker: string, priceSeriesRef: SeriesRef) {
  const chartContainerRef = React.createRef<HTMLDivElement>();
  const utils = render(
    <ChartCanvas
      chartContainerRef={chartContainerRef}
      chartRef={{ current: null }}
      priceSeriesRef={priceSeriesRef as any}
      ticker={ticker}
      isDrawingMode={false}
      isViewModified={false}
      resetView={() => {}}
      markers={[]}
      onRegisterBadge={() => {}}
      isHydrated={true}
    />,
  );
  return { ...utils, container: chartContainerRef };
}

const button = (root: HTMLElement) =>
  root.querySelector('[data-testid="crosshair-alert-btn"]') as HTMLButtonElement;

describe('CrosshairAlertButton (A1: listeners in production, A2: own chart ticker)', () => {
  beforeEach(() => {
    cleanup();
    useAlertStore.setState({ alerts: [], prefilledPrice: null, prefilledEpic: null });
  });

  it('shows the + button even though the price series is only created after the button mounted (prod mount order, no StrictMode)', () => {
    // As in ChartUnit: the parent fills priceSeriesRef in an effect that runs AFTER child effects.
    const priceSeriesRef: SeriesRef = { current: null };
    const { container } = renderCanvas('EURUSD', priceSeriesRef);
    priceSeriesRef.current = makeSeries(() => 1.0812345678);

    fireEvent.mouseMove(container.current!, { clientX: 300, clientY: 120 });

    const btn = button(container.current!);
    expect(btn.style.display).toBe('flex');
    expect(btn.style.top).toBe('120px');
    expect(priceSeriesRef.current.coordinateToPrice).toHaveBeenCalledWith(120);
  });

  it('clicking + opens the alert flow for THIS chart ticker with the crosshair price', () => {
    const priceSeriesRef: SeriesRef = { current: null };
    const { container } = renderCanvas('EURUSD', priceSeriesRef);
    priceSeriesRef.current = makeSeries(() => 1.0812345678);

    fireEvent.mouseMove(container.current!, { clientX: 300, clientY: 120 });
    fireEvent.click(button(container.current!));

    const s = useAlertStore.getState();
    expect(s.prefilledEpic).toBe('EURUSD');
    expect(s.prefilledPrice).toBe(1.08123); // 6 significant digits
  });

  it('targets the chart that was clicked, not another one', () => {
    const refA: SeriesRef = { current: null };
    const refB: SeriesRef = { current: null };
    const a = renderCanvas('EURUSD', refA);
    const b = renderCanvas('US500', refB);
    refA.current = makeSeries(() => 1.1);
    refB.current = makeSeries(() => 5012.25);

    fireEvent.mouseMove(b.container.current!, { clientX: 10, clientY: 50 });
    fireEvent.click(button(b.container.current!));
    expect(useAlertStore.getState().prefilledEpic).toBe('US500');
    expect(useAlertStore.getState().prefilledPrice).toBe(5012.25);
    expect(a.container.current).not.toBe(b.container.current);
  });

  it('still works after the chart is remounted (layout change gives a fresh, empty ref)', () => {
    const first: SeriesRef = { current: makeSeries(() => 10) };
    const r1 = renderCanvas('US500', first);
    r1.unmount();

    const second: SeriesRef = { current: null };
    const r2 = renderCanvas('US500', second);
    second.current = makeSeries(() => 20);
    fireEvent.mouseMove(r2.container.current!, { clientX: 5, clientY: 5 });
    expect(button(r2.container.current!).style.display).toBe('flex');
  });

  it('stays hidden when there is no price at the pointer and hides on mouse leave', () => {
    const ref: SeriesRef = { current: makeSeries(() => null) };
    const { container } = renderCanvas('EURUSD', ref);
    fireEvent.mouseMove(container.current!, { clientX: 5, clientY: 400 });
    expect(button(container.current!).style.display).toBe('none');

    ref.current = makeSeries(() => 1.2);
    fireEvent.mouseMove(container.current!, { clientX: 5, clientY: 40 });
    expect(button(container.current!).style.display).toBe('flex');
    fireEvent.mouseLeave(container.current!);
    expect(button(container.current!).style.display).toBe('none');
    fireEvent.click(button(container.current!));
    expect(screen.queryByText('nothing')).toBeNull();
  });
});
