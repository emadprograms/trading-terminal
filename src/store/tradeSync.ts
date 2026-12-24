/**
 * Pure reconciliation helpers for useTradeStore.syncPositions / syncExecutions.
 *
 * Invariants:
 *  - A broker snapshot only replaces local state when the read succeeded.
 *  - Fills (executions) are never inferred from "missing in a snapshot"; they come
 *    from activity history or from locally confirmed closes.
 *  - A response may not undo local mutations made after its request started, and a
 *    response older than one already applied is dropped.
 */
import type { Execution, Order, OrderDirection, OrderType, Position } from '../types/trade';
import { isWorkingOrderType, reconcileWorkingOrders } from './orderConfirmation';

/** How long a locally closed/cancelled dealId is shielded from stale broker snapshots. */
export const RECENTLY_CLOSED_TTL_MS = 30_000;
/** Terminal (non-live) pendingOrders kept for the TradeLog "Recent History". */
export const MAX_TERMINAL_ORDERS = 20;
/** Terminal pendingOrders older than this are dropped regardless of count. */
export const TERMINAL_ORDER_TTL_MS = 24 * 60 * 60 * 1000;
/** A PENDING order absent from a successful working-orders snapshot is treated as gone after this age. */
export const STALE_PENDING_ORDER_MS = 5000;
/** Max time distance for replacing a locally recorded execution with its history record. */
export const LOCAL_EXECUTION_MATCH_WINDOW_MS = 5 * 60 * 1000;

// ---------------------------------------------------------------------------
// Recently closed deals
// ---------------------------------------------------------------------------

const recentlyClosed = new Map<string, number>();

/**
 * Record that `dealId` (a position or working order) was closed/cancelled locally, so a
 * broker snapshot requested before the close cannot resurrect it for RECENTLY_CLOSED_TTL_MS.
 * Intended to be called by the flatten/close/cancel paths once the broker accepted the close.
 */
export function markRecentlyClosed(dealId: string): void {
  if (dealId) recentlyClosed.set(dealId, Date.now());
}

export function isRecentlyClosed(dealId: string | undefined): boolean {
  if (!dealId) return false;
  const closedAt = recentlyClosed.get(dealId);
  if (closedAt === undefined) return false;
  if (Date.now() - closedAt > RECENTLY_CLOSED_TTL_MS) {
    recentlyClosed.delete(dealId);
    return false;
  }
  return true;
}

/** The broker turned out not to have closed `dealId`: its snapshots may bring it back. */
export function unmarkRecentlyClosed(dealId: string): void {
  recentlyClosed.delete(dealId);
}

export function clearRecentlyClosed(): void {
  recentlyClosed.clear();
}

// ---------------------------------------------------------------------------
// Request ordering for syncPositions
// ---------------------------------------------------------------------------

let lastIssuedSyncSeq = 0;
let lastAppliedSyncSeq = 0;

export function nextSyncSeq(): number {
  return ++lastIssuedSyncSeq;
}

/** True when a newer snapshot than `seq` has already been applied. */
export function isStaleSync(seq: number): boolean {
  return seq < lastAppliedSyncSeq;
}

export function markSyncApplied(seq: number): void {
  if (seq > lastAppliedSyncSeq) lastAppliedSyncSeq = seq;
}

/**
 * Forget everything remembered about the previous account (environment/account change).
 * Sequence numbers keep increasing so an old request can never share one with a new one;
 * results of old requests are dropped by the store's generation guard.
 */
export function resetTradeSyncState(): void {
  recentlyClosed.clear();
  lastAppliedSyncSeq = 0;
  historyCoverage = null;
}

// ---------------------------------------------------------------------------
// Activity history coverage (syncExecutions)
// ---------------------------------------------------------------------------

/** Every day of the look-back range is one request, so the whole range is re-read only this often. */
export const FULL_HISTORY_REFRESH_MS = 5 * 60 * 1000;
/** After a full read with failed days (typically HTTP 429), wait this long before the next one. */
export const FULL_HISTORY_RETRY_MS = 60_000;

