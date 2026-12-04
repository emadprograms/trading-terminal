import { useState, useEffect, useCallback } from 'react';
import { useMutation } from '@tanstack/react-query';
import { api, createSession } from '../services/client';
import { useSessionStore } from '../store/useSessionStore';
import { wsManager } from '../lib/ws-manager';
import { useTradeStore } from '../store/useTradeStore';
import { installSessionLifecycle } from '../lib/session-lifecycle';

export function useSession(tickers: string[]) {
  const { cst, securityToken, isAuthenticated, clearTokens, environment } = useSessionStore();

  const [sessionTicker, setSessionTicker] = useState<string>(() => localStorage.getItem('lastUsedTicker') || 'SPY');

  // Scope the trade store to the session's environment + account (reset on
  // env/account change, logout and lost sessions).
  useEffect(() => installSessionLifecycle(), []);

  // The single owner of the stream. A new session (tokens and/or environment,
  // always published together) tears the old socket down and opens one new
  // socket; wsManager.connect() is idempotent per env+token, so there is no
  // separate "sync environment" restart.
  useEffect(() => {
    if (!(isAuthenticated && cst && securityToken)) return;
    console.log('[StabilityTrace] Initializing WebSocket connection and syncing positions...');
    wsManager.connect();
    useTradeStore.getState().syncPositions();
    useTradeStore.getState().syncExecutions(7);
    return () => {
      wsManager.disconnect();
    };
  }, [isAuthenticated, cst, securityToken, environment]);

  // Auth Mutation
  const loginMutation = useMutation({
    mutationFn: async (params?: { credentials?: { identifier: string; password: string }, environment?: 'DEMO' | 'LIVE' }) => {
      const targetEnv = params?.environment || useSessionStore.getState().environment;

      // Log in to the target environment FIRST. The current session is only
      // replaced once the new one exists, so a failed switch leaves it intact.
      // No credentials are sent unless explicitly typed: the local proxy injects
      // CAPITAL_USER / CAPITAL_PASSWORD server-side.
      console.log(`[StabilityTrace] Creating ${targetEnv} session...`);
      const session = await createSession(targetEnv, params?.credentials);

      // One atomic update: tokens + environment + account.
      useSessionStore.getState().setSession({
        cst: session.cst,
        securityToken: session.securityToken,
        environment: targetEnv,
        accountId: session.currentAccountId,
      });
      return session.body;
    },
    onSuccess: () => {
      console.log('[StabilityTrace] Login handshake successful.');
    },
    onError: (error) => {
      console.error('[StabilityTrace] Login handshake failed:', error);
    }
  });

  const login = useCallback(async (params?: { credentials?: { identifier: string; password: string }, environment?: 'DEMO' | 'LIVE' }) => {
    await loginMutation.mutateAsync(params);
  }, [loginMutation]);

  const logout = useCallback(() => {
    console.log('[StabilityTrace] Logging out and clearing session.');
    // The session lifecycle resets the trade state when isAuthenticated drops.
    clearTokens();
  }, [clearTokens]);

  // Keep-alive ping (heartbeat)
  useEffect(() => {
    if (!isAuthenticated) return;

    const interval = setInterval(async () => {
      try {
        await api.get(`ping?_t=${Date.now()}`);
        console.log('[StabilityTrace] Session keep-alive ping successful.');
      } catch (error) {
        console.error('[StabilityTrace] Session keep-alive ping failed:', error);
      }
    }, 5 * 60 * 1000); // 5 minutes

    return () => clearInterval(interval);
  }, [isAuthenticated]);

  // Periodic position sync — catches external changes (Capital.com app, other tabs, etc.)
  useEffect(() => {
    if (!isAuthenticated) return;

    const interval = setInterval(() => {
      useTradeStore.getState().syncPositions();
      useTradeStore.getState().syncExecutions();
    }, 10_000); // every 10 seconds

    return () => clearInterval(interval);
  }, [isAuthenticated]);

  // Sync sessionTicker with available tickers
  useEffect(() => {
    if (tickers.length > 0) {
      setSessionTicker(prev => {
        if (tickers.includes(prev)) return prev;
        return tickers.includes('SPY') ? 'SPY' : tickers[0];
      });
    }
  }, [tickers]);

  useEffect(() => {
    localStorage.setItem('lastUsedTicker', sessionTicker);
  }, [sessionTicker]);

  return {
    sessionTicker,
    setSessionTicker,
    login,
    logout,
    isAuthenticated,
    isLoggingIn: loginMutation.isPending,
    isLoginError: loginMutation.isError,
    loginError: loginMutation.error,
    resetLogin: loginMutation.reset
  };
}
