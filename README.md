# 🌞 Solana Daily Recap

A **tool that turns live CoinGecko market data into a shareable daily Solana recap** — biggest movers, volume shifts, trending and brand-new Solana pools, plus context on why things moved. It generates a static recap page and a ready-to-post X thread. Not a one-off article: run it any day and it builds a fresh recap from that day's data.

Built for the **CoinGecko Long Tail hackathon** (Analytics, Data & Media track) on Superteam Earn. Live demo: https://prastyo34.github.io/solana-daily-recap/

![Recap page on desktop](docs/screenshots/recap-desktop.png)

![Recap page on mobile](docs/screenshots/recap-mobile.png)

## What the recap contains

- **Market snapshot** — SOL price + 24h change, SOL 24h volume, BTC/ETH 24h moves, total crypto market cap and BTC dominance.
- **Biggest movers** — top 5 gainers and top 5 losers in the Solana ecosystem (stablecoins and pegged assets excluded).
- **Most traded** — top 5 Solana-ecosystem tokens by 24h volume.
- **Trending Solana pools** — top 5 by 24h volume, with price, 24h change, volume and FDV.
- **Newest Solana pools** — the 5 most recently created pools, with age, FDV and a micro-cap risk flag.
- **Why it moved** — one line of context per top mover.
- **X thread version** — the whole recap as a thread of short posts (each ≤ 280 chars), with a copy button.

Sample output from a real run is in [`data/recap-2026-12-01.json`](data/recap-2026-12-01.json) (SOL $72.97, +3.21%; top gainer USELESS +22.28%).

## Quick start

Requires Node.js 18+ only. No dependencies to install, no build step.

```bash
git clone https://github.com/prastyo34/solana-daily-recap.git
cd solana-daily-recap
node generate.mjs
```

That writes `docs/index.html` (the recap page), `docs/recap.json`, `docs/thread.txt`, and a dated snapshot in `data/`. Open `docs/index.html` in a browser, or serve the `docs/` folder with GitHub Pages.

### With a CoinGecko API key (optional, recommended)

Without a key the generator uses the free public Demo API (`api.coingecko.com`), which is enough to build and run. With a key it uses the Pro API (`pro-api.coingecko.com`) with higher limits and access to exclusive endpoints such as AI Coin Insights and the onchain pools list.

```bash
cp .env.example .env
# put your key in .env as COINGECKO_API_KEY=...
node generate.mjs
```

Never commit `.env` or any real key — the repo ships `.env.example` only. Leaked keys are disqualified from the hackathon.

## How CoinGecko API is used

Every number in the recap comes from the CoinGecko API. Nothing is fabricated: if an endpoint fails, that section says so instead of showing invented data.

| Endpoint | What it powers |
| --- | --- |
| `GET /simple/price` (solana, bitcoin, ethereum) | SOL/BTC/ETH prices, 24h change and volume |
| `GET /global` | Total market cap, 24h volume, BTC dominance |
| `GET /coins/markets?category=solana-ecosystem` | Top gainers, losers and most-traded tokens (sorted client-side; the free API does not sort by 24h change) |
| `GET /onchain/networks/solana/trending_pools` | Trending Solana pools by 24h volume |
| `GET /onchain/networks/solana/new_pools` | Newest Solana pools, pool age and FDV |
| `GET /search/trending` | Trending searches (context) |
| `GET /insights` (Pro key only) | AI Coin Insights for the "why it moved" section |

"Why it moved" context comes from CoinGecko AI Coin Insights when a Pro key is configured. Without a key, the generator writes rule-based notes computed strictly from fetched numbers (e.g. turnover vs market cap, trading near the 24h high/low) and labels them "Derived from CoinGecko data".

Rate limits: the free Demo API is rate-limited, so the generator waits ~1.2s between calls and retries once after a 429. A full run takes about 10–30 seconds and makes 6–7 requests.

## How Solana is used

This is a Solana-native recap. All pool data comes from CoinGecko's onchain endpoints with `network=solana`: trending pools, new pools, onchain prices, FDV and volumes are all Solana DEX pools. The token universe is the `solana-ecosystem` category. Pool links go to the pool's GeckoTerminal page. The recap is about Solana markets specifically — not crypto in general.

## Attribution

Data by [CoinGecko API](https://www.coingecko.com/en/api). The recap page and README show this attribution wherever data appears.

## Notes

- New pools are often micro-caps with almost no liquidity. The recap flags FDV under $50K as very high risk. Nothing here is financial advice — DYOR.
- The free Demo API gates the `trending_pools` endpoint intermittently (HTTP 401 without a key); the generator retries once and otherwise marks the section unavailable. A Pro key makes it stable.
- License: MIT.
