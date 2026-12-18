import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, fireEvent } from '@testing-library/react';
import { TradeBadge } from '../../src/components/TradeBadge';
import type { ChartMarker } from '../../src/lib/TradePlugin';

describe('TradeBadge breakeven button', () => {
  const position: ChartMarker = { id: 'P1', epic: 'AAPL', price: 100, direction: 'BUY', size: 3, type: 'POSITION' };
  const sl: ChartMarker = { id: 'P1_SL', epic: 'AAPL', price: 95, direction: 'SELL', size: 3, type: 'ORDER', label: 'SL', isDashed: true, parentPrice: 100 };

  it('shows BE on a position tag and calls it on click', () => {
    const onBreakeven = vi.fn();
    const { getByTestId } = render(<TradeBadge marker={position} badgeRef={{ current: null }} onClose={() => {}} onBreakeven={onBreakeven} />);
    const button = getByTestId('badge-breakeven');
    expect(button.textContent).toBe('BE');
    fireEvent.click(button);
    expect(onBreakeven).toHaveBeenCalledTimes(1);
  });

  it('is not on a stop loss tag', () => {
    const { queryByTestId } = render(<TradeBadge marker={sl} badgeRef={{ current: null }} onClose={() => {}} onBreakeven={() => {}} />);
    expect(queryByTestId('badge-breakeven')).toBeNull();
  });

  it('is not on the small marker of a compact chart', () => {
    const { queryByTestId } = render(<TradeBadge marker={position} badgeRef={{ current: null }} onBreakeven={() => {}} compact />);
    expect(queryByTestId('badge-breakeven')).toBeNull();
  });
});
