# Crypto Futures Scanner

A live order-block and market-structure dashboard for **Binance USDT-M perpetual futures**. It runs entirely in your browser on public Binance data: no API keys, no account, no backend, no build step, and it **never places trades**.

**Live:** https://abvivek.github.io/crypto-scanner/

> Educational tool only, not financial advice. Futures with leverage can lose your whole margin quickly.

## Features

| Tab | What it does |
|---|---|
| **Scanner** | Live order-block setups across the top 50 USDT perpetuals (`5m` / `15m` / `1h`), long and short, with a **✓ Tradeable** filter (`OK` + BTC trend + `>= 0.4%` stop). |
| **Signals** | Fresh entries with entry, stop, target and R:R, exit warnings (pin-bar reversals), a tradeable-only alert gate, and optional browser-side Discord / Telegram webhooks (credentials stay in memory for the current page session). |
| **📊 Coin report** | A full live report for any coin. It covers money flow (taker buy/sell, the trade tape, open interest, funding and the long/short ratio), liquidity (depth bands, walls, spread and estimated stop clusters), structure per timeframe, RSI, VWAP, the 50-day SMA and pivots. It ends with a bias score and verdict, nearest support and resistance, setup checks and replay statistics for the selected chart timeframe, charts, and performance and correlation vs BTC. |
| **🧪 Demo** | Paper-trade any signal or coin and watch it live. Supports custom starting balance, optional 50% partial take-profit at +2R (moves stop to BE), editable open stops, simulated liquidation and funding, Long/Short/source breakdown, equity curve and CSV export. Trades are saved in your browser and caught up from closed 1m candles when you reopen the page. Execution rates are frozen at entry; funding uses the quantity held at each funding time. Unavailable funding is marked pending and retried. |
| **⏱ Time Machine** | Replays a setup on past candles with optional entry filters (**Delta confirm**, **EMA 20/50 align**, **Min stop %**) and runs a Monte Carlo of possible outcomes. |
| **Risk** | Position sizing for a small futures account. It covers leverage (5x default, 20x cap), isolated or cross margin, margin required, an estimated liquidation price, funding, and taker vs limit-maker fee modes. It validates price direction, includes estimated entry and stop costs in sizing, and blocks trades whose stop sits beyond liquidation or too close to it. Missing exchange filters or BTC trend data are unverified, never Tradeable. |
| **Liquidations** | A live liquidation feed from the Binance futures stream. |
| **Backtest** | Historical results of the order-block rules after fees. |
| **How it works** | An explanation of the method and the limits. |

Futures is the default market mode. Spot is optional under **Risk → Market mode**. Use the header timezone toggle (**IST / UTC / Local**) to switch display times across charts, logs, and tables.

## Coin Report on mobile

Choose **Scalping** (1m, 5m, 15m), **Intraday** (5m, 15m, 1h, 4h) or **Swing** (1h, 4h, 1d). Each preset sets the chart to its shortest interval, highlights the corresponding trends and shows open interest change over 15 minutes, 1 hour or 4 hours respectively. All six chart intervals remain available. The browser remembers the mode and selected interval.

- **Expand** keeps the chart, timeframe and zoom in view. **Fit** returns to the latest candles.
- **Watch levels** pins the nearest support and resistance when tapped. Each fires once on a matching aggregate trade while the report is open. Switching coins or leaving the tab ends the watch. Alerts use the existing sound and browser notification settings. A disconnected feed may miss crossings.
- Relative volume compares the latest completed candle with the previous 20. A sweep breaks their high or low and closes back across that level. CVD divergence checks for a 20-bar closing extreme without a matching cumulative taker delta extreme.
- The activity panel shows observed aggregate trades, the remaining part of three-candle gaps and an estimated volume profile over up to 100 closed bars. A large trade does not identify a particular participant.
- Setup checks are descriptive. Daily setups omit higher-timeframe alignment. Replay uses closed candles, the configured target, fees and slippage. It excludes funding and the additional checklist filters. Each direction is simulated independently with no overlapping trades. Drawdown is measured in units of initial price risk (R).

## Project structure

Zero-build native ES modules compatible with GitHub Pages:

- [index.html](index.html) — HTML shell and layout
- [css/app.css](css/app.css) — Theme variables and responsive styles
- [lib/lightweight-charts.js](lib/lightweight-charts.js) — TradingView Lightweight Charts v4.2.3
- [js/ob.js](js/ob.js) — Pure order-block detection, signal evaluation, and scoring engine
- [js/state.js](js/state.js) — App state, settings persistence (`localStorage`), timezone & formatting helpers
- [js/net.js](js/net.js) — Binance REST/WebSocket clients, dual market/book streams, symbol & filter loaders
- [js/risk.js](js/risk.js) — Position sizing, liquidation estimation, maker/taker cost model, Risk tab UI
- [js/detail.js](js/detail.js) — Coin detail modal, chart overlays, order-book depth & futures positioning
- [js/scanner.js](js/scanner.js) — Live universe recomputation, scanner DOM diffing, signals log, liquidations & backtest views
- [js/tm.js](js/tm.js) — Time Machine historical replay, Monte Carlo simulation, and SVG charts
- [js/report.js](js/report.js) — Multi-timeframe Coin Report indicators, analysis, and charts
- [js/report-insights.js](js/report-insights.js) — Candle, volume, positioning and alert calculations
- [js/report-panel.js](js/report-panel.js) — Mode controls, activity, setup checks and replay summaries
- [js/demo.js](js/demo.js) — Paper-trading engine, live tracking, 1m candle & funding catch-up, CSV export
- [js/main.js](js/main.js) — Event wiring, tab routing, timers, and boot sequence
- [js/bt-data.js](js/bt-data.js) — Embedded 30-day backtest snapshot (`BT` / `BTF`)
- [tests/](tests/) — Node unit tests (`node:test`)

## Data sources

- Binance futures REST (`fapi.binance.com`) and WebSocket (`fstream.binance.com`)
- Binance spot REST and WebSocket (only in spot mode)

Everything is fetched straight from your browser. Nothing is stored on a server.

## Honest limits

- **Liquidation prices are estimates.** Binance's exact maintenance-margin tiers need an API key, so the real liquidation can come sooner.
- **Backtests:** on 1h and 5m, order-block entries lost money after fees, and 4h was roughly breakeven. Treat signals as ideas to check, not trades to copy. Use the Demo tab first.
- **Webhook credentials:** re-enter Discord webhook URLs and Telegram tokens after a reload; previously saved webhook credentials are removed from localStorage.
- **Demo fills are estimates.** Historical OHLC does not reveal exact intrabar order; ambiguous partial candles use their close only. Stops crossed by a gap use the first observed price. Existing open trades created before fee snapshots/partial timestamps became available cannot recover those historical values; their current fees are snapshotted on upgrade.
- **Demo trades live in one browser.** Clearing site data or switching devices loses them. Export CSV to keep a copy.
- **Mobile:** iOS Safari pauses background tabs, so demo trades update when you reopen the page.

## Run locally & test

Serve over HTTP (ES modules require an HTTP server rather than `file://`):

```bash
git clone https://github.com/abvivek/crypto-scanner.git
cd crypto-scanner
python3 -m http.server 8000   # then open http://localhost:8000
```

Run the unit tests (Node 20+):

```bash
npm test
```

## Disclaimer

This is not investment advice. Crypto futures are high risk. Only trade money you can afford to lose.
