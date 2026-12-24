import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { ChartHeader } from '../../src/components/ChartHeader';
import { Timeframe, DrawType, GroupColor } from '../../src/types';
import React from 'react';
import { useSettingsStore } from '../../src/store/useSettingsStore';

describe('ChartHeader', () => {
  const defaultProps = {
    ticker: 'AAPL',
    setTicker: vi.fn(),
    timeframe: '5min' as Timeframe,
    setTimeframe: vi.fn(),
    showEth: false,
    setShowEth: vi.fn(),
    showVP: false,
    setShowVP: vi.fn(),
    isDrawingMode: false,
    setIsDrawingMode: vi.fn(),
    drawType: 'ray' as DrawType,
    setDrawType: vi.fn(),
    tickers: ['AAPL', 'MSFT', 'TSLA'],
    groupColor: 'none' as GroupColor,
    onGroupChange: vi.fn(),
    onTickerChange: vi.fn(),
    onUpdateDrawings: vi.fn(),
    isMaximized: false,
    onToggleMaximize: vi.fn(),
  };

  it('renders primary controls in Zone A', () => {
    render(<ChartHeader {...defaultProps} />);
    expect(screen.getByText('AAPL')).toBeInTheDocument();
    expect(screen.getByText('5m')).toBeInTheDocument();
    expect(screen.getByTitle('Group')).toBeInTheDocument();
  });

  it('shows the group as a dot only, with no Group word', () => {
    const { container, rerender } = render(<ChartHeader {...defaultProps} />);
    expect(screen.queryByText('Group')).toBeNull();
    expect(container.querySelector('.group-select .group-dot.is-empty')).not.toBeNull();
    rerender(<ChartHeader {...defaultProps} groupColor={'red' as GroupColor} />);
    const dot = container.querySelector('.group-select .group-dot') as HTMLElement;
    expect(dot.classList.contains('is-empty')).toBe(false);
    expect(dot.style.backgroundColor).not.toBe('');
    expect(screen.getByLabelText('Group: red')).toBeInTheDocument();
  });

  it('shows short TradingView-style timeframe labels', () => {
    const { rerender } = render(<ChartHeader {...defaultProps} timeframe={'1D' as Timeframe} />);
    expect(screen.getByText('D')).toBeInTheDocument();
    rerender(<ChartHeader {...defaultProps} timeframe={'1H' as Timeframe} />);
    expect(screen.getByText('1h')).toBeInTheDocument();
  });

  it('turns the gear orange while a drawing tool is on', () => {
    render(<ChartHeader {...defaultProps} isDrawingMode />);
    expect(screen.getByTitle('Settings & Tools').className).toContain('active-drawing');
  });

  it('steps the group color on each click with no pop-up', () => {
    const onGroupChange = vi.fn();
    const { rerender } = render(<ChartHeader {...defaultProps} onGroupChange={onGroupChange} />);
    const order: GroupColor[] = ['none', 'red', 'blue', 'green', 'yellow', 'none'];
    for (let i = 0; i < order.length - 1; i++) {
      rerender(<ChartHeader {...defaultProps} groupColor={order[i]} onGroupChange={onGroupChange} />);
      fireEvent.click(screen.getByTitle('Group'));
      expect(onGroupChange).toHaveBeenLastCalledWith(order[i + 1]);
      // No color list opens.
      expect(screen.queryByText('Red')).toBeNull();
      expect(screen.queryByText('None')).toBeNull();
      expect(document.querySelector('.dropdown-menu')).toBeNull();
    }
    expect(onGroupChange).toHaveBeenCalledTimes(5);
  });

  it('opens settings dropdown when clicking Settings button', () => {
    render(<ChartHeader {...defaultProps} />);
    const settingsBtn = screen.getByTitle('Settings & Tools');
    fireEvent.click(settingsBtn);

    expect(screen.getByText('Analysis')).toBeInTheDocument();
    expect(screen.getByText('Tools')).toBeInTheDocument();
    expect(screen.getByText('Clear All Drawings')).toBeInTheDocument();
  });

  it('toggles ETH when clicked in dropdown', () => {
    render(<ChartHeader {...defaultProps} />);
    fireEvent.click(screen.getByTitle('Settings & Tools'));

    const ethToggle = screen.getByText('Extended Hours (ETH)');
    fireEvent.click(ethToggle);

    expect(defaultProps.setShowEth).toHaveBeenCalledWith(true);
  });

  it("turns yesterday's high, low and close off and on from the dropdown", () => {
    useSettingsStore.setState({ showPriorDay: true });
    render(<ChartHeader {...defaultProps} />);
    fireEvent.click(screen.getByTitle('Settings & Tools'));
    fireEvent.click(screen.getByText("Yesterday's High/Low/Close"));
    expect(useSettingsStore.getState().showPriorDay).toBe(false);
    fireEvent.click(screen.getByTitle('Settings & Tools'));
    fireEvent.click(screen.getByText("Yesterday's High/Low/Close"));
    expect(useSettingsStore.getState().showPriorDay).toBe(true);
  });

  it('activates Horizontal Ray tool when clicked in dropdown', () => {
    render(<ChartHeader {...defaultProps} />);
    fireEvent.click(screen.getByTitle('Settings & Tools'));

    const rayTool = screen.getByText('Horizontal Ray');
    fireEvent.click(rayTool);

    expect(defaultProps.setIsDrawingMode).toHaveBeenCalledWith(true);
    expect(defaultProps.setDrawType).toHaveBeenCalledWith('ray');
  });

  it('triggers clear drawings confirmation', () => {
    window.confirm = vi.fn().mockReturnValue(true);
    render(<ChartHeader {...defaultProps} />);
    fireEvent.click(screen.getByTitle('Settings & Tools'));

    const clearBtn = screen.getByText('Clear All Drawings');
    fireEvent.click(clearBtn);

    expect(window.confirm).toHaveBeenCalled();
    expect(defaultProps.onUpdateDrawings).toHaveBeenCalled();
  });
});
