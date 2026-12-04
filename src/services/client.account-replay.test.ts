/**
 * SAFETY (debug session: order-failure-reporting, #1): after a 401, a request may only be re-sent
 * on the account it was meant for. A failed account restore must never let an order through on the
 * default account, and the store (what the UI shows) must name the account that is really active.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { http, HttpResponse } from 'msw'
import { toast } from 'sonner'
import { server } from '../../tests/setup'
import { api } from './client'
import { tradeApi } from './trade'
import { useSessionStore } from '../store/useSessionStore'

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))

const sessionOk = (body: Record<string, unknown>) =>
  new HttpResponse(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json', CST: 'new-cst', 'X-SECURITY-TOKEN': 'new-tok' },
  })

const expired = () => HttpResponse.json({ errorCode: 'error.invalid.session.token' }, { status: 401 })

interface Broker {
  /** Every order-endpoint request as `METHOD:cst` */
  sent: string[]
  logins: number
  switches: string[]
}

/** A broker whose old session has expired. `restore` decides what PUT /session does after re-login. */
function brokerWith(options: {
  loginAccount?: string
  restore: () => Response | Promise<Response>
  activeAccount?: () => Response | Promise<Response>
}): Broker {
  const broker: Broker = { sent: [], logins: 0, switches: [] }
  const order = ({ request }: { request: Request }) => {
    const cst = request.headers.get('CST')
    broker.sent.push(`${request.method}:${cst}`)
    return cst === 'new-cst' ? HttpResponse.json({ dealReference: 'o_ref', positions: [] }) : expired()
  }
  server.use(
    http.post('*/api/session', () => {
      broker.logins++
      return sessionOk(options.loginAccount === undefined ? {} : { currentAccountId: options.loginAccount })
    }),
    http.put('*/api/session', async ({ request }) => {
      broker.switches.push(((await request.json()) as any).accountId)
      return options.restore()
    }),
    http.get('*/api/session', () => (options.activeAccount ? options.activeAccount() : HttpResponse.error())),
    http.post('*/api/order/v1/positions', order),
    http.post('*/api/order/v1/workingorders', order),
    http.put('*/api/order/v1/positions/:id', order),
    http.delete('*/api/order/v1/positions/:id', order),
    http.delete('*/api/order/v1/workingorders/:id', order),
    http.get('*/api/order/v1/positions', order),
  )
  return broker
}

const refused = () => HttpResponse.json({ errorCode: 'error.invalid.accountId' }, { status: 400 })
const accepted = () => HttpResponse.json({ dealingEnabled: true })

const session = () => useSessionStore.getState()

const nonGet: [string, () => Promise<unknown>][] = [
  ['POST positions', () => api.post('order/v1/positions', { json: { epic: 'AAPL', size: 1, direction: 'BUY' }, throwHttpErrors: false })],
  ['POST workingorders', () => api.post('order/v1/workingorders', { json: {}, throwHttpErrors: false })],
  ['PUT position', () => api.put('order/v1/positions/D1', { json: { stopLevel: 1 }, throwHttpErrors: false })],
  ['DELETE position', () => api.delete('order/v1/positions/D1', { throwHttpErrors: false })],
  ['DELETE working order', () => api.delete('order/v1/workingorders/W1', { throwHttpErrors: false })],
]

