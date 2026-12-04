import { toast } from 'sonner';
import { useSessionStore } from '../store/useSessionStore';
import { useTradeStore } from '../store/useTradeStore';
import { AccountSwitchError, fetchSessionAccount, reauthenticate, switchSessionAccount } from '../services/client';
import { wsManager } from './ws-manager';

/**
 * localStorage key recording which environment/account the persisted trade
 * state (pendingOrders, positions in 'trade-storage') belongs to.
 */
export const TRADE_OWNER_STORAGE_KEY = 'trade-storage-owner';

interface TradeOwner {
  env: string;
  accountId: string | null;
}

function readOwner(): TradeOwner | null {
  try {
    const raw = localStorage.getItem(TRADE_OWNER_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed.env === 'string' ? { env: parsed.env, accountId: parsed.accountId ?? null } : null;
  } catch {
    return null;
  }
}

function writeOwner(owner: TradeOwner): void {
  try {
    localStorage.setItem(TRADE_OWNER_STORAGE_KEY, JSON.stringify(owner));
  } catch {
    // storage unavailable: the in-memory owner still scopes this page's lifetime
  }
}

function resetTradeState(reason: string): void {
  console.log(`[SessionLifecycle] Resetting trade state: ${reason}`);
  useTradeStore.getState().resetTradeState();
}

/**
 * Keeps the trade store scoped to ONE environment + account:
 * - resets it when the environment or account changes, when the session ends
 *   (logout / failed re-login), and at login when the persisted state belongs
 *   to a different environment/account;
 * - runs synchronously inside the session store update, i.e. before React
 *   effects start syncs for the new session (those syncs therefore survive the
 *   reset's generation bump).
 *
 * Returns an uninstall function.
 */
export function installSessionLifecycle(): () => void {
  let owner = readOwner();

  const evaluate = (state = useSessionStore.getState(), prev?: ReturnType<typeof useSessionStore.getState>) => {
    if (!state.isAuthenticated) {
      if (prev?.isAuthenticated) resetTradeState('session ended');
      return;
    }

    const env = state.environment;
    const accountId = state.selectedAccountId;
    const changed =
      owner === null ||
      owner.env !== env ||
      // An unknown account (null) on either side is a refinement, not a switch.
      (accountId !== null && owner.accountId !== null && owner.accountId !== accountId);

    if (changed) {
      resetTradeState(`owner ${owner ? `${owner.env}:${owner.accountId}` : 'unknown'} -> ${env}:${accountId}`);
    }

    const next: TradeOwner = { env, accountId: accountId ?? (changed ? null : owner?.accountId ?? null) };
    if (!owner || owner.env !== next.env || owner.accountId !== next.accountId) {
      owner = next;
      writeOwner(next);
    }
  };

  // Already authenticated when installed (e.g. remount): check immediately.
  if (useSessionStore.getState().isAuthenticated) evaluate();

  return useSessionStore.subscribe((state, prev) => evaluate(state, prev));
}

/**
 * Switch the Capital.com session to `accountId` (PUT /session) so orders are
 * routed there. Only after the server confirms is the selection published,
 * which resets the old account's trade state (see installSessionLifecycle);
 * then positions/executions are re-synced and the stream is restarted.
 *
 * A refused switch leaves the selection unchanged. A switch without a definite
 * answer (timeout, lost response) counts only if the broker already reports the
 * requested account. Any other report is not final, because the broker may still
 * apply the switch: the session is then replaced by a new login (see
 * reauthenticate), which shows a confirmed account or disconnects.
 */
export async function switchAccount(accountId: string): Promise<boolean> {
  const before = useSessionStore.getState();
  if (!before.isAuthenticated) return false;
  if (accountId === before.selectedAccountId) return true;

  const sessionUnchanged = () => {
    const now = useSessionStore.getState();
    return now.isAuthenticated && now.environment === before.environment && now.cst === before.cst;
  };

  try {
    await switchSessionAccount(accountId);
  } catch (error) {
    console.error('[SessionLifecycle] Account switch failed:', error);
    const message = error instanceof Error ? error.message : String(error);
    const refused = error instanceof AccountSwitchError && error.definite;
    const active = refused ? before.selectedAccountId : await fetchSessionAccount();
    if (!refused && !sessionUnchanged()) return false;
    if (active !== accountId) {
      toast.error(`Could not switch account: ${message}`);
      // Unsettled or unknown: log in again, which restores (or truthfully replaces) the
      // selected account on a session the unanswered switch was not sent on.
      if (!refused || active === null) await reauthenticate();
      return false;
    }
  }

  // The session changed while the switch was in flight; its result no longer applies.
  if (!sessionUnchanged()) return false;

  publishAccount(accountId);
  return true;
}

function publishAccount(accountId: string): void {
  useSessionStore.getState().setSelectedAccountId(accountId);
  wsManager.restart();
  const trade = useTradeStore.getState();
  void trade.syncPositions();
  void trade.syncExecutions();
}