/** The last full read: how many days it covered and when the next one is due. */
let historyCoverage: { days: number; dueAt: number } | null = null;

/** How many days (newest first) to read now: all of `requested` when due, otherwise the latest only. */
export function planHistoryRead(requested: number, now: number): number {
  if (requested <= 1) return requested;
  const due = !historyCoverage || requested > historyCoverage.days || now >= historyCoverage.dueAt;
  return due ? requested : 1;
}

export function recordFullHistoryRead(days: number, complete: boolean, now: number): void {
  historyCoverage = { days, dueAt: now + (complete ? FULL_HISTORY_REFRESH_MS : FULL_HISTORY_RETRY_MS) };
}

// ---------------------------------------------------------------------------
// Mapping broker payloads
// ---------------------------------------------------------------------------

/**
 * Parse a Capital.com timestamp. `*UTC` fields come without a zone suffix and are UTC.
 * (`createdDate`/`date` are account-local; they are only used as a legacy fallback.)
 */
export function parseCapitalUtc(raw: unknown): number | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : undefined;
  const s = String(raw);
  const hasZone = /(Z|[+-]\d\d:?\d\d)$/.test(s);
  const ms = new Date(s.includes('T') && !hasZone ? `${s}Z` : s).getTime();
  return Number.isFinite(ms) ? ms : undefined;
}

export function mapRawPosition(raw: any): Position | null {
  const p = raw?.position || raw;
  const m = raw?.market || raw;
  if (!p?.dealId) return null;
  return {
    dealId: p.dealId,
    epic: m?.epic || p.epic,
    size: p.size,
    direction: p.direction,
    entryPrice: p.level || p.entryPrice || 0,
    stopLevel: p.stopLevel,
    profitLevel: p.profitLevel,
    timestamp: parseCapitalUtc(p.createdDateUTC ?? p.createdDate ?? p.timestamp) ?? Date.now(),
  };
}

interface SnapshotOrder {
  key: string;
  order: Order;
  /** Order type as reported by the broker, if it reported one. */
  brokerType?: OrderType;
}

/** Capital's workingOrderData: { dealId, orderType, orderLevel, orderSize, createdDateUTC, ... } (no dealReference). */
export function mapRawWorkingOrder(raw: any): SnapshotOrder | null {
  const data = raw?.workingOrderData || raw;
  const m = raw?.marketData || raw?.market || raw;
  const dealId: string | undefined = data?.dealId;
  const key: string | undefined = data?.dealReference || dealId;
  if (!key) return null;
  const brokerType: OrderType | undefined = data.orderType || data.type || undefined;
  return {
    key,
    brokerType,
    order: {
      dealReference: key,
      dealId,
      workingOrderId: dealId,
      epic: m?.epic || data.epic,
      size: data.orderSize ?? data.size ?? 0,
      level: data.orderLevel ?? data.level,
      type: brokerType || 'LIMIT',
      direction: data.direction,
      status: 'PENDING',
      timestamp: parseCapitalUtc(data.createdDateUTC ?? data.createdDate ?? data.timestamp) ?? Date.now(),
    },
  };
}

// ---------------------------------------------------------------------------
// Positions merge
// ---------------------------------------------------------------------------

/**
 * Merge a successful positions snapshot into local state.
 *
 * @param server   positions from the snapshot
 * @param current  local positions now (at apply time)
 * @param before   local positions when the request was issued
 * @param closing  dealIds currently being closed (closingDealIds)
 *
 * Local entries added/modified after the request started (reference differs from `before`)
 * are kept as-is. Entries removed locally after the request started are not resurrected.
 * Unchanged local entries take the broker's version, or are dropped if the broker no longer
 * has them (no EXIT is fabricated; history supplies the real fill).
 */
