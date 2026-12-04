import { afterEach, describe, expect, it, vi } from 'vitest';
import { REDACTED, redact } from '../helpers/redact';
import { RunDeals, creationKind, type BrokerAnswer, type CleanupBroker } from '../helpers/run-deals';

const TIMING = { inFlightMs: 5, confirmAttempts: 3, retryDelayMs: 0 };

const accepted = (dealReference: string, affectedDeals: Array<{ dealId: string; status: string }>) => ({
  status: 200,
  body: { dealStatus: 'ACCEPTED', dealReference, dealId: 'confirm-level-id', affectedDeals },
});

function fakeBroker(confirms: Record<string, BrokerAnswer>, removeStatus = 200) {
  const broker = {
    confirm: vi.fn(async (ref: string) => confirms[ref] ?? { status: 404, body: null }),
    remove: vi.fn(async (..._args: Parameters<CleanupBroker['remove']>) => ({ status: removeStatus, body: {} })),
  };
  return broker;
}

/** A run whose single order request was answered with `answer`. */
function runWith(answer: BrokerAnswer, kind: 'position' | 'workingorder' = 'position') {
  const run = new RunDeals();
  run.begin(kind).answered(answer.status, answer.body);
  return run;
}

const created = (ref: string) => ({ status: 200, body: { dealReference: ref } });

describe('creationKind', () => {
  it('records only requests that create a deal', () => {
    expect(creationKind('POST', '/api/order/v1/positions')).toBe('position');
    expect(creationKind('POST', '/api/order/v1/workingorders')).toBe('workingorder');
    expect(creationKind('GET', '/api/order/v1/positions')).toBeNull();
    expect(creationKind('PUT', '/api/order/v1/positions/abc')).toBeNull();
    expect(creationKind('POST', '/api/session')).toBeNull();
  });
});

