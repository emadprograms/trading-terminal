import React from 'react';
import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { getBadgeScale, BADGE_MIN_TEXT_SCALE } from '../../src/lib/badgeScale';
import { TradeBadge } from '../../src/components/TradeBadge';
import type { ChartMarker } from '../../src/lib/TradePlugin';

describe('getBadgeScale', () => {
  it('keeps full size on a large chart', () => {
    expect(getBadgeScale(1400, 800)).toEqual({ scale: 1, compact: false });
  });

  it('keeps full size before the chart is measured', () => {
    expect(getBadgeScale(0, 0)).toEqual({ scale: 1, compact: false });
  });

  it('shrinks with the smaller side of the chart', () => {
    const r = getBadgeScale(1400, 400);
    expect(r.compact).toBe(false);
    expect(r.scale).toBeCloseTo(0.8, 2);
    expect(getBadgeScale(560, 900).scale).toBeCloseTo(0.8, 2);
  });

  it('drops to a marker when the text would no longer fit', () => {
    const r = getBadgeScale(400, 200);
    expect(r.compact).toBe(true);
    expect(r.scale).toBe(BADGE_MIN_TEXT_SCALE);
  });
});

describe('TradeBadge sizing', () => {
  const position: ChartMarker = { id: 'P1', epic: 'AAPL', price: 100, direction: 'BUY', size: 3, type: 'POSITION' };
  const sl: ChartMarker = { id: 'P1_SL', epic: 'AAPL', price: 95, direction: 'SELL', size: 3, type: 'ORDER', label: 'SL', isDashed: true, parentPrice: 100 };

  it('draws the full-size badge by default', () => {
    const { container } = render(<TradeBadge marker={position} badgeRef={{ current: null }} onClose={() => {}} />);
    const badge = container.querySelector<HTMLElement>('.trade-badge-tv')!;
    expect(badge.style.height).toBe('18px');
    expect(badge.textContent).toContain('3');
    expect(container.querySelector('button')).not.toBeNull();
  });

  it('draws a smaller badge on a smaller chart', () => {
    const { container } = render(<TradeBadge marker={position} badgeRef={{ current: null }} scale={0.8} />);
    const badge = container.querySelector<HTMLElement>('.trade-badge-tv')!;
    expect(badge.style.height).toBe('14.4px');
  });

  it('shows only small markers, no text, when compact', () => {
    const { container, getByTestId } = render(<TradeBadge marker={position} badgeRef={{ current: null }} onClose={() => {}} compact />);
    expect(container.textContent).toBe('');
    expect(container.querySelector('button')).toBeNull();
    expect(container.querySelector('.trade-badge-tv')).not.toBeNull();
    // Dragging a new SL/TP out of the position still has a handle
    expect(getByTestId('badge-add-tp')).toBeTruthy();
    expect(getByTestId('badge-add-sl')).toBeTruthy();
  });

  it('keeps the SL marker draggable when compact', () => {
    let down = 0;
    const { container } = render(
      <TradeBadge marker={sl} badgeRef={{ current: null }} compact cursor="ns-resize" onPointerDown={() => { down++; }} />
    );
    const marker = container.querySelector<HTMLElement>('.trade-badge-tv')!;
    expect(marker.style.cursor).toBe('ns-resize');
    marker.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    expect(down).toBe(1);
  });
});

describe('Charts other than the selected one', () => {
  it('draws compact, faint markers', () => {
    const position: ChartMarker = { id: 'P2', epic: 'AAPL', price: 100, direction: 'BUY', size: 3, type: 'POSITION', hasSL: true, hasTP: true };
    const { container } = render(<TradeBadge marker={position} badgeRef={{ current: null }} compact dimmed />);
    const root = container.firstElementChild as HTMLElement;
    expect(root.dataset.dimmed).toBe('true');
    expect(root.style.opacity).toBe('0.45');
    expect(container.textContent).toBe('');
  });
});

describe('Markers on unselected charts with room', () => {
  const order: ChartMarker = { id: 'O9', epic: 'AAPL', price: 100, direction: 'BUY', size: 1, type: 'ORDER' };
  it('are larger than the small markers and scale with the chart', () => {
    const small = render(<TradeBadge marker={order} badgeRef={{ current: null }} compact dimmed />);
    const smallEl = small.container.querySelector<HTMLElement>('.trade-badge-tv')!;
    expect(smallEl.style.width).toBe('12px');
    const big = render(<TradeBadge marker={order} badgeRef={{ current: null }} compact dimmed largeMarker scale={1} />);
    const bigEl = big.container.querySelector<HTMLElement>('.trade-badge-tv')!;
    expect(bigEl.style.width).toBe('30px');
    expect(bigEl.style.height).toBe('14px');
    expect(big.container.textContent).toBe('');
    const mid = render(<TradeBadge marker={order} badgeRef={{ current: null }} compact dimmed largeMarker scale={0.8} />);
    expect(mid.container.querySelector<HTMLElement>('.trade-badge-tv')!.style.width).toBe('24px');
  });
});
