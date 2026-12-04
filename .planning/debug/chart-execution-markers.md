---
status: awaiting_human_verify
trigger: "There are some problems with the marker (trade execution / position markers on the chart)"
created: 2026-12-04T00:00:00Z
updated: 2026-12-04T07:10:00Z
---

## Current Focus

bug_class: Bohrbug (deterministic logic errors; no timing dependence except the exit-delay timer, which is deterministic under fake timers)
hypothesis: |
  H1 TradeRenderer.draw falls through to the POSITION/ORDER branch when an EXECUTION item has x === null, drawing a horizontal line 0..rightEdge.
  H2 useTradeManager maps fills to bars via binary search over REST-only chartData (live bars never reach chartData), uses raw-second / fractional-second times when no bar matches, and buckets 1D by UTC date.
  H7 debounced netted state is not keyed per ticker and the 500ms exit timer is re-armed every time rawNettedItems changes identity; badges (zIndex 20) render over the loading overlay (zIndex 10).
  HP TradePlugin.updateAllViews() calls requestUpdate -> LWC repaints -> updateAllViews again -> endless repaint loop; _getViewData writes style.top then draw() reads getBoundingClientRect (forced layout) every frame; console.log per frame.
test: all RED tests are GREEN; full suite 59 files / 230 tests green; tsc 19 -> 14 errors, none new
expecting: human verification in the running app (see Resolution.verification.manual)
next_action: await human confirmation in the browser; then archive session to resolved/ and append knowledge-base entry
reasoning_checkpoint:
  hypothesis: "Four independent code defects: (1) draw() treats EXECUTION items with x=null as line items; (2) execution->bar mapping searches REST-only chartData with UTC-day 1D bucketing and no session filter, emitting non-bar times when nothing matches; (7) exit-delay state is not keyed by ticker and its timer is re-armed on every raw array identity change, and badges render while the overlay is shown; (perf) updateAllViews -> requestUpdate (model.fullUpdate) -> paint -> updateAllViews loop"
  confirming_evidence:
    - "RED tests reproduce each: lineTo called for x=null item; marker time = last REST bar 15:00Z for a 15:31Z fill; 1D fill at 00:30Z mapped to Dec 4; A1 badge still present after ticker switch and 600ms after close; requestUpdate called from updateAllViews"
    - "LWC 4.2.3 source: timeToCoordinate uses timeToIndex(time,false) (exact match only); primitive requestUpdate = model.fullUpdate(); paint recalculates price scales which calls source.updateAllViews()"
  falsification_test: "If after the fix an x=null execution still draws, or a fill in a live-only bar is not mapped to it, or requestUpdate is invoked from updateAllViews, the hypotheses are wrong/incomplete"
  fix_rationale: "Filter x=null executions at the source (_getViewData) and in draw; compute the bucket with the chart's own bucketing (floor(ts/tf) intraday, NY trading date on 1D for ET tickers) and verify it in series data (which includes live bars), re-resolving on series data changes; key exit-delay state by ticker and store per-item goneAt; make updateAllViews a pure invalidation"
  blind_spots: "Real-browser paint ordering (LWC invalidation types other than full/light) not exercised in jsdom; Capital.com daily candle timestamps for ET tickers with ETH shown assumed to be 00:00Z of the NY trading date; live 1D candles from useChartLifecycle use UTC-day buckets (not my file)"
  candidate_causes:
    - "code: plugin draw fall-through / REST-only bar search / timer re-arm / updateAllViews requestUpdate"
    - "data: bar time conventions (UTC epoch seconds, 1D at 00:00Z of trading date, RTH-only filtered bars) - verified in data-adapter/resampling/useChartData"
    - "environment: LWC 4.2 exact-match timeToCoordinate semantics - verified in library source"
  and_gate: "yes for the full-width line: needs (a) a non-bar execution time from useTradeManager AND (b) the draw() fall-through. Both are fixed (defense in depth). Others are single-cause."
