---
status: awaiting_human_verify
trigger: "HIGH: getTzForTicker treats any epic without USD or / (apart from a short list) as a US equity, so EURGBP, GBPJPY, DE40, UK100, GOLD, OIL_CRUDE get US session filtering and live candles / fill markers disappear outside US hours. Classify from real instrument data with a 24h/UTC safe default. Also: OrderHistory prints negative realized P&L without a minus sign and hard-codes $; TradeBadge hard-codes USD and 2 decimals for P&L."
created: 2026-12-04T16:10:00Z
updated: 2026-12-04T17:10:00Z
---

## Current Focus

hypothesis: CONFIRMED and fixed (see Resolution).
test: full gates plus revert-and-reconfirm.
expecting: done; only a check against a real demo account remains.
next_action: wait for human verification (AAPL/SPY/QQQ still show US sessions; GOLD/DE40/EURGBP show 24h; P&L currency labels).
bug_class: Bohrbug (deterministic)
tdd_note: the caller asked not to block, so RED is recorded here instead of returning a TDD checkpoint.

reasoning_checkpoint:
  hypothesis: "getTzForTicker infers 'US equity' from epic spelling, so any epic without USD or / gets US session rules; the displayed P&L strings are built with Math.abs plus a one-sided sign and literal currencies."
  confirming_evidence:
    - "RED: EURGBP, GBPJPY, DE40, UK100, GOLD, OIL_CRUDE, US100, J225 all return America/New_York; their 20:30Z live ticks are dropped from RTH charts"
    - "RED: OrderHistory renders a -24.383 loss as $24.38; TradeBadge renders USD for GBP, JPY and CHF instruments"
    - "Capital.com docs: marketDetails[].instrument has type, currency, openingHours{mon..sun, zone: UTC}; the app already requested this payload but kept only decimalPlacesFactor"
  falsification_test: "the new tests still failing after classification is driven by the payload, or any of them passing with the fix reverted"
  fix_rationale: "replaces the spelling rule with positive identification from broker data (unknown means 24h/UTC) and makes every cached or memoised decision depend on that classification, so late arrival re-filters"
  blind_spots: "no real broker: type values for ETFs, openingHours of US shares (extended hours, DST) and zone are taken from public docs, not observed; e2e specs not run"
  candidate_causes:
    - "code: spelling heuristic; session tags baked at fetch time; SessionShading using the literal 'AAPL' as a stand-in for US"
    - "data: broker classification fields were fetched but discarded"
  and_gate: "yes for the user-visible symptom: the heuristic AND the recently added filtering/New York bucketing together make candles and markers disappear; fixing the classifier covers both"

## Symptoms

expected: |
  1. US session filtering (RTH-only live ticks, hidden non-RTH execution markers, New York 1D bucketing, ET axis labels) applies only to instruments positively identified as US shares/ETFs from broker data. Unknown means nothing filtered (UTC, 24h). Classification arriving after first render re-filters. AAPL, SPY, QQQ keep current behaviour.
  2. Realized P&L shows its sign; currency is the account currency where the figure is in account currency, otherwise the instrument currency, or no label if unknown.
actual: |
  1. EURGBP, GBPJPY, DE40, UK100, GOLD, OIL_CRUDE and similar get US session filtering; live candles and fill markers disappear outside US hours.
  2. OrderHistory shows a loss without a minus sign and always "$"; TradeBadge always "USD" with 2 decimals.
errors: none (silent wrong behaviour).
reproduction: code review; reproduced by failing tests.
started: heuristic since introduction; user-visible since the recent live-tick / marker filtering and New York 1D bucketing fixes.

## Eliminated

## Evidence

- timestamp: 2026-12-04T16:10:00Z
  checked: baseline gates at 8f86081
  found: vitest 105 files / 934 tests green; tsc 6 errors (market.test.ts x4, useTradeStore.test.ts x2)
  implication: baseline to hold.

- timestamp: 2026-12-04T16:11:00Z
  checked: src/lib/timezones.ts and all callers
  found: getTzForTicker returned America/New_York for anything not matching USD, slash, a 10-item crypto list or a ^ = / prefix. Callers - live-bars.getBucketTime and isRthTick, executionMarkers (via getSessionType), useChartData 1D stitching, sync-coordinator companion 30min fetch and bridge, useChartLifecycle axis formatters and shading config, data-adapter session tags, useChartInit (unused import). SessionShading called getSessionType(t, 'AAPL') as a stand-in for "ET".
  implication: one wrong rule fed every session decision; tags and the shading proxy had to change with it.

- timestamp: 2026-12-04T16:20:00Z
  checked: public Capital.com API docs (open-api.capital.com), page downloaded to scratch; no broker call
  found: |
    GET /markets?epics= returns marketDetails[].instrument {epic, type, currency, openingHours {mon..sun: ["HH:MM - HH:MM"], zone: "UTC"}, ...}.
    Documented type categories: SHARES, CURRENCIES, INDICES, CRYPTOCURRENCIES, COMMODITIES (no separate ETF category).
    GET /markets?searchTerm= returns instrumentType but no currency. instrument.country is empty in the one sample that has it.
  implication: US share/ETF = type SHARES (ETF accepted too) AND currency USD, vetoed when readable UTC hours show the market closed during the US regular session (USD-quoted London/Asian listings). country is not usable.