export function mergePositions(
  server: Position[],
  current: Position[],
  before: Position[],
  closing: Set<string>,
): Position[] {
  const beforeById = new Map(before.map(p => [p.dealId, p]));
  const currentIds = new Set(current.map(p => p.dealId));
  const serverById = new Map(server.map(p => [p.dealId, p]));
  const result: Position[] = [];

  for (const local of current) {
    const changedSinceRequest = beforeById.get(local.dealId) !== local;
    if (changedSinceRequest || closing.has(local.dealId) || isRecentlyClosed(local.dealId)) {
      result.push(local);
      continue;
    }
    const fromServer = serverById.get(local.dealId);
    if (fromServer) result.push(fromServer);
    // else: closed at the broker. Removed without inventing an exit fill.
  }

  for (const srv of server) {
    if (currentIds.has(srv.dealId)) continue;
    if (beforeById.has(srv.dealId)) continue; // removed locally while the request was in flight
    if (closing.has(srv.dealId) || isRecentlyClosed(srv.dealId)) continue;
    result.push(srv);
  }

  return result;
}

// ---------------------------------------------------------------------------
// Working orders merge + terminal pruning
// ---------------------------------------------------------------------------

/** Not terminal: awaiting confirmation (PENDING) or resting at the broker (WORKING). */
export const isOpenOrder = (order: Pick<Order, 'status'>): boolean =>
  order.status === 'PENDING' || order.status === 'WORKING';

/**
 * True when the local entry `key` already represents the broker working order `s`.
 * Capital's working orders carry no dealReference, so an order we placed (keyed by its
 * dealReference) is recognised by the dealId its confirmation gave it.
 */
function representsSnapshotOrder(key: string, o: Order, s: SnapshotOrder): boolean {
  if (key === s.key) return true;
  if (!isWorkingOrderType(o.type) || o.status === 'REJECTED' || o.status === 'CANCELLED') return false;
  const id = s.order.dealId;
  return !!id && (o.dealId === id || o.workingOrderId === id);
}

/**
 * Keep every live order and only the MAX_TERMINAL_ORDERS most recent terminal ones that are
 * younger than TERMINAL_ORDER_TTL_MS (an entry without a timestamp has an unknown age: it is
 * only subject to the count cap, as the oldest). Returns the same object when nothing is pruned.
 */
export function pruneTerminalOrders(
  orders: Record<string, Order>,
  now: number,
  isLive: (key: string, order: Order) => boolean = (_key, order) => isOpenOrder(order),
): Record<string, Order> {
  const terminal = Object.entries(orders).filter(([key, o]) => !isLive(key, o));
  const keep = new Set(
    terminal
      .filter(([, o]) => !Number.isFinite(o.timestamp) || now - o.timestamp <= TERMINAL_ORDER_TTL_MS)
      .sort(([, a], [, b]) => (b.timestamp || 0) - (a.timestamp || 0))
      .slice(0, MAX_TERMINAL_ORDERS)
      .map(([key]) => key),
  );
  if (keep.size === terminal.length) return orders;

  const result: Record<string, Order> = {};
  for (const [key, o] of Object.entries(orders)) {
    if (isLive(key, o) || keep.has(key)) result[key] = o;
  }
  return result;
}

/**
 * Merge a successful working-orders snapshot into pendingOrders (same before/current rules
 * as mergePositions), then prune terminal entries.
 *
 * WORKING orders are matched by dealId (no duplicate sync-created PENDING copy) and are
 * dropped once a successful snapshot no longer lists them, after STALE_PENDING_ORDER_MS.
 */
