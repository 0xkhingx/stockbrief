// Stockbrief: reads the record of every tokenized stock on Base, adds market
// data, compares with the last run and writes data.json. Read-only, no wallet.
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const API = 'https://api.coinbase.com/v1/tokenized-stocks';
const DEX = 'https://api.dexscreener.com/tokens/v1/base/';
const SUPPLY_MOVE = 0.05; // supply change between runs worth reporting
const PRICE_MOVE = 7; // 24h price change (%) worth reporting
const GAP = 0.03; // market price vs reference value worth reporting
export const MIN_LIQ = 25_000; // below this a pool price is too easy to push around to quote

export const num = (x, d = 0) => x.toLocaleString('en-US', { maximumFractionDigits: d });
export const usd = (x) =>
  x >= 1e9 ? `$${num(x / 1e9, 2)} billion` : x >= 1e6 ? `$${num(x / 1e6, 1)} million` : '$' + num(x, x < 100 ? 2 : 0);
const pct = (x, d = 1) => `${num(Math.abs(x) * 100, d)}%`;
const day = (iso) =>
  new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const list = (a, max = 5) =>
  a.length <= max ? a.join(', ') : `${a.slice(0, max).join(', ')} and ${a.length - max} more`;

async function getJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`${new URL(url).host} ${res.status}`);
  return res.json();
}

async function fetchTokens() {
  const out = [];
  let token = '';
  do {
    const page = await getJson(`${API}?page_size=500${token ? `&page_token=${encodeURIComponent(token)}` : ''}`);
    out.push(...(page.tokens ?? []));
    token = page.next_page_token ?? '';
  } while (token);
  return out;
}

// One market summary per token from its pools. Price comes from the deepest pool.
export function summarisePairs(pairs) {
  const by = new Map();
  for (const p of pairs) {
    const a = p.baseToken?.address?.toLowerCase();
    const liq = +p.liquidity?.usd || 0, price = +p.priceUsd || 0;
    if (!a || !price) continue;
    const m = by.get(a) ?? { price: 0, liq: 0, top: -1, vol24: 0, chg24: 0, buys: 0, sells: 0, url: '' };
    m.liq += liq;
    m.vol24 += +p.volume?.h24 || 0;
    m.buys += +p.txns?.h24?.buys || 0;
    m.sells += +p.txns?.h24?.sells || 0;
    if (liq > m.top) Object.assign(m, { top: liq, price, chg24: +p.priceChange?.h24 || 0, url: String(p.url || '') });
    by.set(a, m);
  }
  return by;
}

// Market data is a bonus: a failed batch leaves those stocks without a price, it never fails the run.
async function fetchMarket(addresses) {
  const pairs = [];
  for (let i = 0; i < addresses.length; i += 30) {
    try {
      pairs.push(...(await getJson(DEX + addresses.slice(i, i + 30).join(','))));
    } catch (e) {
      console.error(`market batch ${i / 30 + 1} skipped: ${e.message}`);
    }
  }
  return summarisePairs(pairs);
}

export function brief(t) {
  const s = [`${t.name} trades on Base as ${t.symbol}.`];
  if (!t.supply) return [...s, 'It is registered, but no tokens are in circulation yet.'].join(' ');
  s.push(`${num(t.supply, 2)} tokens are in circulation${t.first_mint ? `, first minted on ${day(t.first_mint)}` : ''}.`);
  s.push(
    Math.abs(t.multiplier - 1) < 1e-9
      ? 'One token tracks one share.'
      : `One token tracks ${num(t.multiplier, 4)} shares, so expect its price near ${num(t.multiplier, 4)}× the share price. The ratio drifts from 1 when dividends are reinvested or the company splits its stock.`,
  );
  if (t.price) {
    s.push(`It last traded near ${usd(t.price)} on Base, ${t.chg24 < 0 ? 'down' : 'up'} ${num(Math.abs(t.chg24), 1)}% in 24 hours, with ${usd(t.vol24)} changing hands.`);
    s.push(`At that price the tokens in circulation are worth about ${usd(t.value)}.`);
  } else s.push('There is no pool deep enough on Base to quote a market price.');
  if (t.nav) {
    s.push(`Its reference value is ${usd(t.nav)} per token (updated ${day(t.nav_at)}).`);
    if (t.price) s.push(`The market price is ${pct(t.gap)} ${t.gap < 0 ? 'below' : 'above'} that. Reference values pause while US markets are closed, so gaps are normal overnight and at weekends.`);
  }
  if (t.paused?.length) s.push(`Paused right now: ${t.paused.join(', ')}.`);
  return s.join(' ');
}

