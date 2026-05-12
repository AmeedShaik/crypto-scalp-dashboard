# Crypto Scalp Dashboard

Live **Multi-Timeframe RSI Confluence** scalping dashboard for crypto, powered by the free Binance public API.

**100% client-side.** No API keys. No backend. Just open `index.html` in a browser.

## Live Demo

Once GitHub Pages is enabled for this repo, it will be live at:
**https://ameedshaik.github.io/crypto-scalp-dashboard/**

## Features

- **Live price feed** via Binance WebSocket streams
- **5-timeframe RSI matrix**: 1m, 5m, 15m, 1h, 4h
- **Confluence-based entry signals** (LONG / SHORT / WAIT) with 3-tier conviction ranking
- **ATR-based trade levels**: entry, stop-loss (2.5× ATR), take-profit (1× ATR)
- **Exit monitor** using 1H EMA20 ± ATR buffer
- **24h price change + volume** in header
- **Recent 1m candle strip** (real candles, not simulated)
- **Session tracker** (London / NY / Overlap / Asian — UTC)
- **Signal log** with timestamps
- **Auto-failover** between `api.binance.com` and `data-api.binance.vision` (geo-open mirror)
- **WebSocket auto-reconnect** on disconnect
- **10 trading pairs**: BTC, ETH, SOL, BNB, XRP, DOGE, ADA, AVAX, LINK, MATIC (all vs USDT)

## How the Signal Works

| Component | Rule |
|-----------|------|
| **LONG signal**  | ≥3 of 5 timeframes have RSI ≤ 30 (oversold) |
| **SHORT signal** | ≥3 of 5 timeframes have RSI ≥ 70 (overbought) |
| **Tier 1** (high conviction) | 4–5 TFs confluent |
| **Tier 2** (strong)          | 3 TFs confluent |
| **Tier 3** (moderate)        | sub-3 TFs |
| **Exit** | 1H close crosses beyond EMA20 ± 1×ATR(1H) in the adverse direction |

## Running Locally

Just open `index.html` in any modern browser. No build step, no install.

```bash
# Optional: serve with a local HTTP server to avoid any file:// CORS edge cases
python3 -m http.server 8000
# then visit http://localhost:8000
```

## Project Structure

```
crypto-scalp-dashboard/
├── index.html          # Markup
├── styles.css          # Theme + layout
├── app.js              # Data + indicators + WebSocket wiring
├── README.md
├── LICENSE
└── .github/workflows/
    └── pages.yml       # Auto-deploys to GitHub Pages on push to main
```

## Data Sources

- **REST (warm-up):** `GET /api/v3/klines` — 200 historical bars per timeframe
- **REST (24h stats):** `GET /api/v3/ticker/24hr` — for 24h change and volume
- **WebSocket (live):** `wss://stream.binance.com:9443/ws/<symbol>@kline_<interval>`
- **Mirror fallback:** `data-api.binance.vision` + `data-stream.binance.vision` (for regions that block the primary Binance domains)

Docs: https://binance-docs.github.io/apidocs/spot/en/

## Regional Access

Binance spot endpoints are blocked in some jurisdictions (notably the US, UK, and a few others). This app tries multiple hosts automatically:

1. `api.binance.com`
2. `data-api.binance.vision` *(read-only, geo-open)*
3. `api1/api2/api3.binance.com`

If all fail, you'll see `REST ERROR` in the live badge. A VPN or Binance.US (different API) would be alternatives.

## Disclaimer

This is a **market analysis / educational tool**. It does not place orders, it does not connect to any trading account, and it is not financial advice. Trading leveraged crypto is risky — use at your own discretion.

## License

MIT — see [LICENSE](./LICENSE).