- timestamp: 2026-12-04T16:21:00Z
  checked: origin of the P&L figures in OrderHistory (utils/nettingEngine.ts) and TradeBadge
  found: both are price difference x size computed locally from executions / quotes; nothing broker-converted
  implication: they are in the instrument's currency. The account currency applies to neither (AccountHeader already uses it for broker figures).

- timestamp: 2026-12-04T16:30:00Z
  checked: RED runs on unmodified code
  found: |
    tests/unit/instrumentSessions.test.ts, tests/unit/hooks/useChartData.classification.test.tsx,
    tests/hooks/useChartLifecycle.classification.test.ts, tests/hooks/useTradeManager.classification.test.ts: 23 failing.
    tests/unit/pnlDisplay.test.tsx: 7 failing (expected '-24.38', received '$24.38'; expected '-5.00 GBP', received '-5.00 USD').
  implication: both defects reproduced.

## Decisions

- Unknown or failed classification means UTC / 24h, including for real US stocks until their details arrive.
- US equity = type SHARES or ETF, currency USD, and opening hours that do not contradict a US listing (open at 15:00 and 19:30 UTC on some weekday, only judged when zone is UTC).
- Bar `session` tags are now by the New York clock alone; whether to filter is decided at view time.
- Late classification: intraday live bars are re-split into RTH/all; a daily live bar is dropped (dated under the old rule) and rebuilt from REST and later ticks; the viewport returns to real time.
- Failed market-details requests retry after 2s, 5s, 15s.
- P&L in OrderHistory and TradeBadge is in instrument currency; no label while unknown; currency's own decimals, widened only so a non-zero result is not shown as zero.

## Resolution

root_cause: "getTzForTicker classified instruments by epic spelling with US equity as the default, discarding the broker's type/currency/opening-hours data; session tags were baked from it at fetch time. P&L strings were built with Math.abs plus a plus-only sign and literal '$' / 'USD' with toFixed(2)."
fix: |
  New lib/instrumentClass.ts (isUsEquity) and store/useInstrumentDetailsStore.ts; marketApi.fetchMarketDetails keeps type, currency, openingHours; getTzForTicker reads the classification and defaults to UTC.
  useChartData, useChartLifecycle, useTradeManager depend on useTickerTz; syncCoordinator.ensureIntradayCompanion covers late classification; reclassifyLiveBars; SessionShading uses getUsSessionType; useInstrumentStore retries.
  formatPnl in lib/accountMetrics.ts used by OrderHistory and TradeBadge with the instrument currency.
verification:
  target_test: { result: pass }
  mutation_check: { result: pass, reason_if_skipped: "Stryker not configured; six hand-seeded mutants instead (retry, companion dedupe, live-bar reclassification, marker memo dependency, chart data memo dependency, shading), all killed" }
  no_op_deletion: { result: pass, deletion_justified_by_rca: true }
  adjacent_tests: { result: pass, suites_run: ["full vitest run: 110 files / 971 tests, no unhandled errors", "tsc: 6 errors, same as baseline"] }
  revert_and_reconfirm: { result: pass, bug_returned_on_revert: true, fixed_on_reapply: true }
  guardrail_verdict: accepted
  test_changes: "existing tests that relied on AAPL/MSFT/ZZC5 being US by spelling now seed their market details (tests/helpers/instruments.ts); two e2e specs adjusted for the P&L text, not run"
files_changed:
  - src/lib/instrumentClass.ts
  - src/store/useInstrumentDetailsStore.ts
  - src/store/useInstrumentStore.ts
  - src/services/market.ts
  - src/lib/timezones.ts
  - src/lib/data-adapter.ts
  - src/lib/db.ts
  - src/lib/live-bars.ts
  - src/lib/sync-coordinator.ts
  - src/lib/SessionShading.ts
  - src/lib/accountMetrics.ts
  - src/hooks/useTickerTz.ts
  - src/hooks/useInstrumentCurrency.ts
  - src/hooks/usePricePrecision.ts
  - src/hooks/useChartData.ts
  - src/hooks/useChartLifecycle.ts
  - src/hooks/useTradeManager.ts
  - src/hooks/chart/useChartInit.ts
  - src/components/OrderHistory.tsx
  - src/components/TradeBadge.tsx
  - src/types/index.ts

## Noticed, not fixed

- OrderHistory only calls syncFromExecutions when executions is non-empty, and nothing else clears useNettingStore: after executions are reset (logout, account or environment switch) the previous account's history stays listed.
- The ETH toggle is still offered for instruments without US sessions, where it now does nothing.
- useChartData and data-adapter log candle arrays on every recompute/transform.
- Unverified: resampleData('1D') re-dates broker DAY bars by UTC date; if the broker stamps FX/commodity days at 21:00/22:00 the previous evening, live 1D bucketing would not line up.
