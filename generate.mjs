// solana-daily-recap — Daily Solana market recap generator.
// Fetches live data from the CoinGecko API (public Demo API by default,
// Pro API when COINGECKO_API_KEY is set) and renders:
//   - docs/recap.json   structured recap data
//   - docs/index.html   static recap page (GitHub Pages ready)
//   - docs/thread.txt   X-thread version of the recap
//   - data/recap-YYYY-MM-DD.json  dated snapshot (sample output)
// Every number in the recap comes from the CoinGecko API. Nothing is
// fabricated: if an endpoint fails, that section reports "unavailable".
// "Why it moved" context is either CoinGecko AI Coin Insights (Pro API
// only, attempted when a key is present) or rule-based notes computed
// strictly from fetched numbers (volume vs market cap, 24h range).
// Node 18+ only, zero dependencies (built-in fetch).

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)));
const DOCS = join(ROOT, "docs");
const DATA = join(ROOT, "data");

// ---------- config ----------
function loadEnv() {
  const env = {};
  const p = join(ROOT, ".env");
  if (existsSync(p)) {
    for (const line of readFileSync(p, "utf8").split("\n")) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (m && !line.trim().startsWith("#")) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  }
  return env;
}
const env = loadEnv();
const API_KEY = process.env.COINGECKO_API_KEY || env.COINGECKO_API_KEY || "";
// COINGECKO_BASE_URL lets a local auth proxy (which injects the key from
// the Secure Vault) stand in for the Pro API without the key in a file.
const BASE = process.env.COINGECKO_BASE_URL || env.COINGECKO_BASE_URL
  || (API_KEY ? "https://pro-api.coingecko.com/api/v3" : "https://api.coingecko.com/api/v3");
const PRO_MODE = Boolean(API_KEY) || Boolean(process.env.COINGECKO_BASE_URL || env.COINGECKO_BASE_URL);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- fetch with retry on 429 ----------
async function cg(path) {
  const url = `${BASE}${path}`;
  for (let attempt = 1; attempt <= 4; attempt++) {
    const res = await fetch(url, {
      headers: API_KEY ? { "x-cg-pro-api-key": API_KEY } : {},
    });
    if (res.status === 429) {
      const wait = Math.min(60000, (parseInt(res.headers.get("retry-after") || "10", 10) || 10) * 1000 * attempt);
      console.log(`  429 on ${path}, waiting ${wait / 1000}s (attempt ${attempt})`);
      await sleep(wait);
      continue;
    }
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`HTTP ${res.status} on ${path}: ${body.slice(0, 200)}`);
    }
    return res.json();
  }
  throw new Error(`gave up after 429s on ${path}`);
}

async function cgOptional(path) {
  try {
    return await cg(path);
  } catch (e) {
    console.log(`  optional endpoint failed (${path}): ${e.message}`);
    return null;
  }
}

