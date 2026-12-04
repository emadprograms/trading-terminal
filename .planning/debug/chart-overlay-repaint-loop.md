---
status: awaiting_human_verify
trigger: "Reviewer report: (3) HIGH perf endless 60fps repaint because custom series primitives call _requestUpdate() inside updateAllViews(); (10) VolumeProfile bars drift from prices because cached pixel positions reused after price-axis changes; (suspicious) _getClosestX in HorizontalRay/Rectangle picks nearest bar instead of containing bucket."
created: 2026-12-04T00:00:00Z
updated: 2026-12-04T06:40:00Z
---

## Current Focus

hypothesis: CONFIRMED and fixed - see reasoning_checkpoint / Resolution
next_action: human verification in the real app (browser): idle chart CPU / Performance panel shows no continuous rAF paints once TradePlugin's equivalent fix (other agent) also lands; VP stays aligned while dragging the price axis; a ray drawn on 1m lands on the containing 15m/1D bar.
tdd_phase: green (all four new test files green; tdd_checkpoint below retained for the red record)
bug_class: Bohrbug (deterministic logic in the render loop; reproduces 100% with real LWC in jsdom)

reasoning_checkpoint:
  hypothesis: "(3) Each primitive calls requestUpdate() inside updateAllViews(); LWC 4.2 calls updateAllViews() from inside every light/full paint (price-scale recalc with autoScale, and recalculateAllPanes on pan/zoom), and requestUpdate = model.fullUpdate() schedules a new rAF because _drawPlanned is reset before drawImpl -> one full repaint per frame forever. (10) VolumeProfile caches pixel y/boxHeight keyed only by visible logical range + width, so price-scale changes reuse stale pixels. (suspicious) _getClosestX picks the nearest bar by |dt| although bars are labelled by bucket start, so t in the 2nd half of a bucket (always, for intraday t on 1D bars) maps to the next bar."
  confirming_evidence:
    - "LWC source chain traced line-by-line (Evidence 00:10) and requestUpdate = model._internal_fullUpdate (line 12640)."
    - "Real-LWC jsdom probe: looping primitive 314 updateAllViews/500ms vs 0 after settle for a side-effect-free one; new integration test: 780 calls per plugin over 60 idle frames with current code."
    - "Unit RED: VP POC y stays 191.91 after scale change, expected 215.96; ray/rect x = 65 (bar 6) for t 10 min into bar 5, expected 55; daily: 35 (next day) vs 25."
  falsification_test: "If the integration test still shows non-zero updateAllViews calls / rAF scheduling during idle frames after removing requestUpdate from updateAllViews, the loop has another source (e.g. TradePlugin - owned by another agent, not attached in my test)."
  fix_rationale: "Removing requestUpdate from updateAllViews breaks the paint->invalidate edge of the cycle at its source; setters/attach keep explicit invalidation so state changes still paint. VP caches bin VALUES keyed by (fromIndex,toIndex) + data and projects with priceToCoordinate each render, so pixels can never be stale. _getClosestX picks last bar with time <= t, matching resampling.ts bucket-start labelling."
  blind_spots: "TradePlugin.ts has the same loop (other agent) so the app as a whole will only go idle once both fixes land; real browser paint not measured (jsdom no-op canvas); hit-test/crosshair paths call renderer() more often than updateAllViews (fine: ray/rect/boundary compute from live coords)."
  candidate_causes:
    - "code: requestUpdate in updateAllViews (confirmed)"
    - "config: useChartLifecycle forcing autoScale:true makes every paint hit the recalc path (contributing amplifier, not root cause: pan/zoom recalculateAllPanes also calls updateAllViews without autoscale)"
    - "environment/library: LWC resets _drawPlanned before drawImpl so invalidations during paint schedule a new frame (documented library behaviour, not a bug)"
  and_gate: "no - requestUpdate in updateAllViews alone is sufficient (probe loops with default chart options); autoScale only guarantees it on every paint."