// Events between two runs. prev: Map(symbol -> token from the last data.json).
export function diff(prev, cur, at) {
  const ev = [];
  const add = (t, type, text) => ev.push({ at, symbol: t.symbol, type, text });
  for (const t of cur) {
    const p = prev.get(t.symbol);
    if (!p) continue;
    if (p.supply && t.supply) {
      const ch = t.supply / p.supply - 1;
      if (Math.abs(ch) >= SUPPLY_MOVE)
        add(t, 'supply', `${t.symbol} supply ${ch > 0 ? 'rose' : 'fell'} ${pct(ch)} to ${num(t.supply)} tokens. ${ch > 0 ? 'More were minted than redeemed, which points to new demand.' : 'More were redeemed than minted, which points to holders cashing out.'}`);
    }
    if (Math.abs(t.multiplier - p.multiplier) > 1e-9)
      add(t, 'multiplier', `${t.symbol} now tracks ${num(t.multiplier, 4)} shares per token, was ${num(p.multiplier, 4)}. This usually means a reinvested dividend or a corporate action such as a split.`);
    const a = (p.paused ?? []).join(), b = (t.paused ?? []).join();
    if (a !== b) add(t, 'pause', b ? `${t.symbol} has paused features: ${b}.` : `${t.symbol} is no longer paused.`);
    // Report a threshold crossing once, not on every run while it stays crossed.
    if (t.price && Math.abs(t.chg24) >= PRICE_MOVE && Math.abs(p.chg24 ?? 0) < PRICE_MOVE)
      add(t, 'price', `${t.symbol} is ${t.chg24 > 0 ? 'up' : 'down'} ${num(Math.abs(t.chg24), 1)}% in 24 hours, trading near ${usd(t.price)}.`);
    if (t.gap != null && Math.abs(t.gap) >= GAP && Math.abs(p.gap ?? 0) < GAP)
      add(t, 'gap', `${t.symbol} trades ${pct(t.gap)} ${t.gap > 0 ? 'above' : 'below'} its ${usd(t.nav)} reference value. Reference values pause while US markets are closed, so check the time before reading much into it.`);
  }
  return ev;
}

