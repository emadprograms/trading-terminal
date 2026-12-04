/**
 * Debug session order-failure-reporting #2: TradeLog said "... Submitted" whatever happened.
 * Its toast must show what the store actually reports, and only that one toast.
 */
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { toast } from 'sonner';
import { TradeLog } from './TradeLog';
import { useTradeStore } from '../store/useTradeStore';
import { api } from '../services/client';

const shown = vi.hoisted(() => [] as { kind: string; text: string }[]);

vi.mock('sonner', () => {
  const show = (kind: string) => (text: string) => { shown.push({ kind, text }); };
  return {
    toast: {
      success: vi.fn(show('success')),
      error: vi.fn(show('error')),
      warning: vi.fn(show('warning')),
      info: vi.fn(show('info')),
      promise: vi.fn((promise: Promise<unknown>, options: any) => {
        const text = (message: any, value: unknown) => (typeof message === 'function' ? message(value) : message);
        promise.then(
          value => shown.push({ kind: 'success', text: text(options.success, value) }),
          error => shown.push({ kind: 'error', text: text(options.error, error) }),
        );
      }),
    },
  };
});

vi.mock('../services/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/client')>()),
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

const http = api as unknown as Record<'get' | 'post' | 'put' | 'delete', ReturnType<typeof vi.fn>>;

const res = (status: number, body?: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  text: () => Promise.resolve(body === undefined ? '' : JSON.stringify(body)),
});

const position = (dealId: string) => ({ dealId, epic: 'AAPL', size: 1, direction: 'BUY' as const, entryPrice: 100, timestamp: 1 });
const order = (id: string) => ({
  dealReference: `ref-${id}`, dealId: id, workingOrderId: id, epic: 'AAPL', size: 1, level: 95,
  type: 'LIMIT' as const, direction: 'BUY' as const, status: 'WORKING' as const, timestamp: Date.now(),
});

const buttons: [string, RegExp][] = [
  ['close one position', /^FLATTEN$/],
  ['flatten all', /FLATTEN ALL/],
  ['cancel one order', /Cancel Order/],
  ['cancel all orders', /CANCEL ALL/],
];

/** Click, then wait until the action finished and every toast it caused has been shown. */
async function clickAndSettle(button: RegExp) {
  render(<TradeLog />);
  fireEvent.click(screen.getAllByRole('button', { name: button })[0]);
  await waitFor(() => expect(toast.promise).toHaveBeenCalledTimes(1));
  await Promise.resolve(vi.mocked(toast.promise).mock.calls[0][0]).catch(() => undefined);
  await new Promise(resolve => setTimeout(resolve, 0));
}

describe('TradeLog reports what really happened', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    shown.length = 0;
    useTradeStore.getState().resetTradeState();
    useTradeStore.setState({
      positions: [position('D1'), position('D2')],
      pendingOrders: { 'ref-W1': order('W1'), 'ref-W2': order('W2') },
    });
    http.get.mockImplementation(async (path: string) => {
      if (path.startsWith('order/v1/confirms/')) return res(200, { dealStatus: 'ACCEPTED' });
      if (path.startsWith('order/v1/positions')) return res(503, {});
      return res(200, { workingOrders: [], activities: [] });
    });
  });

  afterEach(() => {
    useTradeStore.getState().resetTradeState();
  });

  it.each(buttons)('%s: one failure toast naming the broker reason, never "submitted"', async (_name, button) => {
    http.delete.mockResolvedValue(res(400, { errorCode: 'error.invalid.request' }));

    await clickAndSettle(button);

    expect(shown).toHaveLength(1);
    expect(shown[0].kind).toBe('error');
    expect(shown[0].text).toContain('error.invalid.request');
    expect(shown[0].text).not.toMatch(/submitted/i);
  });

  it.each(buttons)('%s: one success toast saying what was done', async (_name, button) => {
    http.delete.mockResolvedValue(res(200, { dealReference: 'p_1' }));

    await clickAndSettle(button);

    expect(shown).toHaveLength(1);
    expect(shown[0].kind).toBe('success');
    expect(shown[0].text).toMatch(/closed|cancelled/i);
    expect(shown[0].text).not.toMatch(/submitted/i);
  });
});