export function reconcilePendingOrders(
  rawOrders: any[],
  current: Record<string, Order>,
  before: Record<string, Order>,
  now: number,
): Record<string, Order> {
  const snapshot = rawOrders.map(mapRawWorkingOrder).filter((s): s is SnapshotOrder => s !== null);
  const findSnapshot = (key: string, o: Order) => snapshot.find(s => representsSnapshotOrder(key, o, s));
  const liveIds = new Set<string>();
  snapshot.forEach(s => {
    liveIds.add(s.key);
    if (s.order.dealId) liveIds.add(s.order.dealId);
  });
  const inSnapshot = (key: string, o: Order) =>
    liveIds.has(key) ||
    (!!o.dealId && liveIds.has(o.dealId)) ||
    (!!o.workingOrderId && liveIds.has(o.workingOrderId));

  const changedSinceRequest = new Set<string>();
  const result: Record<string, Order> = {};

  for (const [key, local] of Object.entries(current)) {
    if (before[key] !== local) {
      changedSinceRequest.add(key);
      result[key] = local;
      continue;
    }
    const srv = findSnapshot(key, local);
    if (srv) {
      // Broker-owned fields are authoritative; local metadata (status, SL, bid/ofr...) is kept.
      // A LIMIT/STOP marked ACCEPTED (persisted by an older version) that the broker still
      // lists as a working order is resting, not filled.
      const resting = local.status === 'ACCEPTED' && isWorkingOrderType(srv.brokerType || local.type);
      result[key] = {
        ...local,
        ...(resting ? { status: 'WORKING' as const } : {}),
        dealId: srv.order.dealId,
        workingOrderId: srv.order.dealId,
        type: srv.brokerType || local.type,
        level: srv.order.level ?? local.level,
        size: srv.order.size || local.size,
        epic: local.epic || srv.order.epic,
        direction: local.direction || srv.order.direction,
      };
      continue;
    }
    if (local.status === 'PENDING' && !inSnapshot(key, local) && now - local.timestamp > STALE_PENDING_ORDER_MS) {
      continue; // gone at the broker (filled / cancelled / expired), confirmed by a successful snapshot
    }
    result[key] = local;
  }

  const representedIn = (orders: Record<string, Order>, s: SnapshotOrder) =>
    Object.entries(orders).some(([key, o]) => representsSnapshotOrder(key, o, s));

  for (const s of snapshot) {
    if (representedIn(current, s)) continue;
    if (representedIn(before, s)) continue; // removed locally (cancelled) while the request was in flight
    if (isRecentlyClosed(s.key) || isRecentlyClosed(s.order.dealId)) continue;
    result[s.key] = s.order;
  }

  // WORKING orders: absorb sync-created copies, drop the ones filled/cancelled elsewhere.
  reconcileWorkingOrders(result, rawOrders, now, STALE_PENDING_ORDER_MS, changedSinceRequest);

  return pruneTerminalOrders(
    result,
    now,
    (key, o) => isOpenOrder(o) || changedSinceRequest.has(key) || inSnapshot(key, o),
  );
}

/**
 * /confirms/{x} only accepts dealReferences. Sync-created entries are keyed by the broker
 * dealId (Capital's working orders carry no dealReference) and must not be polled.
 */
export function isConfirmableDealReference(key: string, order: Order): boolean {
  return key === order.dealReference && key !== order.dealId && key !== order.workingOrderId;
}

// ---------------------------------------------------------------------------
// Activity history -> executions
// ---------------------------------------------------------------------------

const FILL_STATUSES = new Set(['ACCEPTED', 'EXECUTED', 'FILLED', 'OPENED', 'CLOSED']);
const EXIT_SOURCES = new Set(['CLOSE_OUT', 'SL', 'TP']);
const opposite = (d: OrderDirection): OrderDirection => (d === 'BUY' ? 'SELL' : 'BUY');

function closingAction(details: any): any | undefined {
  const actions = Array.isArray(details?.actions) ? details.actions : [];
  return actions.find((a: any) => /CLOSED|DELETED/i.test(String(a?.actionType || '')));
}

/**
 * Capital reports one fill under several statuses (ACCEPTED, immediately followed by OPENED /
 * CLOSED). Reports that agree on deal, side, size and level, carry DIFFERENT statuses and lie at
 * most this far apart describe the same fill. Two reports with the same status are two fills.
 */
export const SAME_FILL_WINDOW_MS = 5000;

interface RawFill {
  a: any;
  timestamp: number;
}