tdd_checkpoint:
  test_files:
    - tests/unit/TradePlugin.test.ts
    - tests/unit/executionMarkers.test.ts
    - tests/hooks/useTradeManager.executions.test.ts
    - tests/hooks/useTradeManager.exitDelay.test.ts
    - tests/unit/ChartCanvas.badges.test.tsx
  status: green
  red_failure_output: |
    17 failed | 5 passed (22). e.g.
    TradePlugin "does not draw a horizontal line..." -> lineTo called 1 time
    TradePlugin "updateAllViews only invalidates" -> requestUpdate called 2 times
    TradePlugin "does not console.log while painting" -> log called 4 times
    useTradeManager "maps a fill to the live candle" -> expected 1796310000 (last REST bar 15:00Z) to be 1796311800 (15:30Z live bar)
    useTradeManager "1D evening ET fill" -> expected 1796342400 (Dec 4 UTC) to be 1796256000 (Dec 3)
    exitDelay "ticker switch" -> expected ['A1'] to deeply equal []
    exitDelay "clears ... while positions keep updating" -> expected ['A1'] to deeply equal []
    ChartCanvas "no badges while loading" -> got 2
    executionMarkers.test.ts -> module does not exist yet
  note: the 5 passing tests are guards for behaviour that must be preserved (arrow still drawn on a real bar, setters still request updates, 500ms anti-flicker hold, replacement leg shown immediately, badges shown when hydrated)

## Symptoms

expected: Execution arrows sit on the candle containing the fill (including live candles); executions without a matching bar are not drawn; position/order badges of the previous symbol disappear immediately on symbol switch; closed positions' markers clear ~500ms after they disappear; chart does not repaint continuously when idle.
actual: (1) Execution with no matching bar renders as full-width horizontal line. (2) Fills after load snap to last REST bar; out-of-session fills snap to previous session's last bar; 1D fills after 00:00 UTC go to next UTC day. (7) Previous symbol badges visible ~500ms after switch; exit timer restarts on each positions update so closed marker may never clear. (perf) updateAllViews -> requestUpdate -> endless 60fps repaint loop, per-frame console.log.
errors: none (visual)
reproduction: Load chart at 10:00, place trade at 10:30 -> arrow on 10:00 candle. Execution older than chartData[0] -> horizontal line across pane. Switch symbol with open position -> old badges linger.
started: unknown / since feature introduced

## Eliminated

## Evidence

- timestamp: 2026-12-04T06:00:00Z
  checked: baseline gates
  found: vitest 54 files / 194 tests green; tsc 19 errors, 5 of them in src/hooks/useTradeManager.ts (NodeJS namespace at :85, Coordinate assignment at :371,:373,:380,:382)
  implication: baseline confirmed; useTradeManager tsc errors are in scope

- timestamp: 2026-12-04T06:00:00Z
  checked: src/lib/TradePlugin.ts:105-178 draw()
  found: EXECUTION branch guarded by `item.x !== undefined && item.x !== null`; otherwise execution continues to "For POSITION and ORDER" code that strokes moveTo(0,y)->lineTo(badgeStart=rightEdge,y). _getViewData only filters `y !== null`, never x.
  implication: H1 mechanism confirmed in code

- timestamp: 2026-12-04T06:00:00Z
  checked: lightweight-charts 4.2.3 TimeScaleApi.timeToCoordinate / TimeScale._internal_timeToIndex(time, false)
  found: returns null unless the time key exactly equals an existing time point (lowerBound + equality check), no nearest-match
  implication: any execution time that is not an exact bar time yields x=null -> H1 line

- timestamp: 2026-12-04T06:00:00Z
  checked: src/hooks/useTradeManager.ts:197-243
  found: (a) chartData empty -> time = e.timestamp/1000 (fractional); (b) fill older than chartData[0] -> time = floor(ts/1000) raw seconds; (c) otherwise binary search last chartData bar <= fill
  implication: (a)/(b) produce non-bar times -> H1 line; (c) wrong bar whenever newer bars exist only in the series

- timestamp: 2026-12-04T06:00:00Z
  checked: useChartLifecycle.ts:550-653 live tick effect and useChartData.ts:318-358 chartData memo
  found: live candles are added via priceSeries.update({time: getBucketTime(ts, tf)}) only; chartData is derived from localMasterData (REST/sync) and never receives live bars
  implication: H2 confirmed - fills after load snap to the last REST bar; series.data() is the only source that includes live bars

- timestamp: 2026-12-04T06:00:00Z
  checked: bucketing rules - useChartLifecycle.getBucketTime, resampling.resampleData, data-adapter, timezones.getSessionType, useChartData RTH filter
  found: bar times are true UTC epoch seconds; intraday buckets = floor(ts / tfMs) (UTC-aligned, == ET-aligned since ET offsets are whole hours); 1D buckets = UTC midnight of the bar's UTC date (RTH bars 13:30-21:00 UTC always share the ET calendar date); when !showEth and tf != 1D only session==='RTH' bars are kept
  implication: execution bucket must be floor(ts/tfMs) intraday, ET-calendar-date@00:00Z for ET tickers on 1D (UTC date for UTC tickers); RTH-only intraday charts have no bar for PRE/POST/OTHER fills

