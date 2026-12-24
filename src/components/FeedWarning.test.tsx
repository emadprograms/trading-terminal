import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FeedWarning } from './FeedWarning';
import { useSessionStore } from '../store/useSessionStore';

const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const setWs = (up: boolean) => act(() => useSessionStore.getState().setIsWsConnected(up));
const strip = () => screen.queryByTestId('feed-warning');

describe('FeedWarning', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useSessionStore.setState({ isAuthenticated: true, isWsConnected: true });
  });
  afterEach(() => vi.useRealTimers());

  it('stays hidden while the feed is up, however long prices are quiet', () => {
    render(<FeedWarning />);
    advance(10 * 60_000);
    expect(strip()).toBeNull();
  });

  it('shows after 3 s down, counts, and goes when the feed is back', () => {
    render(<FeedWarning />);
    setWs(false);
    advance(2_000);
    expect(strip()).toBeNull();
    advance(1_000);
    expect(strip()).toHaveTextContent('Prices stopped 3s ago. The prices on screen are frozen. Reconnecting');
    advance(62_000);
    expect(strip()).toHaveTextContent('1m 5s ago');
    setWs(true);
    expect(strip()).toBeNull();
    // A second drop starts its own count.
    setWs(false);
    advance(4_000);
    expect(strip()).toHaveTextContent('4s ago');
  });

  it('says so when the session is lost, but not during login', () => {
    useSessionStore.setState({ isAuthenticated: false, isWsConnected: false });
    const { rerender } = render(<FeedWarning isLoggingIn />);
    advance(10_000);
    expect(strip()).toBeNull();
    rerender(<FeedWarning />);
    advance(3_000);
    expect(strip()).toHaveTextContent('not logged in');
  });
});
