import { create } from 'zustand'

// Legacy cleanup: remove old proxyUrl from localStorage to prevent interference with new /api gateway
if (typeof window !== 'undefined') {
  localStorage.removeItem('proxyUrl');
}

export type Environment = 'DEMO' | 'LIVE'

export interface SessionPayload {
  cst: string
  securityToken: string
  environment: Environment
  /** Capital.com account the session is currently on (login `currentAccountId`). */
  accountId?: string | null
}

interface SessionState {
  cst: string | null
  securityToken: string | null
  environment: Environment
  /** The account orders are routed to (the session's active Capital.com account). */
  selectedAccountId: string | null
  isAuthenticated: boolean
  isWsConnected: boolean
  setTokens: (cst: string, securityToken: string) => void
  /**
   * Publish a new session in ONE update (tokens + environment + account), so no
   * subscriber or request can observe new tokens paired with the old environment.
   */
  setSession: (session: SessionPayload) => void
  clearTokens: () => void
  setEnvironment: (env: Environment) => void
  setSelectedAccountId: (id: string | null) => void
  setIsWsConnected: (status: boolean) => void
}

export const useSessionStore = create<SessionState>((set) => ({
  cst: null,
  securityToken: null,
  environment: 'DEMO',
  selectedAccountId: null,
  isAuthenticated: false,
  isWsConnected: false,

  setTokens: (cst, securityToken) => {
    set({
      cst,
      securityToken,
      isAuthenticated: true
    });
  },

  setSession: ({ cst, securityToken, environment, accountId }) => {
    set((state) => ({
      cst,
      securityToken,
      environment,
      isAuthenticated: true,
      selectedAccountId:
        accountId !== undefined && accountId !== null
          ? accountId
          : environment === state.environment
            ? state.selectedAccountId
            : null,
    }));
  },

  clearTokens: () => {
    set({ 
      cst: null, 
      securityToken: null, 
      isAuthenticated: false,
      selectedAccountId: null
    });
  },

  setEnvironment: (environment) => set({ environment, selectedAccountId: null }),

  setSelectedAccountId: (selectedAccountId) => set({ selectedAccountId }),
  
  setIsWsConnected: (status) => set({ isWsConnected: status }),
}))

// Expose store to window for E2E tests to extract tokens for cleanup utilities
if (typeof window !== 'undefined') {
  (window as any).__sessionStore = useSessionStore;
}
