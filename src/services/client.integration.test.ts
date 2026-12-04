/**
 * Cross-branch integration (g): session recovery (single re-auth, one retry) together with
 * the 30s order POST timeout.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { http, HttpResponse } from 'msw'
import { server } from '../../tests/setup'
import { api, ORDER_REQUEST_TIMEOUT_MS } from './client'
import { useSessionStore } from '../store/useSessionStore'

const login = () =>
  http.post('*/api/session', () =>
    new HttpResponse('{"currentAccountId":"ACC-1"}', { status: 200, headers: { CST: 'new-cst', 'X-SECURITY-TOKEN': 'new-tok' } }),
  )

const unauthorized = () => new Response(JSON.stringify({ errorCode: 'error.invalid.session.token' }), { status: 401 })

describe('API client: 401 retry of an order POST keeps the order timeout', () => {
  beforeEach(() => {
    // A real session always names its account: an order is only re-sent on a confirmed one.
    useSessionStore.setState({ cst: 'old-cst', securityToken: 'old-tok', isAuthenticated: true, selectedAccountId: 'ACC-1', environment: 'DEMO' })
    server.use(login())
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('re-authenticates, retries the POST once with the new token and its body', async () => {
    const seen: string[] = []
    const fetch = async (input: RequestInfo | URL) => {
      const request = input as Request
      seen.push(`${request.headers.get('CST')} ${await request.clone().text()}`)
      return seen.length === 1 ? unauthorized() : new Response(JSON.stringify({ dealReference: 'o_1' }), { status: 200 })
    }

    const response = await api.post('order/v1/positions', { json: { epic: 'AAPL' }, fetch, throwHttpErrors: false })

    expect(response.status).toBe(200)
    expect(seen).toEqual(['old-cst {"epic":"AAPL"}', 'new-cst {"epic":"AAPL"}'])
  })

  it('never retries a second time', async () => {
    let calls = 0
    const fetch = async () => { calls++; return unauthorized() }

    const response = await api.post('order/v1/positions', { json: {}, fetch, throwHttpErrors: false })

    expect(response.status).toBe(401)
    expect(calls).toBe(2)
  })

  it('gives the retried POST the 30s order timeout, not the 10s default', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let calls = 0
    const fetch = (): Promise<Response> => (++calls === 1 ? Promise.resolve(unauthorized()) : new Promise(() => {}))
    const state = { settled: false, error: undefined as unknown }
    api.post('order/v1/positions', { json: {}, fetch, throwHttpErrors: false }).then(
      () => { state.settled = true },
      (error) => { state.settled = true; state.error = error },
    )
    await vi.waitFor(() => expect(calls).toBe(2))

    await vi.advanceTimersByTimeAsync(10_500)
    expect(state.settled).toBe(false)

    await vi.advanceTimersByTimeAsync(ORDER_REQUEST_TIMEOUT_MS)
    expect(state.settled).toBe(true)
    expect((state.error as Error).name).toBe('TimeoutError')
  })
})
