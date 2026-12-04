---
status: awaiting_human_verify
trigger: "Chart data-pipeline defects verified by reviewers: (4) live candles lost after chartData changes; (5) live ticks ignore session filter; (6) symbol switch mid-load shows old candles / infinite-scroll stale closure; (B2) WS subscription refcount leak; (B4) per-epic buffering freezes/drops ticks; (B5) failed 30-min companion fetch cached as [] forever; suspicious: viewport prepend time-type mismatch, non-ISO date parse in sort, per-render churn (updateShadingConfig / drawings fallback)."
created: 2026-12-04T05:55:00Z
updated: 2026-12-04T07:40:00Z
---

## Current Focus

hypothesis: all defects confirmed and fixed (commits 6d9bfc7, 5adbea1, ef4993c); guardrail accepted
next_action: human verification in the running app (live candles across prepend/ETH toggle, RTH filter, symbol switch mid-load, WS refcount via window.wsManager.activeEpics); session not archived until confirmed
bug_class: Bohrbug (deterministic state/ordering defects; ticker-switch window is an effect-ordering bug, reproduced deterministically)
tdd_checkpoint:
  test_files: [tests/hooks/useChartLifecycle.live.test.ts, tests/hooks/useChartPlugins.churn.test.ts, tests/unit/hooks/useChartData.race.test.tsx, tests/unit/hooks/useChartData.subscription.test.tsx, tests/unit/sync-coordinator.buffering.test.ts]
  status: red (24 failing / 1 positive control passing at HEAD)
  decision: "Caller asked for the full fix in this run (no blocking), so RED->GREEN is done in this session instead of returning a TDD CHECKPOINT; RED evidence recorded above."

reasoning_checkpoint:
  hypothesis: |
    (4) live bars exist only in lastCandleRef + the series; every setData replaces the series with REST bars and the seed effect rewinds lastCandleRef.
    (5) tick handler never consults getSessionType/showEth.
    window: tick effect re-subscribes for the new ticker in the same commit while isHydratedRef is still true and lastCandleRef/series hold the old ticker.
    (6) scroll handler closure captures ticker/timeframe/localMasterData/isLoadingHistory; memo ignores ticker; Date parse of non-ISO strings is local/NaN.
    B2 subscribe in syncTicker per load run vs unsubscribe per ticker effect.
    B4 single buffer slot per epic + quote branch withholds price/alerts while buffering.
    B5 cache.has() treats a cached [] as success.
  confirming_evidence:
    - "each RED test above fails with the exact predicted symptom (not a crash)"
    - "code paths read end to end (Evidence 05:58/05:59)"
  falsification_test: "if a fix restores the tests to green without touching the named mechanism (e.g. only test changes) the hypothesis is wrong; revert-and-reconfirm per area"
  fix_rationale: |
    (4) keep per-context live bar stores (all-session + RTH) fed by every tick, merge them into REST bars on every setData, set lastCandleRef from the merged tail (never rewinds).
    (5) RTH store only accepts ticks whose bucket (30-min bucket for 1D) is RTH; render from the store matching showEth; showEth in deps.
    window: gate rendering on a series-context key written at setData time; clear the series when chartData is empty for a new context.
    (6) context-tagged, ref-guarded, cancellable scroll fetch with functional merge; memo checks dataTickerRef; UTC parse.
    B2 chart owns one persistent subscribe/unsubscribe pair; syncTicker's own subscription is balanced in finally.
    B4 token-per-sync buffers; ticks always reach price store + alerts; sync no longer replays into the price store.
    B5 cache companion only when non-empty.
  blind_spots: "Playwright E2E not run (needs dev server/browser); Capital.com 1D bar timestamps for ETH view not verified against live API; real lightweight-charts update() semantics emulated by a fake series"
  candidate_causes:
    - "code: state ownership (live bars not persisted), stale closures, unpaired refcount (code)"
    - "data: non-ISO 'YYYY-MM-DD HH:MM:SS' timestamps parsed as local time (data/format)"
    - "environment: engine/TZ-dependent Date parsing (Safari NaN, DST gap in local TZ) (environment)"
  and_gate: "yes for the ticker-switch outsized candle: needs (a) tick effect re-subscribed for the new ticker AND (b) stale hydrated flag/lastCandleRef AND (c) old data still on the series. Fix removes (b)/(c) via series-context gating + memo fix. Other defects are single-cause."

## Symptoms

