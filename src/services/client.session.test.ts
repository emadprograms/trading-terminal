/**
 * Session recovery tests for the API client (debug session: session-websocket-lifecycle, defect 15).
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { http, HttpResponse } from 'msw'
import { server } from '../../tests/setup'
import { api } from './client'
import * as client from './client'
import { useSessionStore } from '../store/useSessionStore'

const sessionOk = (cst: string, token: string, body: Record<string, unknown> = {}) =>
  new HttpResponse(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json', CST: cst, 'X-SECURITY-TOKEN': token },
  })

describe('API client session recovery', () => {
  beforeEach(() => {
    useSessionStore.setState({
      cst: null,
      securityToken: null,
      isAuthenticated: false,
      selectedAccountId: null,
      environment: 'DEMO',
    })
  })

  it('re-authenticates once (single-flight) on concurrent 401s and retries each original request once', async () => {
    useSessionStore.getState().setTokens('old-cst', 'old-tok')
    let logins = 0
    const loginBodies: string[] = []
    server.use(
      http.post('*/api/session', async ({ request }) => {
        logins++
        loginBodies.push(await request.text())
        return sessionOk('new-cst', 'new-tok', { currentAccountId: 'ACC-A' })
      }),
      http.get('*/api/positions', ({ request }) => {
        if (request.headers.get('CST') !== 'new-cst') {
          return HttpResponse.json({ errorCode: 'error.invalid.session.token' }, { status: 401 })
        }
        return HttpResponse.json({ positions: [] })
      }),
    )

    const results = await Promise.all([
      api.get('positions').json(),
      api.get('positions').json(),
      api.get('positions').json(),
    ])

    expect(results).toEqual([{ positions: [] }, { positions: [] }, { positions: [] }])
    expect(logins).toBe(1)
    expect(loginBodies[0]).toBe('{}') // credentials are injected server-side
    const s = useSessionStore.getState()
    expect(s.cst).toBe('new-cst')
    expect(s.securityToken).toBe('new-tok')
    expect(s.isAuthenticated).toBe(true)
  })

  it('re-selects the previously switched account before retrying', async () => {
    useSessionStore.getState().setTokens('old-cst', 'old-tok')
    useSessionStore.getState().setSelectedAccountId('ACC-B')
    const calls: string[] = []
    server.use(
      http.post('*/api/session', () => {
        calls.push('login')
        return sessionOk('new-cst', 'new-tok', { currentAccountId: 'ACC-A' })
      }),
      http.put('*/api/session', async ({ request }) => {
        calls.push(`switch:${(await request.json() as any).accountId}:${request.headers.get('CST')}`)
        return HttpResponse.json({ dealingEnabled: true })
      }),
      http.get('*/api/positions', ({ request }) => {
        calls.push(`positions:${request.headers.get('CST')}`)
        if (request.headers.get('CST') !== 'new-cst') {
          return HttpResponse.json({ errorCode: 'error.invalid.session.token' }, { status: 401 })
        }
        return HttpResponse.json({ positions: [] })
      }),
    )

    await api.get('positions').json()

    expect(calls).toEqual(['positions:old-cst', 'login', 'switch:ACC-B:new-cst', 'positions:new-cst'])
    expect(useSessionStore.getState().selectedAccountId).toBe('ACC-B')
  })

  it('does not clear a session established while an unauthenticated request was in flight', async () => {
    let logins = 0
    server.use(
      http.post('*/api/session', () => {
        logins++
        return sessionOk('x', 'y')
      }),
      http.get('*/api/watchlists', () => {
        // Auto-login completes while this pre-login request is in flight.
        useSessionStore.getState().setTokens('fresh-cst', 'fresh-tok')
        return HttpResponse.json({ errorCode: 'error.null.client.token' }, { status: 401 })
      }),
    )

    const res = await api.get('watchlists', { throwHttpErrors: false })

    expect(res.status).toBe(401)
    expect(logins).toBe(0)
    expect(useSessionStore.getState().cst).toBe('fresh-cst')
    expect(useSessionStore.getState().isAuthenticated).toBe(true)
  })

  it('retries with the current tokens (no re-login) when the session rotated mid-flight', async () => {
    useSessionStore.getState().setTokens('old-cst', 'old-tok')
    let logins = 0
    server.use(
      http.post('*/api/session', () => {
        logins++
        return sessionOk('z', 'z')
      }),
      http.get('*/api/positions', ({ request }) => {
        if (request.headers.get('CST') === 'old-cst') {
          useSessionStore.getState().setTokens('rotated-cst', 'rotated-tok')
          return HttpResponse.json({}, { status: 401 })
        }
        return HttpResponse.json({ cst: request.headers.get('CST') })
      }),
    )

    const body = await api.get('positions').json()
    expect(body).toEqual({ cst: 'rotated-cst' })
    expect(logins).toBe(0)
  })

  it('clears the session when re-authentication fails and surfaces the 401', async () => {
    useSessionStore.getState().setTokens('old-cst', 'old-tok')
    let logins = 0
    server.use(
      http.post('*/api/session', () => {
        logins++
        return HttpResponse.json({ errorCode: 'error.invalid.details' }, { status: 401 })
      }),
      http.get('*/api/positions', () => HttpResponse.json({}, { status: 401 })),
    )

    const res = await api.get('positions', { throwHttpErrors: false })

    expect(res.status).toBe(401)
    expect(logins).toBe(1)
    expect(useSessionStore.getState().isAuthenticated).toBe(false)
    expect(useSessionStore.getState().cst).toBeNull()
  })

  it('never re-authenticates on a 401 from the /session endpoint itself', async () => {
    useSessionStore.getState().setTokens('old-cst', 'old-tok')
    let logins = 0
    server.use(
      http.post('*/api/session', () => {
        logins++
        return HttpResponse.json({}, { status: 401 })
      }),
      http.put('*/api/session', () => HttpResponse.json({}, { status: 401 })),
    )

    const res = await api.put('session', { json: { accountId: 'X' }, throwHttpErrors: false })
    expect(res.status).toBe(401)
    expect(logins).toBe(0)
  })

  describe('session primitives', () => {
    it('createSession sends an empty body for the requested environment without leaking stored tokens or mutating the store', async () => {
      useSessionStore.getState().setTokens('demo-cst', 'demo-tok')
      let seen: { body: string; env: string | null; cst: string | null } | null = null
      server.use(
        http.post('*/api/session', async ({ request }) => {
          seen = { body: await request.text(), env: request.headers.get('X-Environment'), cst: request.headers.get('CST') }
          return sessionOk('live-cst', 'live-tok', { currentAccountId: 'LIVE-1' })
        }),
      )

      const session = await (client as any).createSession('LIVE')

      expect(seen).toEqual({ body: '{}', env: 'LIVE', cst: null })
      expect(session).toMatchObject({ cst: 'live-cst', securityToken: 'live-tok', currentAccountId: 'LIVE-1' })
      // Publishing the session is the caller's job (atomic env + tokens + account).
      expect(useSessionStore.getState().cst).toBe('demo-cst')
      expect(useSessionStore.getState().environment).toBe('DEMO')
    })

    it('switchSessionAccount sends PUT /session {accountId}', async () => {
      useSessionStore.getState().setTokens('c', 't')
      let body: any = null
      server.use(
        http.put('*/api/session', async ({ request }) => {
          body = await request.json()
          return HttpResponse.json({ dealingEnabled: true })
        }),
      )
      await (client as any).switchSessionAccount('ACC-9')
      expect(body).toEqual({ accountId: 'ACC-9' })
    })

    it('switchSessionAccount treats "already the active account" as success', async () => {
      useSessionStore.getState().setTokens('c', 't')
      server.use(
        http.put('*/api/session', () => HttpResponse.json({ errorCode: 'error.not-different.accountId' }, { status: 400 })),
      )
      await expect((client as any).switchSessionAccount('ACC-9')).resolves.toBeUndefined()
    })

    it('switchSessionAccount rejects on other failures', async () => {
      useSessionStore.getState().setTokens('c', 't')
      server.use(
        http.put('*/api/session', () => HttpResponse.json({ errorCode: 'error.invalid.accountId' }, { status: 400 })),
      )
      await expect((client as any).switchSessionAccount('NOPE')).rejects.toThrow(/invalid\.accountId|400/)
    })
  })
})