describe('RunDeals.cleanUp', () => {
  it('touches nothing when the run sent no order request', async () => {
    const broker = fakeBroker({});
    const say = vi.fn();
    const report = await new RunDeals().cleanUp(broker, say, TIMING);
    expect(report).toEqual({ removed: [], unresolved: [] });
    expect(broker.confirm).not.toHaveBeenCalled();
    expect(broker.remove).not.toHaveBeenCalled();
    expect(say).toHaveBeenCalledWith(expect.stringContaining('nothing to close'));
  });

  it.each(['position', 'workingorder'] as const)('removes exactly the %s the run opened', async (kind) => {
    const broker = fakeBroker({ ref1: accepted('ref1', [{ dealId: 'mine', status: 'OPENED' }]) });
    const report = await runWith(created('ref1'), kind).cleanUp(broker, vi.fn(), TIMING);
    expect(broker.remove.mock.calls).toEqual([[kind, 'mine']]);
    expect(report).toEqual({ removed: ['mine'], unresolved: [] });
  });

  it('never removes a deal the order only reduced or closed', async () => {
    const broker = fakeBroker({
      ref1: accepted('ref1', [
        { dealId: 'theirs', status: 'PARTIALLY_CLOSED' },
        { dealId: 'also-theirs', status: 'FULLY_CLOSED' },
        { dealId: 'mine', status: 'OPENED' },
      ]),
    });
    const report = await runWith(created('ref1')).cleanUp(broker, vi.fn(), TIMING);
    expect(broker.remove.mock.calls).toEqual([['position', 'mine']]);
    expect(report.unresolved).toHaveLength(1);
    expect(report.unresolved[0]).toContain('theirs (PARTIALLY_CLOSED)');
  });

  it.each([
    ['no deal listed', accepted('ref1', [])],
    ['no affectedDeals', { status: 200, body: { dealStatus: 'ACCEPTED', dealReference: 'ref1', dealId: 'x' } }],
    ['only an amended deal', accepted('ref1', [{ dealId: 'theirs', status: 'AMENDED' }])],
    ['another reference', accepted('other', [{ dealId: 'theirs', status: 'OPENED' }])],
    ['no dealStatus', { status: 200, body: { dealReference: 'ref1' } }],
    ['no confirmation', { status: 404, body: null }],
    ['an unusable deal id', accepted('ref1', [{ dealId: '..', status: 'OPENED' }])],
  ])('leaves everything alone and says so: %s', async (_label, confirm) => {
    const broker = fakeBroker({ ref1: confirm });
    const say = vi.fn();
    const report = await runWith(created('ref1')).cleanUp(broker, say, TIMING);
    expect(broker.remove).not.toHaveBeenCalled();
    expect(report.unresolved.length).toBeGreaterThan(0);
    expect(say).toHaveBeenCalledWith(expect.stringContaining('Leaving positions and orders alone'));
  });

  it('retries a confirmation that is not there yet', async () => {
    const broker = fakeBroker({});
    broker.confirm
      .mockRejectedValueOnce(new Error('socket hang up'))
      .mockResolvedValueOnce({ status: 404, body: null })
      .mockResolvedValueOnce(accepted('ref1', [{ dealId: 'mine', status: 'OPENED' }]));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const report = await runWith(created('ref1')).cleanUp(broker, vi.fn(), TIMING);
    expect(report.removed).toEqual(['mine']);
  });

  it.each([
    ['a refused request (400)', { status: 400, body: { errorCode: 'error.invalid' } }],
    ['a rejected order', created('ref1')],
  ])('has nothing to do after %s', async (_label, answer) => {
    const broker = fakeBroker({ ref1: { status: 200, body: { dealStatus: 'REJECTED', dealReference: 'ref1' } } });
    const report = await runWith(answer).cleanUp(broker, vi.fn(), TIMING);
    expect(broker.remove).not.toHaveBeenCalled();
    expect(report.unresolved).toEqual([]);
  });

  it.each([
    ['a server error', { status: 502, body: {} }],
    ['a broker timeout', { status: 408, body: {} }],
    ['a success without a deal reference', { status: 200, body: {} }],
  ])('cannot tell after %s', async (_label, answer) => {
    const broker = fakeBroker({});
    const report = await runWith(answer).cleanUp(broker, vi.fn(), TIMING);
    expect(broker.remove).not.toHaveBeenCalled();
    expect(report.unresolved).toHaveLength(1);
  });

  it.each(['failed', 'still in flight'])('cannot tell when a request %s', async (state) => {
    const run = new RunDeals();
    const pending = run.begin('position');
    if (state === 'failed') pending.failed();
    const broker = fakeBroker({});
    const report = await run.cleanUp(broker, vi.fn(), TIMING);
    expect(broker.confirm).not.toHaveBeenCalled();
    expect(broker.remove).not.toHaveBeenCalled();
    expect(report.unresolved).toHaveLength(1);
  });

  it('reports an own deal it could not remove', async () => {
    const broker = fakeBroker({ ref1: accepted('ref1', [{ dealId: 'mine', status: 'OPENED' }]) }, 500);
    const report = await runWith(created('ref1')).cleanUp(broker, vi.fn(), TIMING);
    expect(report.removed).toEqual([]);
    expect(report.unresolved[0]).toContain('mine');
  });
});

describe('redact', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const clean = (input: unknown, ...secrets: string[]) => {
    const out = redact(input, secrets);
    expect(out).toContain(REDACTED);
    expect(out).not.toMatch(/SECRET/);
    return out;
  };

  it('cleans the headers in a Playwright call log', () => {
    const error = new Error(
      'apiRequestContext.fetch: connect ECONNREFUSED\nCall log:\n  - → GET https://demo.example/api\n' +
        '    - x-cap-api-key: SECRETkey\n    - CST: SECRETcst\n    - x-security-token: SECRETtoken\n    - accept: */*',
    );
    expect(clean(error)).toContain('accept: */*');
  });

  it('cleans a header object', () => {
    clean({ 'x-cap-api-key': 'SECRETkey', cst: 'SECRETcst', 'x-security-token': 'SECRETtoken' });
  });

  it('cleans a WebSocket frame, plain or re-serialised', () => {
    const frame = JSON.stringify({ destination: 'ping', cst: 'SECRETcst', securityToken: 'SECRETtoken' });
    expect(clean(frame)).toContain('"destination":"ping"');
    clean(JSON.stringify([frame]));
    clean([frame]);
  });

  it('cleans a login body', () => {
    clean('{"identifier":"SECRET@example.com","password":"SECRET pass, with spaces"}');
  });

  it('removes known secret values wherever they appear', () => {
    vi.stubEnv('CAPITAL_API_KEY', 'SECRETfromEnv');
    clean('GET /x?k=SECRETfromEnv failed for SECRETpassedIn', 'SECRETpassedIn');
  });

  it('leaves ordinary text alone', () => {
    const text = '[Proxy] POST /api/order/v1/positions -> 200 {"epic":"SPY","size":1}';
    expect(redact(text, [undefined, ''])).toBe(text);
  });
});