expected: |
  - Live (WebSocket) candles persist across every chartData change (infinite-scroll prepend, ETH toggle, syncCoordinator tick notifications, 1D companion updates, reconnect re-sync).
  - RTH-only charts ignore non-RTH ticks; 1D RTH bars are not altered by pre/post ticks.
  - Switching symbol mid-load never shows/merges the previous symbol's candles; infinite-scroll results for an old ticker/timeframe are dropped; no duplicate history fetches.
  - wsManager refcount for an epic returns to 0 after the chart unmounts, regardless of timeframe changes / re-login.
  - Concurrent syncs of the same epic each get every buffered tick; price store + alert evaluation keep updating while buffering.
  - A failed 30-min companion fetch is retried on the next sync.
expected_suspicious: |
  - Infinite-scroll prepend keeps the viewport anchored on the same bars.
  - Bar-time sort is engine/TZ independent.
  - Plugin/drawing effects do not re-run on every render.
actual: |
  - useChartLifecycle setData effect writes REST-only data (live bars wiped) and the seed effect resets lastCandleRef to the last REST bar (can move backwards).
  - Tick handler has no session filter; showEth not in deps.
  - useChartData infinite-scroll handler: no cancellation, no ticker/timeframe check, writes [...chunk, ...localMasterData] from a stale closure, reads stale isLoadingHistory; chartData memo checks only dataTimeframeRef.
  - syncTicker subscribes (+1) on every load-effect run, only one unsubscribe per ticker.
  - ws-manager buffering is a single slot per epic; while buffering, quotes are withheld from the price store and alerts.
  - sync-coordinator caches companion [] forever (cache.has check).
errors: "none thrown to the user; symptom is visual (gaps, outsized candles, wrong-symbol candles) and leaked WS subscriptions"
reproduction: "automated vitest reproductions (see Evidence / Resolution)"
started: "pre-existing; present at HEAD 69427b1"

## Eliminated

## Evidence

- timestamp: 2026-12-04T05:55:00Z
  checked: knowledge base (.planning/debug/knowledge-base.md) and MemPalace
  found: no knowledge-base.md exists; MemPalace not available in this environment
  implication: no known-pattern candidate; proceed normally

- timestamp: 2026-12-04T05:56:00Z
  checked: baseline gates at HEAD 69427b1
  found: "npx vitest run: 54 files / 194 tests passed. npx tsc --noEmit -p .: 19 pre-existing errors (AccountHeader/AccountSelector/EnvToggle style jsx, OrderHistory, useTradeManager, services/client, market.test, useTradeStore.test)"
  implication: baseline matches the brief

- timestamp: 2026-12-04T05:58:00Z
  checked: src/hooks/useChartLifecycle.ts (full read)
  found: |
    setData effect (deps [chartData, syncViewport]) maps chartData -> formatted and calls priceSeries.setData(formatted) with REST bars only;
    tick effect (deps [ticker, timeframe, series refs]) mutates lastCandleRef and calls series.update but never records the bar anywhere else;
    seed effect (deps [chartData]) unconditionally sets lastCandleRef = last REST bar.
    Tick handler: no getSessionType check; showEth not referenced.
    Ticker-switch: tick effect re-subscribes with new ticker while isHydratedRef is still true and lastCandleRef still holds the previous ticker's candle.
  implication: confirms (4), (5) and the ticker-switch outsized-candle window by code reading; needs test reproduction