// ---------- formatting ----------
function fmtUSD(n) {
  if (n == null || isNaN(n)) return "n/a";
  const abs = Math.abs(n);
  const sign = n < 0 ? "-" : "";
  if (abs >= 1e12) return `${sign}$${(abs / 1e12).toFixed(2)}T`;
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}K`;
  if (abs >= 1) return `${sign}$${abs.toFixed(2)}`;
  if (abs >= 0.01) return `${sign}$${abs.toFixed(4)}`;
  return `${sign}$${abs.toFixed(6)}`;
}
function fmtPct(n, digits = 2) {
  if (n == null || isNaN(n)) return "n/a";
  return `${n >= 0 ? "+" : ""}${n.toFixed(digits)}%`;
}
function fmtNum(n) {
  if (n == null || isNaN(n)) return "n/a";
  return n.toLocaleString("en-US");
}
function timeAgo(iso, now) {
  const ms = now - new Date(iso).getTime();
  if (isNaN(ms) || ms < 0) return "just now";
  const h = ms / 3600000;
  if (h < 1) return `${Math.max(1, Math.round(ms / 60000))}m ago`;
  if (h < 48) return `${h.toFixed(h < 10 ? 1 : 0)}h ago`;
  return `${(h / 24).toFixed(1)}d ago`;
}
function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// Stablecoins carry no signal for a movers list.
const STABLE_IDS = new Set([
  "tether", "usd-coin", "dai", "usds", "ethena-usde", "first-digital-usd",
  "usd1-wlfi", "global-dollar", "paypal-usd", "ripple-usd", "true-usd",
  "gemini-dollar", "frax", "liquity-usd", "susd", "nusd", "usdd",
  "usd-coin-wormhole", "tether-wormhole", "bridged-usd-coin",
  // Pegged assets (gold) also carry no signal for a movers list.
  "pax-gold", "tether-gold-tokens",
]);
function isStable(c) {
  if (STABLE_IDS.has(c.id)) return true;
  const p = c.current_price;
  const ch = c.price_change_percentage_24h;
  return p != null && p >= 0.98 && p <= 1.02 && ch != null && Math.abs(ch) <= 0.15;
}

// Rule-based context, computed strictly from fetched numbers.
function moverContext(c) {
  const notes = [];
  const turnover = c.market_cap > 0 ? c.total_volume / c.market_cap : null;
  if (turnover != null) {
    if (turnover >= 1) notes.push(`turnover ${turnover.toFixed(1)}x its market cap in 24h — extremely heavy trading`);
    else if (turnover >= 0.5) notes.push(`turnover ${(turnover * 100).toFixed(0)}% of its market cap in 24h — heavy trading`);
    else if (turnover >= 0.2) notes.push(`turnover ${(turnover * 100).toFixed(0)}% of its market cap in 24h`);
  }
  if (c.high_24h && c.current_price >= c.high_24h * 0.98) notes.push("trading near its 24h high");
  if (c.low_24h && c.current_price <= c.low_24h * 1.02) notes.push("trading near its 24h low");
  return notes.join("; ");
}

// ---------- fetch all data ----------
async function fetchData() {
  const out = { errors: [] };
  console.log("Fetching SOL/BTC/ETH prices...");
  try {
    out.prices = await cg("/simple/price?ids=solana,bitcoin,ethereum&vs_currencies=usd&include_24hr_change=true&include_24hr_vol=true");
  } catch (e) { out.errors.push(`prices: ${e.message}`); }
  await sleep(1200);

  console.log("Fetching global market data...");
  try {
    out.global = (await cg("/global")).data;
  } catch (e) { out.errors.push(`global: ${e.message}`); }
  await sleep(1200);

  console.log("Fetching Solana-ecosystem markets (100 coins)...");
  try {
    out.markets = await cg("/coins/markets?vs_currency=usd&category=solana-ecosystem&order=market_cap_desc&per_page=100&page=1&price_change_percentage=24h");
  } catch (e) { out.errors.push(`markets: ${e.message}`); }
  await sleep(1200);

  console.log("Fetching trending Solana pools...");
  try {
    out.trendingPools = (await cg("/onchain/networks/solana/trending_pools")).data || [];
  } catch (e) {
    // The free tier gates this endpoint intermittently (401); one retry
    // after a pause usually succeeds. With a Pro key it is stable.
    console.log(`  trending_pools failed once (${e.message}), retrying in 30s...`);
    await sleep(30000);
    try {
      out.trendingPools = (await cg("/onchain/networks/solana/trending_pools")).data || [];
    } catch (e2) { out.errors.push(`trending_pools: ${e2.message}`); }
  }
  await sleep(1200);

  console.log("Fetching newest Solana pools...");
  try {
    out.newPools = (await cg("/onchain/networks/solana/new_pools")).data || [];
  } catch (e) { out.errors.push(`new_pools: ${e.message}`); }
  await sleep(1200);

  console.log("Fetching trending searches...");
  try {
    out.trendingSearch = await cg("/search/trending");
  } catch (e) { out.errors.push(`trending_search: ${e.message}`); }
  await sleep(1200);

  // AI Coin Insights is a Pro-only endpoint (/insights). Attempt it only
  // when a Pro key is configured; otherwise the recap uses rule-based
  // context computed from fetched numbers.
  out.insights = null;
  if (PRO_MODE) {
    console.log("Fetching CoinGecko AI Coin Insights (Pro key present)...");
    const ins = await cgOptional("/insights?per_page=20");
    if (ins && Array.isArray(ins.data)) out.insights = ins.data;
    else if (ins && Array.isArray(ins)) out.insights = ins;
  } else {
    console.log("No API key — skipping Coin Insights (Pro-only); using rule-based context.");
  }
  return out;
}

// ---------- build the recap ----------
function buildRecap(d, now) {
  const recap = {
    generated_at_utc: now.toISOString(),
    date_label: new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jakarta", weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(now),
    source: "CoinGecko API",
    api_mode: PRO_MODE ? "pro" : "public-demo",
    errors: d.errors,
    market: null, movers: { gainers: [], losers: [] }, volume: [], trendingPools: [], newPools: [], trendingSearch: [], why: [],
  };

  if (d.prices?.solana) {
    recap.market = {
      sol_price: d.prices.solana.usd,
      sol_change_24h: d.prices.solana.usd_24h_change,
      sol_volume_24h: d.prices.solana.usd_24h_vol,
      btc_price: d.prices.bitcoin?.usd ?? null,
      btc_change_24h: d.prices.bitcoin?.usd_24h_change ?? null,
      eth_price: d.prices.ethereum?.usd ?? null,
      eth_change_24h: d.prices.ethereum?.usd_24h_change ?? null,
      total_mcap_usd: d.global?.total_market_cap?.usd ?? null,
      total_volume_24h_usd: d.global?.total_volume?.usd ?? null,
      btc_dominance: d.global?.market_cap_percentage?.btc ?? null,
      mcap_change_24h: d.global?.market_cap_change_percentage_24h_usd ?? null,
    };
  }

  if (Array.isArray(d.markets)) {
    const coins = d.markets.filter((c) => c.market_cap > 0 && !isStable(c));
    // Movers need a real 24h change figure; coins without one are excluded
    // rather than shown as "n/a" losers.
    const withChange = coins.filter((c) => c.price_change_percentage_24h != null);
    const byChange = [...withChange].sort((a, b) => (b.price_change_percentage_24h ?? -1e9) - (a.price_change_percentage_24h ?? -1e9));
    const pick = (c) => ({
      id: c.id, symbol: (c.symbol || "").toUpperCase(), name: c.name,
      price: c.current_price, change_24h: c.price_change_percentage_24h,
      volume_24h: c.total_volume, market_cap: c.market_cap,
      high_24h: c.high_24h, low_24h: c.low_24h,
      context: moverContext(c),
    });
    recap.movers.gainers = byChange.slice(0, 5).map(pick);
    recap.movers.losers = byChange.slice(-5).reverse().map(pick);
    recap.volume = [...coins].sort((a, b) => (b.total_volume || 0) - (a.total_volume || 0)).slice(0, 5).map(pick);
  }

  if (Array.isArray(d.trendingPools)) {
    const pools = [...d.trendingPools]
      .map((p) => p.attributes)
      .filter((a) => a && a.volume_usd?.h24 != null)
      .sort((a, b) => parseFloat(b.volume_usd.h24) - parseFloat(a.volume_usd.h24))
      .slice(0, 5);
    recap.trendingPools = pools.map((a) => ({
      name: a.name, address: a.address,
      price_usd: parseFloat(a.base_token_price_usd),
      change_h24: a.price_change_percentage?.h24 != null ? parseFloat(a.price_change_percentage.h24) : null,
      change_h1: a.price_change_percentage?.h1 != null ? parseFloat(a.price_change_percentage.h1) : null,
      volume_h24: parseFloat(a.volume_usd.h24),
      fdv_usd: a.fdv_usd != null ? parseFloat(a.fdv_usd) : null,
      created_at: a.pool_created_at,
      age: timeAgo(a.pool_created_at, now),
    }));
  }

  if (Array.isArray(d.newPools)) {
    const seen = new Set();
    const pools = [...d.newPools]
      .map((p) => p.attributes)
      .filter((a) => a && a.pool_created_at)
      .sort((a, b) => new Date(b.pool_created_at) - new Date(a.pool_created_at))
      // Same token can have several pools; keep the newest per token name.
      .filter((a) => { if (seen.has(a.name)) return false; seen.add(a.name); return true; })
      .slice(0, 5);
    recap.newPools = pools.map((a) => ({
      name: a.name, address: a.address,
      price_usd: parseFloat(a.base_token_price_usd),
      change_h24: a.price_change_percentage?.h24 != null ? parseFloat(a.price_change_percentage.h24) : null,
      volume_h24: a.volume_usd?.h24 != null ? parseFloat(a.volume_usd.h24) : null,
      fdv_usd: a.fdv_usd != null ? parseFloat(a.fdv_usd) : null,
      created_at: a.pool_created_at,
      age: timeAgo(a.pool_created_at, now),
      risk_flag: a.fdv_usd != null && parseFloat(a.fdv_usd) < 50000 ? "micro-cap — very high risk" : null,
    }));
  }

  if (d.trendingSearch?.coins) {
    recap.trendingSearch = d.trendingSearch.coins.slice(0, 7).map((c) => ({
      id: c.item.id, symbol: c.item.symbol, name: c.item.name,
      market_cap_rank: c.item.market_cap_rank,
      price_btc: c.item.price_btc,
    }));
  }

  // "Why it moved": Coin Insights when available, else rule-based notes.
  // /insights returns { title, description, related_coin_ids: [...] } —
  // match each insight to the coins it mentions.
  const byId = {};
  if (Array.isArray(d.insights)) {
    for (const ins of d.insights) {
      const text = [ins.title, ins.description].filter(Boolean).join(" — ")
        || ins.summary || ins.text || ins.content || "";
      const ids = Array.isArray(ins.related_coin_ids) ? ins.related_coin_ids
        : ins.coin_id ? [ins.coin_id] : ins.coinId ? [ins.coinId] : [];
      for (const cid of ids) if (cid && text && !byId[cid]) byId[cid] = text;
    }
  }
  for (const c of [...recap.movers.gainers.slice(0, 3), ...recap.movers.losers.slice(0, 2)]) {
    const ai = byId[c.id];
    recap.why.push({
      symbol: c.symbol, name: c.name, change_24h: c.change_24h,
      text: ai || (c.context ? `${c.symbol} moved ${fmtPct(c.change_24h)} in 24h; ${c.context}.` : `${c.symbol} moved ${fmtPct(c.change_24h)} in 24h on ${fmtUSD(c.volume_24h)} of volume.`),
      source: ai ? "CoinGecko AI Coin Insights" : "Derived from CoinGecko data",
    });
  }
  return recap;
}

// ---------- X thread (each post <= 280 chars) ----------
function threadPost(s) {
  return s.length <= 280 ? s : s.slice(0, 277) + "...";
}
function buildThread(r) {
  const posts = [];
  const m = r.market;
  posts.push(threadPost(
    `Solana Daily Recap — ${r.date_label}\n\nSOL ${m ? `${fmtUSD(m.sol_price)} (${fmtPct(m.sol_change_24h)})` : "n/a"} · BTC ${m ? fmtPct(m.btc_change_24h) : "n/a"} · ETH ${m ? fmtPct(m.eth_change_24h) : "n/a"}\nTotal crypto mcap ${m ? fmtUSD(m.total_mcap_usd) : "n/a"} (${m ? fmtPct(m.mcap_change_24h) : "n/a"} 24h)\n\n🧵👇`
  ));
  if (r.movers.gainers.length) {
    const g = r.movers.gainers.map((c) => `$${c.symbol} ${fmtPct(c.change_24h)} (${fmtUSD(c.price)})`).join("\n");
    posts.push(threadPost(`📈 Top Solana gainers (24h)\n\n${g}`));
  }
  if (r.movers.losers.length) {
    const l = r.movers.losers.map((c) => `$${c.symbol} ${fmtPct(c.change_24h)} (${fmtUSD(c.price)})`).join("\n");
    posts.push(threadPost(`📉 Top Solana losers (24h)\n\n${l}`));
  }
  if (r.volume.length) {
    const v = r.volume.map((c) => `$${c.symbol} ${fmtUSD(c.volume_24h)} vol`).join("\n");
    posts.push(threadPost(`💰 Most traded on Solana (24h volume)\n\n${v}`));
  }
  if (r.trendingPools.length) {
    const p = r.trendingPools.map((x) => `${x.name}: ${fmtPct(x.change_h24)} · ${fmtUSD(x.volume_h24)} vol`).join("\n");
    posts.push(threadPost(`🔥 Trending Solana pools (24h)\n\n${p}`));
  }
  if (r.newPools.length) {
    const p = r.newPools.map((x) => `${x.name} · ${x.age} · FDV ${fmtUSD(x.fdv_usd)}`).join("\n");
    posts.push(threadPost(`🆕 Newest Solana pools\n\n${p}\n\nMicro-caps = high risk. DYOR.`));
  }
  if (r.why.length) {
    const w = r.why.slice(0, 3).map((x) => `${x.symbol}: ${x.text}`).join("\n\n");
    posts.push(threadPost(`🤔 Why it moved\n\n${w}`));
  }
  posts.push(threadPost(`Full recap with charts + sources:\nhttps://prastyo34.github.io/solana-daily-recap/\n\nData by CoinGecko API · Not financial advice. DYOR.`));
  return posts;
}