tdd_checkpoint:
  test_file: "tests/unit/chart-primitives.test.ts, tests/unit/VolumeProfilePlugin.test.ts, tests/unit/drawing-time-anchor.test.ts, tests/integration/chart-primitives-repaint.test.ts (split from one file after RED so each fix commit is green on its own)"
  test_name: "'$name repaint contract' > updateAllViews() never calls requestUpdate; 'goes idle: no primitive is updated and no frame is scheduled once initial paints settle'; VolumeProfilePlugin price alignment; anchors off-grid times to the containing bar bucket"
  status: "green (was red - output below)"
  failure_output: |
    expected { shading: 780, vp: 780, ray: 780, rect: 780, boundary: 780 } to deeply equal { all 0 }
    expected "vi.fn()" to not be called at all, but actually been called 5 times (x5 plugins)
    VP: expected 191.914 to be close to 215.957
    Ray/Rect: expected 65 to be 55; daily: expected 35 to be 25
    (unit: 22 failed | 15 passed; integration: 2 failed | 1 passed - the "attach on idle chart" guard passes under the loop by construction)

decisions:
  - "attached() calls requestUpdate once: LWC attachPrimitive does not invalidate (line 4902); reviewer allowed 'and on attach'."
  - "detached() does NOT call requestUpdate (chart may already be removed; cleanup order in useChartPlugins not guaranteed); it resets _requestUpdate to a no-op so late setter calls cannot invalidate a chart the plugin left."
  - "SessionShading.updateAllViews keeps invalidating its pixel cache (only data-change signal LWC gives a primitive) but no longer requests a repaint. Cache remains a per-paint dedupe; value-caching left as follow-up (not needed to stop the loop)."
  - "VP window resize listener kept (harmless; now only drops the value cache)."
  - "TradePlugin.ts, useChart* hooks untouched (other agent's files)."

## Symptoms

expected: Chart only repaints when data/state/viewport changes; volume-profile bars stay aligned with price axis; drawings anchored to the bar bucket containing their time on any timeframe.
actual: (per reviewer) continuous 60fps full repaints on each chart; session-shading cache cleared every frame; VP bars drift after price axis moves while visible range is unchanged; rays/rects shift by one bar on higher timeframes.
errors: none (perf + visual drift)
reproduction: open any chart with SessionShading/VolumeProfile/HorizontalRay/Rectangle/BoundaryLine primitives attached; observe CPU / rAF; drag price axis with VP visible; draw ray on 1m, switch to 15m.
started: since primitives were written with requestUpdate in updateAllViews

## Eliminated

- hypothesis: SessionShading rect width ignores user zoom because timeScale.options().barSpacing is the static configured option
  evidence: TimeScaleApi.options() (LWC line 12790) returns {...clone(options), barSpacing: timeScale._internal_barSpacing()} i.e. the LIVE spacing; probe after setVisibleLogicalRange({0,10}) read options().barSpacing = 70.36 == actual coordinate spacing 70.36.
  timestamp: 2026-12-04T06:05Z

## Evidence

- timestamp: 2026-12-04T00:05Z
  checked: knowledge base (.planning/debug/knowledge-base.md) / MemPalace
  found: no knowledge-base.md exists; no MemPalace available. No known-pattern candidate.
  implication: proceed with open investigation.

- timestamp: 2026-12-04T00:10Z
  checked: node_modules/lightweight-charts/dist/lightweight-charts.development.mjs (v4.2.3)
  found: |
    Call chain per paint: ChartWidget._invalidateHandler schedules rAF (sets _drawPlanned=false BEFORE drawImpl, line ~11509)
    -> _drawImpl -> paint -> PaneWidget._internal_paint(type>Cursor) (line ~10265) -> _internal_recalculatePriceScales (line 10232)
    -> Pane._internal_recalculatePriceScale (autoScale only, line 6374) -> _recalculatePriceScaleImpl -> priceScale._internal_updateAllViews() (line 6424)
    -> PriceScale._internal_updateAllViews forEach dataSource (line 5961) -> Series._internal_updateAllViews (line 4861)
    -> primitives.forEach(wrapper._internal_updateAllViews) (line 4874) -> primitive.updateAllViews() (line 4478).
    requestUpdate passed to attached() = () => model._internal_fullUpdate() (line 12640) -> _invalidate(Full) -> _invalidateHandler -> new rAF.
    Also: pan/zoom paths call recalculateAllPanes -> Pane._internal_recalculate -> updateAllSources -> updateAllViews (non-autoscale path too).
  implication: any primitive calling requestUpdate inside updateAllViews re-arms a Full invalidation from inside paint -> a new rAF is scheduled every frame forever (Full level, so _updateGui/syncGuiWithModel also runs each frame).

- timestamp: 2026-12-04T00:12Z
  checked: src/lib/{SessionShading,VolumeProfilePlugin,HorizontalRayPlugin,RectanglePlugin,BoundaryLinePlugin}.ts
  found: all five call this._requestUpdate() inside updateAllViews() (SessionShading also nulls _cache there). useChartLifecycle forces priceScale('right').applyOptions({autoScale:true}) on every data update.
  implication: matches reviewer claim (3).

