import { render, screen, act } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import { TradeControls } from '../../src/components/TradeControls';
import { usePriceStore } from '../../src/store/usePriceStore';
import React from 'react';

// The live quote moved from the chart header to the sell and buy price buttons at the chart's top right.
describe('TradeControls live price', () => {
  it('should update displayed price when usePriceStore updates', async () => {
    act(() => {
      usePriceStore.getState().updatePrice('AAPL', 150.00, 150.10, 123456789);
    });

    render(<TradeControls ticker="AAPL" />);

    expect(screen.getByText(/150\.00/)).toBeInTheDocument();

    act(() => {
      usePriceStore.getState().updatePrice('AAPL', 150.50, 150.60, 123456790);
    });

    expect(screen.getByText(/150\.50/)).toBeInTheDocument();
  });
});
