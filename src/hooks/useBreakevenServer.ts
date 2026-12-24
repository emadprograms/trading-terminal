import { useEffect } from 'react';
import { toast } from 'sonner';
import { create } from 'zustand';
import { breakevenApi } from '../services/breakeven';
import { useSessionStore } from '../store/useSessionStore';
import { useTradeStore } from '../store/useTradeStore';

export const ASK_EVERY_MS = 5_000;

/**
 * For Settings: why automatic breakeven on DEMO is not working now (null when it is, or is off), and
 * whether the server has the option on (null until it was asked). Another window may have changed it.
 */
export const useBreakevenStatus = create<{ problem: string | null; serverOn: boolean | null }>(() => ({ problem: null, serverOn: null }));

/**
 * On DEMO the server on the Mac moves stops to breakeven (scripts/breakeven-watcher.ts). This tells
 * it which DEMO account the terminal is on, and shows here what it did or why it cannot.
 */
export function useBreakevenServer(): void {
  const isAuthenticated = useSessionStore((s) => s.isAuthenticated);
  const account = useSessionStore((s) => (s.isAuthenticated && s.environment === 'DEMO' ? s.selectedAccountId : null));

  useEffect(() => {
    if (!account) return;
    let timer: ReturnType<typeof setTimeout>;
    let done = false;
    const report = () => {
      breakevenApi.account(account).catch(() => { if (!done) timer = setTimeout(report, ASK_EVERY_MS); });
    };
    report();
    return () => { done = true; clearTimeout(timer); };
  }, [account]);

  useEffect(() => {
    if (!isAuthenticated) return;
    /** The last message seen. What happened before this page opened was told by the Mac. */
    let last: number | null = null;
    let asking = false;
    let done = false;
    const ask = async () => {
      if (asking) return;
      asking = true;
      try {
        const state = await breakevenApi.state(last ?? 0);
        if (done) return;
        // About DEMO only: no concern of a page that trades LIVE.
        const problem = state.on && useSessionStore.getState().environment === 'DEMO' ? state.problem : null;
        if (problem && problem !== useBreakevenStatus.getState().problem) {
          toast.error(`Automatic breakeven is not working on DEMO: ${problem}.`, { id: 'breakeven-problem', duration: Infinity, closeButton: true });
        } else if (!problem) toast.dismiss('breakeven-problem');
        useBreakevenStatus.setState({ problem, serverOn: state.on });
        const news = last === null ? [] : state.events;
        last = state.last;
        for (const event of news) {
          if (event.kind === 'moved') toast.success(event.message, { duration: 10_000 });
          else toast.error(event.message, { duration: Infinity, closeButton: true });
        }
        if (news.length) void useTradeStore.getState().syncPositions();
      } catch {
        // The server is away: nothing in the terminal works then, and the page says so already.
      } finally {
        asking = false;
      }
    };
    void ask();
    const timer = setInterval(ask, ASK_EVERY_MS);
    return () => { done = true; clearInterval(timer); };
  }, [isAuthenticated]);
}