const isTwinReport = (x: RawFill, y: RawFill): boolean =>
  x.a.dealId === y.a.dealId &&
  x.a.status !== y.a.status &&
  x.a.details.direction === y.a.details.direction &&
  x.a.details.size === y.a.details.size &&
  x.a.details.level === y.a.details.level &&
  Math.abs(x.timestamp - y.timestamp) <= SAME_FILL_WINDOW_MS;

/** True when `report` is another account of the fill already represented by `fill`. */
function isSameFill(fill: Execution, report: Execution): boolean {
  const known = fill.reports;
  const added = report.reports;
  if (!known || !added) return false;
  if (added.some(r => known.some(k => k.id === r.id))) return true;
  return (
    fill.dealId === report.dealId &&
    fill.action === report.action &&
    fill.direction === report.direction &&
    fill.size === report.size &&
    fill.price === report.price &&
    Math.abs(fill.timestamp - report.timestamp) <= SAME_FILL_WINDOW_MS &&
    added.every(r => known.every(k => k.status !== r.status))
  );
}

/**
 * One execution per fill. The earliest report represents the fill, so its id survives later reads
 * that add (or, once the look-back window has moved on, lose) other reports. Keeps the list order.
 */
function collapseRepeatedReports(history: Execution[]): Execution[] {
  const fills: { index: number; execution: Execution }[] = [];
  history
    .map((execution, index) => ({ execution, index }))
    .sort((x, y) => x.execution.timestamp - y.execution.timestamp)
    .forEach(({ execution, index }) => {
      let match: (typeof fills)[number] | undefined;
      // Latest first: with several candidates the nearest in time is the likeliest.
      for (let i = fills.length - 1; i >= 0 && !match; i--) {
        if (execution.timestamp - fills[i].execution.timestamp > SAME_FILL_WINDOW_MS) break;
        if (isSameFill(fills[i].execution, execution)) match = fills[i];
      }
      if (!match) {
        fills.push({ index, execution });
        return;
      }
      const known = match.execution.reports!;
      const added = execution.reports!.filter(r => known.every(k => k.id !== r.id));
      if (added.length) match.execution = { ...match.execution, reports: [...known, ...added] };
    });
  return fills.sort((x, y) => x.index - y.index).map(f => f.execution);
}

/** ENTRY/EXIT from explicit payload signals, strongest first; undefined when the payload is silent. */
function explicitAction(activity: any): 'ENTRY' | 'EXIT' | undefined {
  const d = activity.details || {};
  const actionTypes: string[] = (Array.isArray(d.actions) ? d.actions : []).map((a: any) =>
    String(a?.actionType || '').toUpperCase(),
  );
  if (actionTypes.some(t => t.includes('CLOSED') || t.includes('DELETED'))) return 'EXIT';
  if (actionTypes.some(t => t.includes('OPENED'))) return 'ENTRY';
  if (activity.status === 'CLOSED') return 'EXIT';
  if (activity.status === 'OPENED') return 'ENTRY';
  if (EXIT_SOURCES.has(activity.source)) return 'EXIT';
  if (d.openPrice !== undefined && d.openPrice !== null) return 'EXIT';
  return undefined;
}

/**
 * Map detailed activity history to executions.
 *
 * Capital's documented close looks like `{source: CLOSE_OUT|SL|TP|USER, type: POSITION,
 * status: ACCEPTED, details: {direction: <action side>, size, level}}` on the same dealId as
 * the open, with no unique activity id. When the payload is silent, a fill on a dealId whose
 * entry side is known (this batch, prior ENTRY executions, open positions) and that goes the
 * opposite way is an EXIT. EXIT direction is always the action side of the fill.
 */
