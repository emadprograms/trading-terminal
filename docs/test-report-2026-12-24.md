# Test report, 24 December 2026

The 12 upgrades on `main` at `d96deba`, tested on the DEMO account with live Capital.com prices.

- The server refused LIVE throughout (`liveTradingAllowed: false`), and the app showed DEMO before every order round.
- Orders were BTCUSD, size 0.0001 (the smallest). The account owner placed and closed them; Claude checked the results.
- The app ran on port 3002 with a temporary setup folder, so the real setup was not touched.
- No code was changed during the test. The faults were fixed afterwards; see "Fixes".

## Results

| # | Item | Result | What was seen |
|---|---|---|---|
| 1 | Pull, install, checks | Pass | 12 commits pulled. `npm ci`, type check and build passed. 2,733 of 2,733 tests passed. |
| 2 | Start and open | Pass | DEMO shown. No positions or orders were open at the start. |
| 3 | Price feed warning | Pass | In offline mode the red "Prices stopped" strip appeared after 3.2 s and went away 0.8 s after reconnecting. |
| 4 | Daily loss limit | Pass | Old value: empty. At $1 a new buy was refused with a clear message, and Alt+Shift+F still closed the open position. With the limit cleared, a sell order went through. The day's earlier losses (-$13.10) had already passed $1, so no extra losing trade was needed to trigger it. |
| 5 | Flatten everything | Pass | Alt+Shift+F closed the position and left the limit (40,000) and stop (56,000). Alt+Shift+X closed the position and cancelled both. Both results were the same after a reload. |
| 6 | Market hours | Pass, display fault A | 24 December: pre-market and regular hours say "closes early at 1 PM New York time", post-market starts at 1 PM. 25 December: "Market closed: Christmas Day". Overnight shows as "Overnight". Pre-market was seen live; the other times were checked by setting the page's clock. |
| 7 | Journal | Pass | 5 trades, total -$13.13, win rate 0% (0 of 5), average loss -$2.63, average R -0.26. A note survived a reload. The CSV had the right rows and the note. No winning trade was made, so "Average win" was only seen empty. |
| 8 | VWAP and ATR | Pass, text fault B | Both drew, stayed on after a reload and switched off. With a 5m ATR of 108.25 and a 50.00 spread, the stop was 212.38 at 1.5x and 374.75 at 3x, both exact. |
| 9 | Crypto risk sizing | Pass | Old value: Fixed shares, no dollar risk set. $50 gave 0.1724 BTC with a risk of $50.00; $100 gave 0.3447. Sizes follow the 0.0001 minimum, and a risk too small for it is refused. |
| 10 | Shared setup | Pass | A setting and a line made in Chrome appeared in a second browser, and so did undoing them. A backup was written. Neither file holds a login, key or token. They do hold the DEMO account number, as a label on journal entries. |
| 11 | Alerts with the page closed | Partly fails, fault C | An alert 99 s after the page closed was sent to the Mac without an error. One 7 s after closing was never shown on the Mac. Still to confirm by the owner: that the notification was seen, and phone alerts. |
| 12 | GitHub Actions | Pass | The latest run on `main` passed at the same commit: type check, tests and build. |
| 13 | Store split and README | Pass, one part not tested | Buying, selling and moving a stop worked. Alt+B correctly left the stop alone on a losing trade; moving it on a winning trade was skipped. The README's start steps match, including that with `TAILNET_HOST` set the app answers on the Tailscale name and not on `127.0.0.1`. |

## Faults found (in `d96deba`)

**A. The market hours text is cut off in a narrow window.** The start of the text runs off the left edge.
1. On a day that closes early, make the window about 1,120 px wide.
2. Hover the dot by the clock. It reads "...arket, closes early at 1 PM New York time".

Where: `.market-session-label` in `src/index.css`.

**B. The order panel names the wrong rule for an ATR stop.** The distance is right; only the text is wrong.
1. Set Settings > Orders > Stop loss sized from to ATR (14).
2. Look under "Stop loss (points)" in the order panel. It still says "Auto 0.5%" and "auto 0.5% + spread".

Where: `src/components/OrderPanel.tsx`, lines 206 and 213.

**C. An alert in the first 90 seconds after the page closes is not shown on the Mac.** It is marked as fired, so it does not come back.
1. Set a BTC alert a few points from the price and close the page.
2. Let it fire within 90 seconds. The server log shows it, but no Mac notification is sent.

Where: `PAGE_OPEN_MS` in `scripts/open-pages.ts`, used in `scripts/alert-service.ts`.

**D. The TP and SL labels cover the gear icon again with a long size.**
1. Show two charts in a window about 1,120 px wide, with BTCUSD on one.
2. Set the size to 0.0001 and look at the chart's header.

**E. No warning for a limit price on the wrong side.**
1. With BTC near 48,000, choose Limit and Buy and type 400000.
2. The panel shows no warning and the Buy button stays active.

## Fixes, same day

All 2,750 tests, the type check and the build pass.

| Fault | Now | Checked |
|---|---|---|
| A. Hours text cut off | It opens to the right of the dot, over the clock, where there is room for all of it | In the app, same window width |
| B. ATR stop text | Says "auto 1.5x ATR + spread 50.00" | In the app |
| C. Alerts after closing | The page tells the server when it closes, so the Mac shows alerts at once. After a browser crash it can still take up to 90 seconds | Alerts 2 s after leaving the page, and 30 s after closing a Chrome tab, were sent to the Mac |
| D. Labels over the gear | A long size makes the header shorten sooner. No overlap down to 380 px with BTC prices (391 px with SL and TP both off) | Measured, and in the app |
| E. Limit price | A limit or stop price on the wrong side of the market is refused, with the reason | In the app: 400000 refused, 40000 allowed |

**Added: automatic breakeven** (Settings > Orders, off by default). Once a trade is up a set number of times the risk of its first stop (1 to start with), the stop moves to the entry price, once per trade. It works on DEMO and LIVE while the terminal is open. Tested with a simulated broker only, not with a real DEMO trade.

## State at the end

- No positions or orders are open on DEMO, and margin is $0.00. The two BTC test trades cost about $0.03.
- The real setup folder (`~/.trading-terminal`) does not exist yet. The first browser to open the updated terminal creates it from its own settings.