- timestamp: 2026-12-04T05:59:00Z
  checked: src/hooks/useChartData.ts, src/lib/sync-coordinator.ts, src/lib/ws-manager.ts, src/hooks/chart/*.ts
  found: |
    useChartData [ticker] effect only unsubscribes; load effect [ticker,timeframe,isAuthenticated] -> syncTicker(skipSubscribe=false) -> wsManager.subscribe(ticker,true) each run.
    ws-manager: bufferingEpics Set + bufferedTicks Map keyed by epic only; setBuffering(true) resets buffer; quote branch withholds updatePrice + evaluatePrice while buffering.
    sync-coordinator: getAndClearBuffer/setBuffering(false) called even for skipSubscribe syncs; companion `if (!this.cache.has(intraKey))` then cache.set(intraKey, intra) even when [].
    useChartViewport: chartData.findIndex(d => d.time === oldFirstTime) where d.time is "YYYY-MM-DD HH:MM:SS" and oldFirstTime is series time (unix seconds, number).
    useChartData:291 sorts with new Date("YYYY-MM-DD HH:MM:SS") (local-time parse in V8, Invalid Date in older JSC).
    useChartPlugins: updateShadingConfig is a plain inner function (new identity each render) and is in the deps of the lifecycle shading effect.
    ChartUnit passes `allDrawings[ticker] || { rays: [], rects: [] }` (new object each render) -> useChartPlugins [drawings] effect + useChartDrawings resubscribe each render.
  implication: all reported defects are present in code; suspicious items look real; write reproductions

- timestamp: 2026-12-04T06:20:00Z
  checked: "node -e with process.env.TZ='America/New_York': new Date('2024-03-10 02:30:00') vs new Date('2024-03-10 03:00:00')"
  found: "02:30 parses to 07:30Z, 03:00 to 07:00Z -> 02:30 sorts AFTER 03:00 (DST gap; space-separated string parsed as LOCAL time in V8)"
  implication: useChartData prepend sort misorders bars for 24/7 instruments in DST-observing local zones (Safari/JSC also returns NaN for this format) -> lightweight-charts rejects unsorted data

- timestamp: 2026-12-04T06:30:00Z
  checked: "RED phase: new tests at HEAD 69427b1 (tests/hooks/useChartLifecycle.live.test.ts, tests/hooks/useChartPlugins.churn.test.ts, tests/unit/hooks/useChartData.race.test.tsx, tests/unit/hooks/useChartData.subscription.test.tsx, tests/unit/sync-coordinator.buffering.test.ts)"
  found: |
    24 of 25 new tests FAIL at HEAD with assertion errors matching each defect (1 positive control passes):
    (4) prepend -> series 4 bars instead of 6 (live 14:03/14:04 wiped); re-sync wipes live 14:04; ETH toggle loses POST live bar.
    (5) POST tick creates a 4th candle on RTH chart; 1D RTH bar high changed by POST tick; filter not applied after ETH toggle.
    ticker window: MSFT tick emitted in the same commit as the switch modified AAPL's last candle (update() called with 420).
    clear-on-switch: AAPL candles still on the series while MSFT loads.
    viewport: setVisibleLogicalRange never called with {from:50,to:150} for numeric oldFirstTime.
    churn: subscribeDblClick never registered on mount with stable props (useChartDrawings reads the parent chartRef before it is assigned); subscribeClick count 1 -> 4 over 3 equivalent rerenders; updateShadingConfig identity changes every render.
    (6) first MSFT render returns AAPL bars; stale AAPL chunk merged into MSFT data (4 bars); 2 history fetches for 2 synchronous range events; DST-gap sort misorders.
    B2: refcount 4 after 3 timeframe changes (expected 1); 2 after re-login; syncTicker leaves +1 behind.
    B4: price store undefined while buffering; second sync resets first's buffer (A throws 150-min outage because tick1 was lost); skipSubscribe sync steals the buffer (B throws 240-min outage, A resolves); beginTickBuffer API missing.
    B5: getCache(ticker,'30min') === [] after failed companion fetch, never retried.
  implication: every reported defect and all three suspicious items are confirmed with deterministic reproductions

- timestamp: 2026-12-04T07:00:00Z
  checked: GREEN phase, first lifecycle run
  found: "ticker-window test still failed when the test passed fresh chartRef/pendingHistoryPrependRef objects: syncViewport identity changed -> setData effect re-ran with ticker=MSFT and the AAPL chartData array, relabelling the series as MSFT"
  implication: "lifecycle needs defence in depth: remember which chartData array was applied for which view; the same array under a different view is stale (appliedDataRef guard added)"

- timestamp: 2026-12-04T07:05:00Z
  checked: churn test with baseParams() per rerender
  found: "subscribeClick still re-subscribed because the test passed fresh onUpdateDrawings/setRectAnchor/setGhostPoint/chartContainerRef each rerender (ChartUnit passes stable ones)"
  implication: "test harness fixed to keep the non-churny props stable, matching ChartUnit; not a product issue"

- timestamp: 2026-12-04T07:35:00Z
  checked: revert-and-reconfirm (src files restored to 69427b1, new tests run, fixes restored)
  found: "24 failed / 1 passed (positive control) on revert; 59 files / 219 tests green on reapply"
  implication: the committed changes are what fix the reproductions

- timestamp: 2026-12-04T07:38:00Z
  checked: hand-seeded mutants at fix sites (Stryker not installed)
  found: "M1 session filter, M2 live merge, M3 series-context gate, M4 companion empty-cache, M5 memo ticker check, M6 in-flight guard, M7 sync unsubscribe, M9 numeric viewport anchor, M10 Date-parse sort: all KILLED by the driving tests. M8 (withhold quotes while buffering) anchor did not match; the same behaviour is killed by the B4 price-store test in the revert run."
  implication: regression tests assert the root causes, not just symptoms

## Resolution

root_cause: |
  (4) useChartLifecycle kept live candles only in lastCandleRef/series; every setData wrote REST-only bars and a seed effect reset lastCandleRef to the last REST bar.
  (5) The tick handler never consulted the session (getSessionType) or showEth.
  Ticker-switch window: tick effect re-subscribed for the new symbol in the same commit while isHydratedRef was still true and the series/lastCandleRef still held the old symbol (AND-gate with the useChartData memo returning old bars).
  (6) useChartData: scroll handler captured ticker/timeframe/localMasterData/isLoadingHistory in a closure with no cancellation; memo ignored ticker; prepend sort used new Date() on non-ISO UTC strings.
  B2: syncTicker subscribed on every load-effect run; only the [ticker] effect unsubscribed.
  B4: ws-manager had one buffer slot per epic (reset by every sync, drained by any sync) and withheld quotes from price store/alerts while buffering.
  B5: companion fetch result cached even when empty (cache.has check).
  Suspicious (all real): viewport compared string bar times to numeric series time; DST/engine-dependent date parse; updateShadingConfig and the drawings fallback changed identity every render; additionally useChartDrawings read the parent chartRef before it was assigned, so with stable props the drawing handlers were never registered.
fix: |
  - src/lib/live-bars.ts (new): UTC parseBarTimeMs/Sec, compareBarTimes, getBucketTime, isRthTick (bucket-start session; 1D probes 30-min bucket), applyTickToBars, pruneLiveBars, mergeLiveBars.
  - useChartLifecycle: per symbol+timeframe live stores (all/rth) fed by every tick even before history loads; merged after every setData; lastCandleRef from merged tail; seed effect removed; RTH filter + showEth dep; ticks render only when seriesContextRef matches; series cleared when a new context has no data yet; appliedDataRef guard; useStableDrawings; onFocus via ref; useChartDrawings gets init refs.
  - useChartViewport: syncViewport(isSameContext, bars, prevCount) compares numeric times (string anchors normalised) and uses the real series count.
  - useChartPlugins: updateShadingConfig memoised.
  - ws-manager: beginTickBuffer/endTickBuffer/isBuffering token buffers; quote branch always updates price store + alerts; setBuffering/getAndClearBuffer kept as legacy single-slot shim (subscribe(epic,true) unchanged).
  - sync-coordinator: one buffer token per sync, sync subscription released in finally, no price-store replay, companion cached only when non-empty, shared UTC parser.
  - useChartData: [ticker] effect owns subscribe/unsubscribe; memo checks dataTickerRef; scroll requests tagged + ref guard + disposal + functional merge (mergeHistoryBars, UTC sort); paging state reset per context; re-sync keeps paged-in history.
decisions:
  - "TDD red->green done in one run (caller: do not block); RED evidence recorded above."
  - "Removed the buffered-tick replay into usePriceStore: ticks now reach the store live, so replay only moved the shared price backwards; the chart's live store captures load-time ticks instead."
  - "Kept syncTicker's skipSubscribe param; a subscribing sync now holds a temporary, balanced subscription; the long-lived one is owned by useChartData."
  - "Live filter mirrors REST session tagging (bucket start), so the 1H RTH view keeps excluding the 09:00 ET bucket as the REST view does."
  - "Did not edit ChartUnit.tsx (shared with other agents); drawings/onFocus churn is neutralised inside useChartLifecycle."
  - "fetchHistoricalChunk (db.ts, not owned) has no AbortSignal: stale scroll results are discarded rather than network-cancelled."
  - "Updated two existing tests: sync-coordinator.test.ts wsManager mock/assertions (they encoded subscribe(ticker,true)/setBuffering(false)), useChartData.test.tsx mock gains subscribe."
verification:
  target_test: { result: pass }
  mutation_check: { result: pass, reason_if_skipped: "Stryker not installed; 9 hand-seeded mutants at fix sites all killed (M8 anchor mismatch, covered by revert run)", mutant_killed: true }
  no_op_deletion: { result: pass, deletion_justified_by_rca: true }
  adjacent_tests: { result: pass, suites_run: ["npx vitest run (59 files / 219 tests)", "npx tsc --noEmit -p . (19 errors = baseline)"] }
  revert_and_reconfirm: { result: pass, bug_returned_on_revert: true, fixed_on_reapply: true }
  guardrail_verdict: accepted
files_changed:
  - src/lib/live-bars.ts
  - src/hooks/useChartLifecycle.ts
  - src/hooks/chart/useChartViewport.ts
  - src/hooks/chart/useChartPlugins.ts
  - src/lib/ws-manager.ts
  - src/lib/sync-coordinator.ts
  - src/hooks/useChartData.ts
  - tests/hooks/useChartLifecycle.live.test.ts
  - tests/hooks/useChartPlugins.churn.test.ts
  - tests/unit/hooks/useChartData.race.test.tsx
  - tests/unit/hooks/useChartData.subscription.test.tsx
  - tests/unit/sync-coordinator.buffering.test.ts
  - tests/unit/sync-coordinator.test.ts
  - tests/unit/hooks/useChartData.test.tsx
oracle_type: "specified (exact OHLC/time arrays, refcounts, call counts) with boundary neighbours: same-bucket vs next-bucket ticks, REST-last-bar merge, RTH open/close edges via PRE/POST/RTH ticks, DST-gap timestamps"