export function mapActivitiesToExecutions(
  activities: any[],
  context: { executions: Execution[]; positions: Position[] },
): Execution[] {
  const fills = activities
    .filter(a =>
      a &&
      a.type === 'POSITION' &&
      FILL_STATUSES.has(a.status) &&
      a.details &&
      (a.details.level || a.details.openPrice),
    )
    .map(a => ({ a, timestamp: parseCapitalUtc(a.dateUTC || a.date) }))
    .filter((f): f is { a: any; timestamp: number } => f.timestamp !== undefined)
    .sort((x, y) => x.timestamp - y.timestamp);

  const entrySide = new Map<string, OrderDirection>();
  context.executions.forEach(e => {
    if (e.action === 'ENTRY' && !entrySide.has(e.dealId)) entrySide.set(e.dealId, e.direction);
  });
  context.positions.forEach(p => entrySide.set(p.dealId, p.direction));

  /** What the payload says about the fill, in this report or in another one of the same fill. */
  const statedAction = (fill: RawFill) =>
    explicitAction(fill.a) ??
    fills.filter(other => isTwinReport(fill, other)).map(other => explicitAction(other.a)).find(Boolean);

  return fills.map(fill => {
    const { a, timestamp } = fill;
    const d = a.details;
    const rawDirection: OrderDirection = d.direction;
    const dealId: string = closingAction(d)?.affectedDealId || a.dealId;
    const knownSide = entrySide.get(dealId);
    const action =
      statedAction(fill) ?? (knownSide && rawDirection && rawDirection !== knownSide ? 'EXIT' : 'ENTRY');
    if (action === 'ENTRY' && !knownSide && rawDirection) entrySide.set(dealId, rawDirection);
    const direction = action === 'EXIT' && knownSide ? opposite(knownSide) : rawDirection;
    // One id per report: activity dealId + reported side + report time (ms).
    const id = `${a.dealId}_${rawDirection}_${timestamp}`;

    return {
      id,
      reports: [{ id, status: String(a.status) }],
      dealId,
      epic: a.epic || '',
      size: Math.abs(d.size || 0),
      price: d.level || d.openPrice || 0,
      direction,
      timestamp,
      action,
      openPrice: d.openPrice,
      ...(typeof d.stopLevel === 'number' && d.stopLevel > 0 ? { stopLevel: d.stopLevel } : {}),
      source: 'history' as const,
    };
  });
}

/**
 * Merge freshly mapped history executions into the existing list.
 *  - history executions are identified by id (re-mapped versions replace old ones; ones
 *    outside the fetched window are kept);
 *  - several reports of one fill, from this read or across reads, become one execution;
 *  - locally recorded executions are replaced one-to-one by the closest history record with
 *    the same dealId and action within LOCAL_EXECUTION_MATCH_WINDOW_MS (same size preferred),
 *    otherwise kept.
 */
export function mergeExecutions(existing: Execution[], fresh: Execution[]): Execution[] {
  const freshById = new Map<string, Execution>();
  fresh.forEach(e => freshById.set(e.id, e));
  const uniqueFresh = collapseRepeatedReports(Array.from(freshById.values()));

  // Candidate (local, history) pairs, best first: same size beats any size mismatch,
  // then closest in time. Assigned greedily so each record is used at most once.
  const locals = existing.filter(e => e.source !== 'history');
  const pairs: { local: Execution; history: Execution; score: number }[] = [];
  for (const local of locals) {
    for (const history of uniqueFresh) {
      if (history.dealId !== local.dealId || history.action !== local.action) continue;
      const distance = Math.abs(history.timestamp - local.timestamp);
      if (distance > LOCAL_EXECUTION_MATCH_WINDOW_MS) continue;
      pairs.push({ local, history, score: distance + (history.size === local.size ? 0 : 2 * LOCAL_EXECUTION_MATCH_WINDOW_MS) });
    }
  }
  pairs.sort((a, b) => a.score - b.score);
  const supersededLocals = new Set<Execution>();
  const usedHistory = new Set<string>();
  for (const { local, history } of pairs) {
    if (supersededLocals.has(local) || usedHistory.has(history.id)) continue;
    supersededLocals.add(local);
    usedHistory.add(history.id);
  }

  const kept = existing.filter(e =>
    e.source === 'history' ? !freshById.has(e.id) : !supersededLocals.has(e),
  );
  // Locally recorded executions have no reports, so they are never collapsed.
  return collapseRepeatedReports([...kept, ...uniqueFresh]);
}
