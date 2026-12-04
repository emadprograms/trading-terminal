import React from 'react';
import { render, cleanup, act } from '@testing-library/react';
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../src/lib/ws-manager', () => ({
  wsManager: { subscribe: vi.fn(), unsubscribe: vi.fn(), setBuffering: vi.fn(), getAndClearBuffer: vi.fn(() => []), onReconnect: vi.fn(() => () => {}), onConnect: vi.fn(() => () => {}), onDisconnect: vi.fn(() => () => {}) },
}));

vi.mock('../../src/hooks/useChartLifecycle', () => ({
  useChartLifecycle: vi.fn(() => ({
    tradePluginRef: {},
    isHydrated: true,
    isViewModified: false,
    resetView: vi.fn(),
  })),
}));

vi.mock('../../src/hooks/useTradeManager', () => ({
  useTradeManager: vi.fn(() => ({ markers: [], handleRegisterBadge: vi.fn() })),
}));

vi.mock('../../src/hooks/useKeyboardShortcuts', () => ({
  useKeyboardShortcuts: vi.fn(() => ({
    isDrawingMode: false,
    drawType: 'ray',
    rectAnchor: null,
    setRectAnchor: vi.fn(),
    ghostPoint: null,
    setGhostPoint: vi.fn(),
    keyboardAction: { active: false, value: '' },
    updateKeyboardAction: vi.fn(),
    keyboardInputRef: { current: null },
  })),
}));

vi.mock('../../src/lib/db', () => ({
  fetchMarketData: vi.fn().mockResolvedValue([]),
  fetchHistoricalChunk: vi.fn().mockResolvedValue([]),
}));

import ChartUnit from '../../src/components/ChartUnit';
import { useWorkspaceStore } from '../../src/store/useWorkspaceStore';
import { useAlertStore } from '../../src/store/useAlertStore';

const props = {
  initialTicker: 'EURUSD',
  initialTf: '1H' as const,
  initialEth: false,
  onToggleMaximize: vi.fn(),
  isMaximized: false,
  onUpdateDrawings: vi.fn(),
  onTimeframeChange: vi.fn(),
};

describe('ChartUnit alert wiring', () => {
  beforeEach(() => {
    cleanup();
    useWorkspaceStore.setState({ selectedId: null, tickers: {}, groups: {}, groupTickers: {} });
    useAlertStore.setState({ alerts: [], chartEpics: {}, prefilledEpic: null, prefilledPrice: null });
  });

  it('reports the ticker it really shows (initialTicker when the workspace has none) and clears it on unmount', () => {
    const { unmount } = render(<ChartUnit {...(props as any)} id={2} />);
    expect(useAlertStore.getState().chartEpics['2']).toBe('EURUSD');

    act(() => useWorkspaceStore.getState().setTicker('2', 'GBPUSD'));
    expect(useAlertStore.getState().chartEpics['2']).toBe('GBPUSD');

    unmount();
    expect(useAlertStore.getState().chartEpics['2']).toBeUndefined();
  });

  it("binds the crosshair '+' button to this chart's ticker", () => {
    const { container } = render(<ChartUnit {...(props as any)} id={1} />);
    const btn = container.querySelector('[data-testid="crosshair-alert-btn"]') as HTMLButtonElement;
    expect(btn).not.toBeNull();
    expect(btn.title).toContain('EURUSD');
  });
});