- timestamp: 2026-12-04T00:15Z
  checked: LWC top canvas painting + hit-test (lines 9345, 4777, 10290)
  found: primitive pane views with zOrder 'top' (HorizontalRay) are drawn on the top canvas, which is repainted on every Cursor-level invalidation (crosshair move); hitTestPaneView calls renderer() for 'normal' views on mouse move.
  implication: renderer()-time computations (rays, boundary) must be cheap/fresh; they are recomputed from live coordinates each call, so updateAllViews has nothing to invalidate for those plugins.

- timestamp: 2026-12-04T00:18Z
  checked: VolumeProfilePlugin._getViewData cache key (lines 180-186)
  found: cache key = visible logical range (+-0.5) + width; cached value contains pixel y (priceToCoordinate) and boxHeight. Price-scale changes (autoscale after new high, user dragging price axis) do not change the key.
  implication: confirms reviewer (10): stale pixel y reused after price axis moves. Previously masked/partly masked by... nothing - the loop did not clear the VP cache (only _invalidateCache from setters/resize resets it).

- timestamp: 2026-12-04T00:20Z
  checked: src/lib/resampling.ts bucket labeling + _getClosestX in HorizontalRay/Rectangle
  found: bars labeled by bucket START (floor(ts / dur) * dur; 1D = 00:00 UTC). _getClosestX picks min |t - barTime| between neighbours, so any t in the second half of a bucket maps to the NEXT bar. For 1D bars and US-session times (>=13:30 UTC > 12:00) it always picks the next day.
  implication: confirms the suspicious item; fix = last bar with time <= t (containing bucket).

- timestamp: 2026-12-04T00:22Z
  checked: LWC TimeScale._setBarSpacing (line 7129) vs timeScale.options().barSpacing
  found: user zoom updates TimeScale._barSpacing only; options.barSpacing keeps the configured value. SessionShading uses options().barSpacing for rect widths.
  implication: (later REFUTED - see Eliminated) suspected shading width ignores zoom.

- timestamp: 2026-12-04T06:05Z
  checked: headless probe with REAL lightweight-charts 4.2.3 in vitest/jsdom (stub 2D context Proxy), tests/unit/zz-probe-lwc-loop.test.ts (temporary)
  found: |
    primitive whose updateAllViews calls requestUpdate: 314 updateAllViews calls in 500ms, never settles.
    primitive whose updateAllViews is side-effect free: 8 calls while initial paints settle, then 0 calls in the next 500ms.
  implication: CONFIRMED (3) end-to-end against real LWC: requestUpdate inside updateAllViews = self-sustaining repaint loop; removing it lets the chart go idle. Also proves a real-LWC regression test is feasible in jsdom.

- timestamp: 2026-12-04T06:08Z
  checked: LWC Series._internal_attachPrimitive (line 4902) / detach (4905)
  found: attach/detach only push/filter the wrapper list; no invalidation is requested.
  implication: once the loop is gone, a primitive attached after the last paint would not draw until something else repaints -> attached() must call requestUpdate() once (reviewer: "and on attach"). detached() must NOT call it (chart may already be removed; useChartPlugins cleanup order is not guaranteed) - reset _requestUpdate to a no-op instead so late setter calls on a detached plugin cannot invalidate a foreign/destroyed model.

- timestamp: 2026-12-04T06:30Z
  checked: GREEN + revert-and-reconfirm per fix (patches saved to scratchpad, files reverted with git checkout, tests re-run, patch re-applied)
  found: |
    loop fix: reverted -> 17 failed (integration: 780 updateAllViews calls per plugin in 60 idle frames); reapplied -> 25/25 pass.
    VP fix: reverted -> 're-projects bins to pixels...' fails; reapplied -> 5/5 pass.
    anchor fix: reverted -> 10/16 fail; reapplied -> 16/16 pass.
  implication: each change is what fixes its symptom.

- timestamp: 2026-12-04T06:38Z
  checked: full gates
  found: npx vitest run -> 58 files / 240 tests passed (baseline 54/194 + 4 new files / 46 new tests). npx tsc --noEmit -p . -> 19 errors, byte-identical to baseline list (none in src/lib). New tests stable 5/5 consecutive runs.
  implication: no regressions.

## Resolution