// ---------- HTML ----------
function renderHTML(r, thread) {
  const m = r.market;
  const row = (c) => `<tr><td><b>$${esc(c.symbol)}</b><br><span class="dim">${esc(c.name)}</span></td><td>${fmtUSD(c.price)}</td><td class="${(c.change_24h ?? 0) >= 0 ? "up" : "down"}">${fmtPct(c.change_24h)}</td><td>${fmtUSD(c.volume_24h)}</td><td>${fmtUSD(c.market_cap)}</td></tr>`;
  const poolRow = (p) => `<tr><td><b>${esc(p.name)}</b><br><span class="dim">${esc(p.age)} · <a href="https://www.geckoterminal.com/solana/pools/${esc(p.address)}" target="_blank" rel="noopener">pool ↗</a></span></td><td>${fmtUSD(p.price_usd)}</td><td class="${(p.change_h24 ?? 0) >= 0 ? "up" : "down"}">${fmtPct(p.change_h24)}</td><td>${fmtUSD(p.volume_h24)}</td><td>${fmtUSD(p.fdv_usd)}</td></tr>`;
  const newRow = (p) => `<tr><td><b>${esc(p.name)}</b><br><span class="dim">${esc(p.age)}${p.risk_flag ? ` · <span class="warn">${esc(p.risk_flag)}</span>` : ""}</span></td><td>${fmtUSD(p.price_usd)}</td><td class="${(p.change_h24 ?? 0) >= 0 ? "up" : "down"}">${fmtPct(p.change_h24)}</td><td>${fmtUSD(p.volume_h24)}</td><td>${fmtUSD(p.fdv_usd)}</td></tr>`;
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Solana Daily Recap — ${esc(r.date_label)}</title>
<style>
:root{--bg:#0d1117;--card:#161b22;--text:#e6edf3;--dim:#8b949e;--up:#3fb950;--down:#f85149;--acc:#58a6ff;--warn:#d29922;--line:#30363d}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;line-height:1.5}
.wrap{max-width:900px;margin:0 auto;padding:24px 16px 48px}
h1{font-size:26px;margin:0 0 4px}h2{font-size:19px;margin:32px 0 10px;border-bottom:1px solid var(--line);padding-bottom:6px}
.sub{color:var(--dim);font-size:14px}.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin:18px 0}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px}
.card .k{color:var(--dim);font-size:12px;text-transform:uppercase;letter-spacing:.04em}
.card .v{font-size:22px;font-weight:700;margin-top:2px}.up{color:var(--up)}.down{color:var(--down)}
table{width:100%;border-collapse:collapse;background:var(--card);border-radius:10px;overflow:hidden;font-size:14px;display:block;overflow-x:auto}
th,td{padding:10px 12px;text-align:left;border-bottom:1px solid var(--line)}th{color:var(--dim);font-size:12px;text-transform:uppercase}
tr:last-child td{border-bottom:none}.dim{color:var(--dim);font-size:12px}.warn{color:var(--warn)}
a{color:var(--acc)}pre{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px;white-space:pre-wrap;word-wrap:break-word;font-size:13px}
button{background:var(--acc);color:#fff;border:none;border-radius:8px;padding:10px 16px;font-size:14px;cursor:pointer}
footer{margin-top:36px;color:var(--dim);font-size:13px;border-top:1px solid var(--line);padding-top:14px}
.note{background:#1f242c;border-left:3px solid var(--warn);padding:10px 14px;border-radius:6px;font-size:13px;color:var(--dim);margin:12px 0}
</style></head><body><div class="wrap">
<h1>🌞 Solana Daily Recap</h1>
<p class="sub">${esc(r.date_label)} · Generated ${esc(r.generated_at_utc)} (UTC) · Data by CoinGecko API</p>
${r.errors.length ? `<div class="note">Some sections are unavailable in this run: ${esc(r.errors.join("; "))}</div>` : ""}
${m ? `<div class="cards">
<div class="card"><div class="k">SOL price</div><div class="v">${fmtUSD(m.sol_price)}</div><div class="${(m.sol_change_24h ?? 0) >= 0 ? "up" : "down"}">${fmtPct(m.sol_change_24h)} (24h)</div></div>
<div class="card"><div class="k">SOL 24h volume</div><div class="v">${fmtUSD(m.sol_volume_24h)}</div></div>
<div class="card"><div class="k">BTC / ETH (24h)</div><div class="v" style="font-size:17px">${fmtPct(m.btc_change_24h)} / ${fmtPct(m.eth_change_24h)}</div></div>
<div class="card"><div class="k">Total crypto mcap</div><div class="v">${fmtUSD(m.total_mcap_usd)}</div><div>${fmtPct(m.mcap_change_24h)} (24h)</div></div>
<div class="card"><div class="k">BTC dominance</div><div class="v">${m.btc_dominance != null ? m.btc_dominance.toFixed(1) + "%" : "n/a"}</div></div>
</div>` : `<p>Market snapshot unavailable in this run.</p>`}
<h2>📈 Biggest movers — Solana ecosystem (24h)</h2>
<table><tr><th>Token</th><th>Price</th><th>24h</th><th>Volume</th><th>Market cap</th></tr>
${r.movers.gainers.map(row).join("")}</table>
<p class="sub">Top gainers, stablecoins excluded. Every figure from the CoinGecko API.</p>
<h2>📉 Biggest losers — Solana ecosystem (24h)</h2>
<table><tr><th>Token</th><th>Price</th><th>24h</th><th>Volume</th><th>Market cap</th></tr>
${r.movers.losers.map(row).join("")}</table>
<h2>💰 Most traded on Solana (24h volume)</h2>
<table><tr><th>Token</th><th>Price</th><th>24h</th><th>Volume</th><th>Market cap</th></tr>
${r.volume.map(row).join("")}</table>
<h2>🔥 Trending Solana pools (24h volume)</h2>
<table><tr><th>Pool</th><th>Price</th><th>24h</th><th>Volume</th><th>FDV</th></tr>
${r.trendingPools.map(poolRow).join("")}</table>
<h2>🆕 Newest Solana pools</h2>
<table><tr><th>Pool</th><th>Price</th><th>24h</th><th>Volume</th><th>FDV</th></tr>
${r.newPools.map(newRow).join("")}</table>
<p class="sub">New pools are often micro-caps. Nothing here is financial advice — DYOR.</p>
<h2>🤔 Why it moved</h2>
${r.why.map((w) => `<p><b>$${esc(w.symbol)} (${fmtPct(w.change_24h)})</b> — ${esc(w.text)} <span class="dim">(${esc(w.source)})</span></p>`).join("")}
<h2>🧵 X thread version</h2>
<p><button onclick="navigator.clipboard.writeText(document.getElementById('thread').innerText).then(()=>{this.textContent='Copied!';setTimeout(()=>this.textContent='Copy thread',2000)})">Copy thread</button></p>
<pre id="thread">${esc(thread.join("\n\n---\n\n"))}</pre>
<footer>Data by <a href="https://www.coingecko.com/en/api" target="_blank" rel="noopener">CoinGecko API</a> · Solana onchain data via CoinGecko onchain endpoints (network: solana) · Generated by <a href="https://github.com/prastyo34/solana-daily-recap">solana-daily-recap</a> · Not financial advice.</footer>
</div></body></html>`;
}

// ---------- main ----------
async function main() {
  const now = new Date();
  console.log(`Mode: ${PRO_MODE ? "Pro API" : "public Demo API (no key)"} via ${BASE}`);
  const d = await fetchData();
  const recap = buildRecap(d, now);
  const thread = buildThread(recap);
  mkdirSync(DOCS, { recursive: true });
  mkdirSync(DATA, { recursive: true });
  const dateStr = now.toISOString().slice(0, 10);
  writeFileSync(join(DOCS, "recap.json"), JSON.stringify(recap, null, 2));
  writeFileSync(join(DOCS, "index.html"), renderHTML(recap, thread));
  writeFileSync(join(DOCS, "thread.txt"), thread.join("\n\n---\n\n") + "\n");
  writeFileSync(join(DATA, `recap-${dateStr}.json`), JSON.stringify(recap, null, 2));
  console.log("\nWrote docs/recap.json, docs/index.html, docs/thread.txt, data/recap-" + dateStr + ".json");
  if (recap.errors.length) console.log("Errors (sections may be incomplete):", recap.errors.join(" | "));
  console.log(`SOL: ${recap.market ? fmtUSD(recap.market.sol_price) + " (" + fmtPct(recap.market.sol_change_24h) + ")" : "n/a"}`);
  console.log(`Gainers: ${recap.movers.gainers.map((c) => c.symbol + " " + fmtPct(c.change_24h)).join(", ") || "none"}`);
  console.log(`Losers: ${recap.movers.losers.map((c) => c.symbol + " " + fmtPct(c.change_24h)).join(", ") || "none"}`);
  console.log(`Trending pools: ${recap.trendingPools.length}, new pools: ${recap.newPools.length}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
