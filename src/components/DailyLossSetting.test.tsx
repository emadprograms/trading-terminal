import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { DailyLossSetting } from './DailyLossSetting';
import { DEFAULT_SIZING_RULES, useSettingsStore } from '../store/useSettingsStore';
import { resetDailyLoss, useDailyLossStore } from '../store/dailyLossGuard';
import { useTradeStore } from '../store/useTradeStore';

const limit = () => useSettingsStore.getState().sizingRules.dailyLossLimit;
const field = () => screen.getByLabelText('Stop new orders after losing ($)');

describe('DailyLossSetting', () => {
  beforeEach(() => {
    resetDailyLoss();
    useSettingsStore.setState({ sizingRules: DEFAULT_SIZING_RULES });
    useTradeStore.setState({ recentHistoryReadAt: 1 });
  });

  it('starts empty and saves only when the amount is finished', () => {
    render(<DailyLossSetting />);
    expect(field()).toHaveValue(null);
    fireEvent.change(field(), { target: { value: '5' } });
    expect(limit()).toBe(0); // half-typed 500
    fireEvent.change(field(), { target: { value: '500' } });
    fireEvent.blur(field());
    expect(limit()).toBe(500);
    fireEvent.change(field(), { target: { value: '' } });
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(limit()).toBe(0);
  });

  it('saves when the menu closes with the field still focused', () => {
    const { unmount } = render(<DailyLossSetting />);
    fireEvent.change(field(), { target: { value: '250' } });
    unmount();
    expect(limit()).toBe(250);
  });

  it("shows the day's figures and what is missing from them", () => {
    useSettingsStore.setState({ sizingRules: { ...DEFAULT_SIZING_RULES, dailyLossLimit: 100 } });
    act(() => useDailyLossStore.setState({ today: { realized: -80, open: -30, total: -110, unknownCloses: 1, unpricedPositions: 0, blocked: true } }));
    render(<DailyLossSetting />);
    const line = screen.getByTestId('daily-loss-today');
    expect(line).toHaveTextContent('Today: -$110.00 (closed -$80.00, open -$30.00). New orders are blocked.');
    expect(line).toHaveTextContent('1 close(s) with an unknown entry are not counted');
  });
});