describe('401 recovery never replays an order on an unconfirmed account', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useSessionStore.setState({
      cst: 'old-cst',
      securityToken: 'old-tok',
      isAuthenticated: true,
      selectedAccountId: 'ACC-B',
      environment: 'DEMO',
    })
  })

  it.each(nonGet)('%s is NOT re-sent when the account restore is refused', async (_name, send) => {
    const broker = brokerWith({ loginAccount: 'ACC-DEFAULT', restore: refused })

    await expect(send()).rejects.toThrow(/ACC-B/)

    expect(broker.sent).toHaveLength(1) // the original (rejected) attempt only
    expect(broker.sent[0]).toMatch(/:old-cst$/)
    expect(broker.switches).toEqual(['ACC-B'])
    // The UI reads the store: it must show the account that is really active now.
    expect(session().selectedAccountId).toBe('ACC-DEFAULT')
    expect(session().cst).toBe('new-cst')
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/ACC-B.*ACC-DEFAULT/))
  })

  it('every concurrent order waiting on the same re-login is refused', async () => {
    const broker = brokerWith({ loginAccount: 'ACC-DEFAULT', restore: refused })

    const results = await Promise.allSettled(nonGet.map(([, send]) => send()))

    expect(results.map(r => r.status)).toEqual(nonGet.map(() => 'rejected'))
    expect(broker.logins).toBe(1)
    expect(broker.sent.filter(s => s.endsWith(':new-cst'))).toEqual([])
  })

  it('a GET is not re-sent on a different account either (it would describe the wrong account)', async () => {
    const broker = brokerWith({ loginAccount: 'ACC-DEFAULT', restore: refused })

    const response = await api.get('order/v1/positions', { throwHttpErrors: false })

    expect(response.status).toBe(401)
    expect(broker.sent).toEqual(['GET:old-cst'])
  })

  it('replays once when the restore succeeds (control)', async () => {
    const broker = brokerWith({ loginAccount: 'ACC-DEFAULT', restore: accepted })

    const response = await api.post('order/v1/positions', { json: {} })

    expect(response.status).toBe(200)
    expect(broker.sent).toEqual(['POST:old-cst', 'POST:new-cst'])
    expect(session().selectedAccountId).toBe('ACC-B')
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('replays when the login already lands on the intended account (control)', async () => {
    const broker = brokerWith({ loginAccount: 'ACC-B', restore: refused })

    await api.delete('order/v1/positions/D1')

    expect(broker.switches).toEqual([])
    expect(broker.sent).toEqual(['DELETE:old-cst', 'DELETE:new-cst'])
  })

  it('restore answer lost, broker reports the intended account active: confirmed, so replay', async () => {
    const broker = brokerWith({
      loginAccount: 'ACC-DEFAULT',
      restore: () => HttpResponse.error(),
      activeAccount: () => HttpResponse.json({ accountId: 'ACC-B' }),
    })

    await api.post('order/v1/positions', { json: {} })

    expect(broker.sent).toEqual(['POST:old-cst', 'POST:new-cst'])
    expect(session().selectedAccountId).toBe('ACC-B')
  })

  it('restore refused but the broker reports another account active: that one is shown, nothing is replayed', async () => {
    const broker = brokerWith({
      loginAccount: 'ACC-DEFAULT',
      restore: refused,
      activeAccount: () => HttpResponse.json({ accountId: 'ACC-OTHER' }),
    })

    await expect(api.post('order/v1/positions', { json: {} })).rejects.toThrow(/ACC-OTHER/)

    expect(broker.sent).toEqual(['POST:old-cst'])
    expect(session().selectedAccountId).toBe('ACC-OTHER')
  })

  const lost = () => HttpResponse.error()
  const failed = () => HttpResponse.json({ errorCode: 'error.internal' }, { status: 500 })
  const reports = (accountId: string) => () => HttpResponse.json({ accountId })

  it.each<[string, string | undefined, () => Response, (() => Response)?]>([
    ['the restore answer is lost and the broker cannot be asked', 'ACC-DEFAULT', lost],
    ['the restore is refused and the login named no account', undefined, refused],
    // The broker may still apply a switch it has not answered: such a report is not final.
    ['the restore answer is lost and the broker still reports the login account', 'ACC-DEFAULT', lost, reports('ACC-DEFAULT')],
    ['the restore fails with a 500 and the broker reports a third account', 'ACC-DEFAULT', failed, reports('ACC-OTHER')],
  ])('disconnects when %s (no account may be claimed as active)', async (_name, loginAccount, restore, activeAccount) => {
    const broker = brokerWith({ loginAccount, restore, activeAccount })

    const response = await api.post('order/v1/positions', { json: {}, throwHttpErrors: false })

    expect(response.status).toBe(401)
    expect(broker.sent).toEqual(['POST:old-cst'])
    expect(session().isAuthenticated).toBe(false)
    expect(session().selectedAccountId).toBeNull()
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/account/i))
  })

  it('an order meant for one account is not replayed after the user switched to another mid-flight', async () => {
    let logins = 0
    const sent: string[] = []
    server.use(
      http.post('*/api/session', () => {
        logins++
        return sessionOk({ currentAccountId: 'ACC-DEFAULT' })
      }),
      http.put('*/api/session', () => accepted()),
      http.post('*/api/order/v1/positions', ({ request }) => {
        const cst = request.headers.get('CST')
        sent.push(cst!)
        if (cst === 'new-cst') return HttpResponse.json({ dealReference: 'o_ref' })
        useSessionStore.getState().setSelectedAccountId('ACC-C') // switched while in flight
        return expired()
      }),
    )

    await expect(api.post('order/v1/positions', { json: {} })).rejects.toThrow(/ACC-B/)

    expect(logins).toBe(1)
    expect(sent).toEqual(['old-cst'])
    expect(session().selectedAccountId).toBe('ACC-C')
  })

  it('an order is not replayed when it was never tied to a known account', async () => {
    useSessionStore.setState({ selectedAccountId: null })
    const broker = brokerWith({ loginAccount: 'ACC-DEFAULT', restore: accepted })

    await expect(api.post('order/v1/positions', { json: {} })).rejects.toThrow(/not re-sent/i)

    expect(broker.sent).toEqual(['POST:old-cst'])
  })
})

describe('tradeApi when the replay is refused', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useSessionStore.setState({
      cst: 'old-cst',
      securityToken: 'old-tok',
      isAuthenticated: true,
      selectedAccountId: 'ACC-B',
      environment: 'DEMO',
    })
  })

  it('placeMarketOrder fails definitely (not "unknown") with a message naming the account', async () => {
    const broker = brokerWith({ loginAccount: 'ACC-DEFAULT', restore: refused })

    const error: any = await tradeApi
      .placeMarketOrder({ epic: 'AAPL', size: 1, direction: 'BUY' })
      .then(() => null, e => e)

    expect(error?.message).toMatch(/ACC-B/)
    expect(error?.status).toBe(401)
    expect(broker.sent).toHaveLength(1)
  })

  it('closePosition does not re-verify on the other account, report "closed", or send a counter-order', async () => {
    const broker = brokerWith({ loginAccount: 'ACC-DEFAULT', restore: refused })

    await expect(tradeApi.closePosition('D1')).rejects.toThrow(/ACC-B/)

    // Only the refused DELETE: no positions read against ACC-DEFAULT, no POST.
    expect(broker.sent).toEqual(['DELETE:old-cst'])
  })

  it('closePosition treats any 401 on the DELETE as a plain failure: no re-verification, no counter-order', async () => {
    useSessionStore.setState({ cst: null, securityToken: null }) // request goes out without tokens: never recovered
    const broker = brokerWith({ loginAccount: 'ACC-DEFAULT', restore: refused })

    await expect(tradeApi.closePosition('D2')).rejects.toThrow()

    expect(broker.sent).toEqual(['DELETE:null'])
  })
})
