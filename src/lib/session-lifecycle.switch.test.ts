/**
 * SAFETY (debug session: order-failure-reporting, #1): an account switch whose answer is lost may
 * have happened at the broker. The UI must then show the account orders really go to, not assume
 * the old one.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { http, HttpResponse } from 'msw'
import { toast } from 'sonner'
import { server } from '../../tests/setup'

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() } }))
vi.mock('./ws-manager', () => ({
  wsManager: { connect: vi.fn(), disconnect: vi.fn(), restart: vi.fn(), syncEnvironment: vi.fn() },
}))
vi.mock('../services/trade', () => ({
  tradeApi: {
    fetchPositions: vi.fn().mockResolvedValue([]),
    fetchWorkingOrders: vi.fn().mockResolvedValue([]),
    fetchActivityHistoryRange: vi.fn().mockResolvedValue([]),
    getConfirmation: vi.fn(),
  },
}))

import { switchAccount } from './session-lifecycle'
import { useSessionStore } from '../store/useSessionStore'

const session = () => useSessionStore.getState()
const lost = () => HttpResponse.error()

describe('switchAccount with an unknown outcome', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useSessionStore.setState({ cst: 'c', securityToken: 't', isAuthenticated: true, environment: 'DEMO', selectedAccountId: 'ACC-A' })
  })

  it('shows the new account when the broker says the switch did happen', async () => {
    server.use(
      http.put('*/api/session', lost),
      http.get('*/api/session', () => HttpResponse.json({ accountId: 'ACC-B' })),
    )

    await expect(switchAccount('ACC-B')).resolves.toBe(true)

    expect(session().selectedAccountId).toBe('ACC-B')
  })

  it('keeps the old account (and says so) when the broker says it is still active', async () => {
    server.use(
      http.put('*/api/session', lost),
      http.get('*/api/session', () => HttpResponse.json({ accountId: 'ACC-A' })),
    )

    await expect(switchAccount('ACC-B')).resolves.toBe(false)

    expect(session().selectedAccountId).toBe('ACC-A')
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/could not switch/i))
  })

  it('re-establishes a session on a confirmed account when the broker cannot be asked', async () => {
    const switches: string[] = []
    server.use(
      http.put('*/api/session', async ({ request }) => {
        switches.push(`${request.headers.get('CST')}:${((await request.json()) as any).accountId}`)
        return request.headers.get('CST') === 'c' ? lost() : HttpResponse.json({ dealingEnabled: true })
      }),
      http.get('*/api/session', lost),
      http.post('*/api/session', () =>
        new HttpResponse(JSON.stringify({ currentAccountId: 'ACC-DEFAULT' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json', CST: 'new-cst', 'X-SECURITY-TOKEN': 'new-tok' },
        }),
      ),
    )

    await expect(switchAccount('ACC-B')).resolves.toBe(false)

    expect(switches).toEqual(['c:ACC-B', 'new-cst:ACC-A'])
    expect(session().cst).toBe('new-cst')
    expect(session().selectedAccountId).toBe('ACC-A')
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/could not switch/i))
  })

  it('a refused switch changes nothing and asks nothing further (control)', async () => {
    let asked = 0
    server.use(
      http.put('*/api/session', () => HttpResponse.json({ errorCode: 'error.invalid.accountId' }, { status: 400 })),
      http.get('*/api/session', () => { asked++; return HttpResponse.json({ accountId: 'ACC-B' }) }),
    )

    await expect(switchAccount('ACC-B')).resolves.toBe(false)

    expect(asked).toBe(0)
    expect(session().selectedAccountId).toBe('ACC-A')
  })
})