- timestamp: 2026-12-04T06:00:00Z
  checked: useTradeManager.ts:83-99 anti-flicker effect
  found: state is not keyed by ticker (one render with previous ticker items after switch, then 500ms hold if new ticker has none); timer is cleared and re-armed in every effect run, which is triggered by every new rawNettedItems array (positions/pendingOrders identity change)
  implication: H7 confirmed in code (both halves)

- timestamp: 2026-12-04T06:00:00Z
  checked: ChartCanvas.tsx:44-51 overlay vs TradeBadge.tsx:101
  found: overlay zIndex 10, badges zIndex 20 and rendered regardless of isHydrated
  implication: badges float over the loading overlay

- timestamp: 2026-12-04T06:00:00Z
  checked: TradePlugin.ts:356-358 updateAllViews + LWC SeriesPrimitiveWrapper._internal_updateAllViews (called from model invalidations on each paint)
  found: updateAllViews() { this._requestUpdate() } -> requestUpdate schedules a new invalidation -> next frame calls updateAllViews again
  implication: HP endless repaint loop confirmed in code; plus _getViewData writes badge style.top and draw() calls getBoundingClientRect on canvas + every badge each frame (forced synchronous layout), console.log('MARKER X') per execution per frame

- timestamp: 2026-12-04T06:40:00Z
  checked: E2E specs that depend on markers/badges (tests/e2e/stacked-markers.spec.ts, advanced-edge-cases.spec.ts)
  found: stacked-markers puts SPY fills at 22:13Z (17:13 ET, post-market) on a 1D chart; advanced-edge-cases waits for `.trade-badge-tv button` to be ATTACHED while its price mock has no candle times (chart never hydrates)
  implication: (a) 1D charts must keep extended-hours fills on their trading-date bar; (b) badges must stay mounted while loading (hide, don't unmount). Both reflected in the fix.

- timestamp: 2026-12-04T07:00:00Z
  checked: ChartCanvas test against the original ChartCanvas/TradeBadge (fix temporarily reverted)
  found: 2 of 3 tests fail on original code, all pass with the fix
  implication: overlay/visibility guard bites

## Decisions

- Executions are drawn only on an existing bar of the price series (series.data(), which includes live candles). A fill whose bucket has no bar (older than loaded history, gap, weekend, candle not formed yet) is NOT drawn rather than snapped to a neighbour. It appears as soon as the candle exists (series dataChanged re-resolves on a new bar / setData).
- Bucketing = the chart's own: floor(ts / tf) intraday; 1D = 00:00Z of the New York trading date for ET tickers (UTC date for 24h/UTC tickers).
- ETH hidden + intraday + ET ticker: PRE/POST/OTHER fills are hidden (no displayed bar represents them).
- 1D: every fill is shown on its trading-date bar regardless of session (the daily bar represents the trading day; also what stacked-markers E2E expects).
- Arrow anchor (candle low/high) comes from the live series bar at paint time (TradePlugin.findSeriesBarAtTime); the memo snapshot is only a fallback. Hover hit-testing uses the same anchor/scale.
- Badges are hidden (visibility) while !isHydrated instead of unmounted, so refs/handlers survive and E2E that clicks attached badges keeps working.
- Exit delay keeps the original anti-flicker semantics (only when the ticker's raw list is EMPTY; any non-empty list shows immediately) but stores a per-item goneAt, so new arrays don't restart the 500ms; state is keyed by ticker.
- ChartUnit.tsx (not in my file list, not claimed by another agent) got a 2-line change to pass timeframe/showEth into useTradeManager.

## Resolution

root_cause: |
  (1) TradePlugin.draw() only took the EXECUTION branch when x !== null; an EXECUTION with no bar fell through to the POSITION/ORDER code and drew a 0..rightEdge horizontal line; useTradeManager produced such times (raw seconds for fills older than chartData[0], fractional e.timestamp/1000 while chartData was empty) and LWC 4.2 timeToCoordinate is exact-match only.
  (2) useTradeManager mapped fills by binary search over chartData, which never contains live candles (they only go through series.update()), had no session filter and bucketed 1D by UTC date, so fills snapped to the last REST bar / previous session / next UTC day.
  (7) the anti-flicker netted-items state was not keyed by ticker and its 500ms timer was cleared and re-armed on every new rawNettedItems array; badges (zIndex 20) rendered above the loading overlay (zIndex 10).
  (perf) TradePlugin.updateAllViews() called requestUpdate() (= model.fullUpdate()); every paint recalculates price scales, which calls updateAllViews again -> endless full repaint loop at frame rate, each frame logging per execution and forcing layout (style.top writes followed by getBoundingClientRect reads).
fix: |
  - src/lib/TradePlugin.ts: drop EXECUTION items without x in _getViewData and never fall through in draw(); anchor arrows to the live series bar (findSeriesBarAtTime via dataByIndex); updateAllViews only invalidates cached view data; requestUpdate only from setters; removed per-frame console.log; badge top/display written only on change; badge extents measured only when layout is dirty (ResizeObserver / visibility / items change); setItems prunes badge refs/styles/observers; setHoveredExecutions skips no-op repaints; requestUpdate reset on detach.
  - src/lib/executionMarkers.ts (new): getExecutionBucketTime, isExecutionInDisplayedSession, barTimeToSeconds, indexSeriesBars, buildExecutionMarkers.
  - src/hooks/useTradeManager.ts: executions resolved against series.data() with a stale-series guard (first bar must equal chartData[0]); subscribeDataChanged re-resolves on new bar/setData; per-ticker reduceExitDelay with per-item goneAt; hover uses live bar + shared scale; horz-line applyOptions only on state change; tsc errors fixed.
  - src/components/ChartUnit.tsx: pass timeframe/showEth.
  - src/components/ChartCanvas.tsx: badges in a display:contents wrapper, visibility hidden while !isHydrated.
  - src/components/TradeBadge.tsx: initial display:none until TradePlugin positions it.
oracle_type: specified (exact bar times / coordinates / call counts derived from the chart's bucketing contract and LWC primitive contract); boundary neighbours covered (bucket edge N-1ms/N/N+1ms, NY-midnight 1D edge, RTH 09:30/16:00 edges)
verification:
  red_before_fix: "17 new tests failed on original code (and 2 more ChartCanvas visibility tests re-checked by reverting the fix)"
  revert_check: "ChartCanvas fix reverted -> 2 tests fail; reapplied -> pass"
  suite: "npx vitest run -> 59 files / 230 tests passed (baseline 54/194)"
  stability: "new test files run 5x -> 50/50 each run"
  typecheck: "npx tsc --noEmit -p . -> 14 errors (baseline 19); 0 new; all 5 useTradeManager.ts errors gone"
  manual: "pending human: (a) place a trade after the chart loaded -> arrow on the live candle; (b) symbol with fills older than loaded history -> no horizontal line; (c) switch symbol with an open position -> old badges gone immediately; (d) close a position while other positions update -> badge gone after ~0.5s; (e) DevTools Performance idle chart -> no continuous paints"
  guardrail_verdict: accepted
files_changed:
  - src/lib/TradePlugin.ts
  - src/lib/executionMarkers.ts
  - src/hooks/useTradeManager.ts
  - src/components/ChartUnit.tsx
  - src/components/ChartCanvas.tsx
  - src/components/TradeBadge.tsx
  - tests/unit/TradePlugin.test.ts
  - tests/unit/executionMarkers.test.ts
  - tests/unit/ChartCanvas.badges.test.tsx
  - tests/hooks/useTradeManager.executions.test.ts
  - tests/hooks/useTradeManager.exitDelay.test.ts
  - tests/hooks/useTradeManager.markers.test.ts (updated to new contract)
  - tests/hooks/useTradeManager.stress.test.ts (updated to new contract)
commits: [b6934e1, 7b63a10, 6e4fc2a]

## Other bugs noticed (not fixed - outside my files)

- useChartLifecycle.getBucketTime buckets live 1D candles by UTC day: for ET tickers, ticks after 00:00Z (19:00/20:00 ET) create a new daily candle for the NEXT day. It should use the NY trading date (src/lib/executionMarkers.getExecutionBucketTime implements that rule and could be reused). Also live ticks on RTH-only intraday charts are not session-filtered, so pre/post ticks create candles that REST data would exclude.
- timezones.getSessionType caches the NY offset per UTC day from the FIRST timestamp it sees that day (order-dependent); on DST-change days, bars after the 06:00/07:00Z switch can be classified with the previous offset (1h session error).
- Minor: useChartData's infinite-scroll sort parses 'YYYY-MM-DD HH:MM:SS' with new Date() (local time) instead of the UTC parse used elsewhere; ordering only differs inside a DST fall-back hour.
- Other primitives (SessionShading, VolumeProfile, HorizontalRay, Rectangle, BoundaryLine) should be checked for the same updateAllViews -> requestUpdate loop (owned by another agent).