root_cause: "(3) SessionShading, VolumeProfile, HorizontalRay, Rectangle and BoundaryLine primitives called requestUpdate() (= LWC model.fullUpdate) inside updateAllViews(), which LWC 4.2 invokes from inside every light/full paint; each paint therefore scheduled the next full paint -> endless 60fps repaint per chart (and SessionShading's cache was discarded every frame); (10) VolumeProfilePlugin cached PIXEL positions keyed only by visible logical range + width, so price-scale changes reused stale pixels; (suspicious, confirmed) _getClosestX chose the nearest bar although bars are labelled by bucket start, shifting off-grid drawings one bar right (always one day right on 1D)."
fix: |
  8b2b7ae: updateAllViews() only invalidates view caches (SessionShading clears its pixel cache; others are no-ops); requestUpdate() from setters (setConfig now calls it directly) and once in attached(); detached() resets requestUpdate to a no-op.
  c9c15b2: VP caches the price-space profile (min/max, bin size, volumes, POC) keyed by visible bar indices, dropped on setData/setEnabled/resize; pixel projection (priceToCoordinate, width) done on every render.
  17bc889: _getClosestX -> binary search for last bar with time <= t (containing bucket); t < first bar -> off-screen left (was <=).
oracle_type: "specified (exact expected x / pixel y derived from the mock scale; requestUpdate call counts) + derived (real LWC render loop must go idle)"
verification:
  target_test: { result: pass }
  mutation_check: { result: skipped, reason_if_skipped: "Stryker not installed (node_modules/@stryker-mutator absent); substituted manual mutation via revert-and-reconfirm: re-adding requestUpdate to updateAllViews, removing it from attached(), not resetting it in detached(), restoring pixel caching, restoring nearest-bar selection were each killed by the driving tests", mutant_killed: "manual: yes" }
  no_op_deletion: { result: pass, deletion_justified_by_rca: true, note: "removing requestUpdate() from updateAllViews is a deletion justified by the RCA (it is the cycle edge); each commit also adds behaviour (attach invalidation, detach reset, value cache + per-render projection, containing-bucket search)" }
  adjacent_tests: { result: pass, suites_run: ["full vitest suite 58 files / 240 tests", "tests/performance/{cache,slicing,shading,render}.perf.test.ts (SessionShading cache contracts)"] }
  revert_and_reconfirm: { result: pass, bug_returned_on_revert: true, fixed_on_reapply: true }
  guardrail_verdict: accepted
files_changed:
  - src/lib/SessionShading.ts
  - src/lib/VolumeProfilePlugin.ts
  - src/lib/HorizontalRayPlugin.ts
  - src/lib/RectanglePlugin.ts
  - src/lib/BoundaryLinePlugin.ts
  - tests/helpers/primitive-env.ts (new)
  - tests/unit/chart-primitives.test.ts (new)
  - tests/unit/VolumeProfilePlugin.test.ts (new)
  - tests/unit/drawing-time-anchor.test.ts (new)
  - tests/integration/chart-primitives-repaint.test.ts (new)

## Other issues noticed (not fixed, outside scope or follow-up)

- TradePlugin.ts has the same requestUpdate-in-updateAllViews loop (owned by another agent). Until it lands, the app chart will still loop (any one primitive is enough).
- HorizontalRay/Rectangle _getClosestX call series.data() (LWC allocates a full copy of all bars, O(n)) for every off-grid endpoint on every renderer() call. HorizontalRay is zOrder 'top' -> drawn on the top canvas, which LWC repaints on every crosshair move. With many rays and long histories this is O(n) work per mouse move. Follow-up: cache bar times via series.subscribeDataChanged, or anchor via dataByIndex.
- SessionShading also calls series.data() (O(n) copy) on each cache miss, and its pixel cache can only dedupe within one paint because updateAllViews (the only data-changed signal) must invalidate it. Follow-up: memoize session type per bar time and iterate visible indices with series.dataByIndex.
- SessionShading cache check uses a +-0.5 logical-range tolerance; harmless today because updateAllViews clears the cache before every light/full paint, but it would reuse stale x positions during sub-bar pans if that invalidation were ever removed.
- VolumeProfilePlugin's window 'resize' listener is now redundant (pixels are recomputed every render, and LWC repaints on resize); kept because it is harmless.
- useChartInit reads timeScale().options().barSpacing; that IS live in LWC 4.2 (TimeScaleApi.options overrides barSpacing), so not a bug (see Eliminated).
