import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, fireEvent, cleanup, act } from '@testing-library/react';

vi.mock('../lib/ws-manager', () => ({
  wsManager: { subscribe: vi.fn(), unsubscribe: vi.fn() },
}));

import { ChartAlertCloseButtons } from './ChartAlertCloseButtons';
import { useAlertStore } from '../store/useAlertStore';

const priceToY = (price: number) => 1000 - price * 100;

function renderButtons(
  ticker: string,
  series: any = { priceToCoordinate: vi.fn(priceToY) },
  chart: any = { priceScale: () => ({ width: () => 64 }) },
) {
  const container = document.createElement('div');
  Object.defineProperty(container, 'clientHeight', { value: 600 });
  document.body.appendChild(container);
  const utils = render(
    <ChartAlertCloseButtons
      chartContainerRef={{ current: container }}
      priceSeriesRef={{ current: series }}
      chartRef={{ current: chart }}
      ticker={ticker}
    />,
    { container },
  );
  return { ...utils, root: container, series };
}

const markers = (root: HTMLElement) =>
  Array.from(root.querySelectorAll('[data-testid="alert-line-marker"]')) as HTMLDivElement[];
const closeButtons = (root: HTMLElement) =>
  Array.from(root.querySelectorAll('[data-testid="alert-line-close"]')) as HTMLButtonElement[];

describe('ChartAlertCloseButtons (bell tab on the alert line, X on hover)', () => {
  beforeEach(() => {
    cleanup();
    document.body.innerHTML = '';
    useAlertStore.setState({ alerts: [] });
  });

  it('puts one bell tab on each active alert line of this chart, at the line price', () => {
    act(() => {
      useAlertStore.getState().addAlert('EURUSD', 5, 4);
      useAlertStore.getState().addAlert('EURUSD', 6, 4);
      useAlertStore.getState().addAlert('GBPUSD', 5, 4); // other chart
    });
    const { root } = renderButtons('EURUSD');

    const chips = markers(root);
    expect(chips).toHaveLength(2);
    expect(closeButtons(root)).toHaveLength(2);
    // Same box as each line's price label on the axis (17px tall at 1x, from y-8).
    expect(chips.map((c) => c.style.top)).toEqual(['492px', '392px']);
    expect(chips.map((c) => c.style.height)).toEqual(['17px', '17px']);
    expect(chips.every((c) => c.style.display === 'flex')).toBe(true);
    // One button showing a bell, no text label, flush against the 64px price axis.
    const parts = Array.from(chips[0].children);
    expect(parts.map((el) => el.getAttribute('data-testid'))).toEqual(['alert-line-close']);
    expect(parts[0].querySelector('svg.lucide-bell')).not.toBeNull();
    expect(parts[0].querySelector('svg.lucide-x')).toBeNull();
    expect(chips[0].textContent).toBe('');
    expect(chips.every((c) => c.style.right === '64px')).toBe(true);
  });

  it('clicking the X deletes that alert only', () => {
    let keep: string | undefined;
    act(() => {
      useAlertStore.getState().addAlert('EURUSD', 5, 4);
      keep = useAlertStore.getState().addAlert('EURUSD', 6, 4)?.id;
    });
    const { root } = renderButtons('EURUSD');

    fireEvent.click(closeButtons(root)[0]);

    const left = useAlertStore.getState().alerts;
    expect(left.map((a) => a.id)).toEqual([keep]);
    expect(closeButtons(root)).toHaveLength(1);
  });

  it('shows no X for triggered alerts', () => {
    act(() => {
      useAlertStore.getState().addAlert('EURUSD', 5, 4);
      useAlertStore.getState().evaluatePrice('EURUSD', 5.5); // crosses up -> triggered
    });
    expect(useAlertStore.getState().alerts[0].triggered).toBe(true);
    const { root } = renderButtons('EURUSD');
    expect(closeButtons(root)).toHaveLength(0);
  });

  it('hides the X while its line is off screen or the chart has no series yet', () => {
    act(() => {
      useAlertStore.getState().addAlert('EURUSD', 50, 40); // y = -4000, above the visible area
      useAlertStore.getState().addAlert('EURUSD', 5, 4);
    });
    const { root } = renderButtons('EURUSD');
    expect(markers(root).map((c) => c.style.display)).toEqual(['none', 'flex']);

    cleanup();
    document.body.innerHTML = '';
    const noSeries = renderButtons('EURUSD', null);
    expect(markers(noSeries.root).map((c) => c.style.display)).toEqual(['none', 'none']);
  });

  it('falls back to a 50px axis while the chart has not reported its axis width', () => {
    act(() => {
      useAlertStore.getState().addAlert('EURUSD', 5, 4);
    });
    const { root } = renderButtons('EURUSD', undefined, null);
    expect(markers(root)[0].style.right).toBe('50px');
  });

  it('keeps the same marker element across live ticks (no re-render mid-click)', () => {
    act(() => {
      useAlertStore.getState().addAlert('EURUSD', 5, 4);
    });
    const { root } = renderButtons('EURUSD');
    const before = closeButtons(root)[0];
    act(() => {
      useAlertStore.getState().evaluatePrice('EURUSD', 4.2);
      useAlertStore.getState().evaluatePrice('EURUSD', 4.3);
    });
    expect(closeButtons(root)[0]).toBe(before);
    fireEvent.click(before);
    expect(useAlertStore.getState().alerts).toHaveLength(0);
  });

  it('adds an X when an alert is created while the chart is open', () => {
    const { root } = renderButtons('EURUSD');
    expect(closeButtons(root)).toHaveLength(0);
    act(() => {
      useAlertStore.getState().addAlert('EURUSD', 4.5, 4);
    });
    const chips = markers(root);
    expect(chips).toHaveLength(1);
    expect(chips[0].style.top).toBe('542px');
    expect(chips[0].style.display).toBe('flex');
  });

  it('the bell turns into an X on hover and back to a bell off it', () => {
    act(() => {
      useAlertStore.getState().addAlert('EURUSD', 5, 4);
    });
    const { root } = renderButtons('EURUSD');
    const btn = closeButtons(root)[0];

    fireEvent.mouseEnter(btn);
    expect(btn.querySelector('svg.lucide-x')).not.toBeNull();
    expect(btn.querySelector('svg.lucide-bell')).toBeNull();

    fireEvent.mouseLeave(btn);
    expect(btn.querySelector('svg.lucide-bell')).not.toBeNull();
    expect(useAlertStore.getState().alerts).toHaveLength(1);

    fireEvent.mouseEnter(btn);
    fireEvent.click(btn);
    expect(useAlertStore.getState().alerts).toHaveLength(0);
  });

  it('has the same size and shape as the + tab, in the dull alert orange', () => {
    act(() => {
      useAlertStore.getState().addAlert('EURUSD', 5, 4);
    });
    const { root } = renderButtons('EURUSD');
    const btn = closeButtons(root)[0];
    expect(btn.style.width).toBe('22px');
    expect(btn.style.height).toBe('100%'); // of its marker, sized to the price label
    expect(btn.style.borderRadius).toBe('9999px 0 0 9999px');
    expect(btn.style.borderWidth).toBe('1px 0px 1px 1px');
    expect(btn.style.backgroundColor).toBe('rgb(176, 109, 42)');
  });
});