export function build(raw, prevData, at, market = new Map()) {
  const prev = new Map((prevData?.tokens ?? []).map((t) => [t.symbol, t]));
  const today = at.slice(0, 10);
  const tokens = raw.map((r) => {
    const m = market.get(r.contract_address.toLowerCase());
    const quoted = m && m.liq >= MIN_LIQ;
    const t = {
      symbol: r.symbol,
      name: r.name,
      address: r.contract_address,
      icon: r.icon_url ?? '',
      supply: r.total_supply ?? 0,
      multiplier: r.multiplier ?? 1,
      nav: r.nav_price ?? 0,
      nav_at: r.nav_price_updated_at ?? '',
      first_mint: r.first_mint_date ?? '',
      paused: r.paused_features ?? [],
      price: quoted ? m.price : 0,
      chg24: quoted ? m.chg24 : 0,
      liq: m?.liq ?? 0,
      vol24: m?.vol24 ?? 0,
      buys: m?.buys ?? 0,
      sells: m?.sells ?? 0,
      pool: quoted && /^https:\/\/dexscreener\.com\//.test(m.url) ? m.url : '',
    };
    t.value = t.supply * (t.price || t.nav);
    t.gap = t.price && t.nav ? t.price / t.nav - 1 : null;
    // One point per UTC day: [day, supply, price]. Thirty days is enough for a trend line.
    const hist = (prev.get(t.symbol)?.hist ?? []).filter((h) => h[0] !== today);
    t.hist = t.supply ? [...hist, [today, t.supply, t.price]].slice(-30) : hist;
    t.brief = brief(t);
    return t;
  }).sort((a, b) => b.value - a.value || b.supply - a.supply || a.symbol.localeCompare(b.symbol));

  // Listings come from first_mint_date, so the feed is complete from the first run.
  const byDay = {};
  for (const t of tokens) if (t.first_mint) (byDay[t.first_mint.slice(0, 10)] ??= []).push(t.symbol);
  const listed = Object.entries(byDay).map(([d, syms]) => ({
    at: d + 'T00:00:00Z',
    symbol: syms[0],
    type: 'listed',
    text: `${syms.length} ${syms.length === 1 ? 'stock got its' : 'stocks got their'} first tokens: ${list(syms)}.`,
  }));
  const kept = (prevData?.events ?? []).filter((e) => e.type !== 'listed');
  const events = [...diff(prev, tokens, at), ...kept, ...listed]
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 200);

  const live = tokens.filter((t) => t.supply);
  const traded = live.filter((t) => t.price);
  const valued = live.filter((t) => t.value);
  const sum = (a, f) => a.reduce((s, t) => s + f(t), 0);
  const totals = { value: sum(live, (t) => t.value), vol24: sum(live, (t) => t.vol24), liq: sum(live, (t) => t.liq) };
  const drift = live.filter((t) => Math.abs(t.multiplier - 1) > 0.01).sort((a, b) => b.multiplier - a.multiplier);
  const movers = [...traded].sort((a, b) => Math.abs(b.chg24) - Math.abs(a.chg24));
  const newest = Object.keys(byDay).sort().at(-1);
  const lead = [
    `${tokens.length} stocks are registered as tokens on Base, and ${live.length} of them have tokens in circulation.`,
    totals.value > 0 && `The ${valued.length} with a market price or reference value are worth about ${usd(totals.value)} together, and ${usd(totals.vol24)} changed hands on Base in the last 24 hours.`,
    live.length && `The largest by value are ${list(live.slice(0, 3).map((t) => `${t.symbol} (${usd(t.value)})`), 3)}.`,
    movers.length && `The biggest 24-hour move is ${movers[0].symbol}, ${movers[0].chg24 < 0 ? 'down' : 'up'} ${num(Math.abs(movers[0].chg24), 1)}%.`,
    newest && `The latest batch arrived on ${day(newest)}, when ${byDay[newest].length} ${byDay[newest].length === 1 ? 'stock was' : 'stocks were'} minted for the first time.`,
    drift.length && `${drift.length} no longer track exactly one share per token. The furthest are ${list(drift.slice(0, 3).map((t) => `${t.symbol} (${num(t.multiplier, 2)})`), 3)}.`,
  ].filter(Boolean);

  return {
    generated_at: at,
    counts: { registered: tokens.length, live: live.length, traded: traded.length, valued: valued.length },
    totals,
    lead,
    events,
    tokens,
  };
}

// The analyst run costs money, so skip it when nothing new happened and the last brief is under a day old.
export function needsAnalyst(data, prev) {
  if (!prev?.analysis) return true;
  const seen = new Set((prev.events ?? []).map((e) => e.at + e.text));
  return data.events.some((e) => !seen.has(e.at + e.text)) || Date.parse(data.generated_at) - Date.parse(prev.analysis.written_at) > 864e5;
}

// Run: `node agent.mjs` fetches live; `node agent.mjs snapshot.json` uses a saved API response.
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const raw = process.argv[2] ? JSON.parse(await readFile(process.argv[2], 'utf8')).tokens : await fetchTokens();
  if (!raw.length) throw new Error('API returned no tokens; keeping the previous data.json');
  const prev = await readFile('data.json', 'utf8').then(JSON.parse, () => null);
  const market = await fetchMarket(raw.filter((r) => r.total_supply).map((r) => r.contract_address));
  const data = build(raw, prev, new Date().toISOString(), market);
  data.analysis = prev?.analysis ?? null;
  if (!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN)) console.log('No model credential: summary brief only.');
  else if (needsAnalyst(data, prev)) {
    try {
      data.analysis = await (await import('./analyst.mjs')).analyse(data, prev);
      console.log(`Analyst: ${data.analysis.headline} (${data.analysis.steps.length} lookups)`);
    } catch (e) {
      console.error(`Analyst failed, keeping the previous brief: ${e.message}`); // the data run must still publish
    }
  }
  await writeFile('data.json', JSON.stringify(data));
  console.log(data.lead.join('\n'));
}
