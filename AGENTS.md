# Architecture rules

- Astra BTC analysis is admin-only and advisory: the manual card is user-triggered, and automatic per-window calls (astraAuto.server.ts, 1-minute cron, astra_* tables) run only while astra_settings.auto_enabled is true (default off) and claim a unique window row before each paid OpenAI call. Astra output never enters odds, Model, Study, or order paths, with one approved exception: the 5m bot's Astra coach, so provider latency and cost cannot touch trading.
- The 5m bot's Astra coach (poly5mBot/coach*.ts, p5_astra_coach) runs Astra outside the bot tick (daily via the Astra cron, or the admin's button), claims a unique run row before the paid call, and activates only skip rules that pass the pure validateRules check on trades Astra never saw; the tick only reads the active rules behind p5_settings.astra_coach, so Astra can never delay or add an entry, only skip one.
- Our-odds-vs-venue scoring lives in the pure oddsEdge helper and reads both saved lines on the venue's sample times; the 15m recorder saves Kalshi's mid in market_points beside our line. It is comparison data for display and Astra context only, so it can never move odds or orders.

- 5m paper summary statistics paginate narrow settled-position reads independently of the recent 50-row trade log; slower summary refresh keeps full-history totals from delaying odds or trading.

- Paper Desk's read-only volume display subscribes to Crypto's existing query keys and uses a dedicated presentation component; keep it separate from trading decisions to avoid changing live orders.
- Display strike and window volume use independent shared queries through useBtcEssentialFeeds; one upstream must not block the other, and strike data is confined to its own market window.
- The Quad-Confirmation paper engine (quadBot, qc_* tables) is paper-only and isolated from live trading code; it never places real orders, so experiments cannot change live orders.
- C's opposite leg uses the entry dollar budget through a pure sizing helper; its legacy locked flag means hedge completed, not guaranteed profit, because equal-dollar legs can have unequal contracts.
- C settlement and its displayed P&L share a pure helper: winning contracts minus both recorded leg costs (including any recorded fees); preserve historical fills rather than resizing old trades to current budgets.
- Quad paper P&L charts reuse the panel's positions query and aggregate settled results at 15-minute window closes in a pure presentation helper; this avoids extra polling and changes to trading logic.
- Quad paper settlement falls back from the window's logged outcome to strike/close from 1m candles when spot ticks or prediction rows are missing; spot ticks are pruned within ~25 minutes, so tick-only settlement stalls.

- Crypto lower-page cleanup is presentation-only: preserve shared hooks, market query fields, manual sizing defaults and order confirmation even when research panels are unmounted, because upper trading controls depend on them.
- Live odds chart ending-dot labels use the last plotted sample; hovered historical odds appear separately so historical numbers cannot mislabel live endpoints.
- The odds chart Area badge uses a pure expirationWeightedArea presentation helper with the displayed window's fixed expiry; never feed this display metric into odds or trading, to keep signal behavior unchanged.
- The live odds chart is also recorded server-side (liveOddsRecorder.server.ts, 10s cron) by calling the pure computeStrikeOdds core; never fork the odds math for the server, so the chart and the recorder can't drift apart.
- Quad B is an own-odds speed hedge (no whale): decisions live in the pure bReversal helper, the opposite leg is contract-matched, and a reversal lock fires only when both legs plus fees cost less than the payout, so a "lock" is truly guaranteed.
- The 5m Polymarket paper bot (poly5mBot, p5_* tables) is paper-only and isolated; rules/learning live in pure helpers and the server reuses computeStrikeOdds, so it can't drift from the 5m tab or touch live orders.
- The 5m odds chart saves its own past windows (live_odds_windows_5m) from the browser, separate from 15m's table, and takes results from the 5m bot's settled window first; display-only so 15m history and trading stay untouched.
- The 5m bot's real-money path lives only in poly5mBot/live.server.ts behind p5_settings.live_enabled (default off), claims a unique per-window row before sending any Polymarket US order, and sends DOWN prices as 1 − side price; this prevents duplicate or mispriced real orders.
- 5m-only odds tuning (12s velocity, 60s late fade, 5m volume in/out fake-move filter) is gated on windowSec < 900 or 5m-only context fields; 15m output must stay byte-identical.

- Paper Desk redraws on every price frame: panels that don't take the price are wrapped with memo in paper-desk.tsx, the ledger is its own memoized component, and long lists (past windows, all-time stats) are built outside the per-frame path; otherwise the page pegs the browser.
- Astra's per-window call rebuilds the Paper Desk top card server-side (deskCard in astraAuto.server.ts) by calling the pure computeStrikeOdds core plus saved volume rows, inside the Astra cron only; read-only input, so the card and Astra see the same numbers and nothing reaches odds or orders.
