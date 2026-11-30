// Stockbrief agent: reads Base tokenized-stock records, compares them with the
// last run, and writes plain-English briefs to data.json. Read-only, no keys.
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const API = 'https://api.coinbase.com/v1/tokenized-stocks';
const MOVE = 0.05; // supply change worth reporting between runs

const num = (x, d = 0) => x.toLocaleString('en-US', { maximumFractionDigits: d });
const usd = (x) => (x >= 1e6 ? `$${num(x / 1e6, 1)} million` : '$' + num(x, x < 100 ? 2 : 0));
const day = (iso) =>
  new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const list = (a, max = 5) =>
  a.length <= max ? a.join(', ') : `${a.slice(0, max).join(', ')} and ${a.length - max} more`;

async function fetchTokens() {
  const out = [];
  let token = '';
  do {
    const res = await fetch(`${API}?page_size=500${token ? `&page_token=${encodeURIComponent(token)}` : ''}`);
    if (!res.ok) throw new Error(`API ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const page = await res.json();
    out.push(...(page.tokens ?? []));
    token = page.next_page_token ?? '';
  } while (token);
  return out;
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
  s.push(
    t.nav
      ? `Its reference value is ${usd(t.nav)} per token (updated ${day(t.nav_at)}), about ${usd(t.nav * t.supply)} onchain in total.`
      : 'No reference value is published for it yet.',
  );
  if (t.paused?.length) s.push(`Paused right now: ${t.paused.join(', ')}.`);
  return s.join(' ');
}

// Events between two runs. prev: Map(symbol -> token from the last data.json).
export function diff(prev, cur, at) {
  const ev = [];
  for (const t of cur) {
    const p = prev.get(t.symbol);
    if (!p) continue;
    if (p.supply && t.supply) {
      const ch = t.supply / p.supply - 1;
      if (Math.abs(ch) >= MOVE)
        ev.push({ at, symbol: t.symbol, type: 'supply', text: `${t.symbol} supply ${ch > 0 ? 'rose' : 'fell'} ${num(Math.abs(ch) * 100, 1)}% to ${num(t.supply)} tokens. ${ch > 0 ? 'More were minted than redeemed, which points to new demand.' : 'More were redeemed than minted, which points to holders cashing out.'}` });
    }
    if (Math.abs(t.multiplier - p.multiplier) > 1e-9)
      ev.push({ at, symbol: t.symbol, type: 'multiplier', text: `${t.symbol} now tracks ${num(t.multiplier, 4)} shares per token, was ${num(p.multiplier, 4)}. This usually means a reinvested dividend or a corporate action such as a split.` });
    const a = (p.paused ?? []).join(), b = (t.paused ?? []).join();
    if (a !== b)
      ev.push({ at, symbol: t.symbol, type: 'pause', text: b ? `${t.symbol} has paused features: ${b}.` : `${t.symbol} is no longer paused.` });
  }
  return ev;
}

export function build(raw, prevData, at) {
  const prev = new Map((prevData?.tokens ?? []).map((t) => [t.symbol, t]));
  const tokens = raw
    .map((r) => ({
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
    }))
    .sort((a, b) => b.supply - a.supply || a.symbol.localeCompare(b.symbol));
  for (const t of tokens) t.brief = brief(t);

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
  const priced = live.filter((t) => t.nav);
  const drift = live.filter((t) => Math.abs(t.multiplier - 1) > 0.01).sort((a, b) => b.multiplier - a.multiplier);
  const newest = Object.keys(byDay).sort().at(-1);
  const lead = [
    `${tokens.length} stocks are registered as tokens on Base, and ${live.length} of them have tokens in circulation.`,
    live.length && `The most-held by token count are ${list(live.slice(0, 3).map((t) => `${t.symbol} (${num(t.supply)})`), 3)}.`,
    newest && `The latest batch arrived on ${day(newest)}, when ${byDay[newest].length} ${byDay[newest].length === 1 ? 'stock was' : 'stocks were'} minted for the first time.`,
    priced.length && `${priced.length} have a published reference value, worth about ${usd(priced.reduce((s, t) => s + t.nav * t.supply, 0))} onchain between them.`,
    drift.length && `${drift.length} no longer track exactly one share per token. The furthest are ${list(drift.slice(0, 3).map((t) => `${t.symbol} (${num(t.multiplier, 2)})`), 3)}.`,
  ].filter(Boolean);

  return { generated_at: at, counts: { registered: tokens.length, live: live.length, priced: priced.length }, lead, events, tokens };
}

// The model run costs money, so skip it when nothing new happened and the last brief is under a day old.
export function needsAnalyst(data, prev) {
  if (!prev?.ai) return true;
  const seen = new Set((prev.events ?? []).map((e) => e.at + e.text));
  return data.events.some((e) => !seen.has(e.at + e.text)) || Date.parse(data.generated_at) - Date.parse(prev.ai.written_at) > 864e5;
}

// Run: `node agent.mjs` fetches live; `node agent.mjs snapshot.json` uses a saved API response.
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const raw = process.argv[2] ? JSON.parse(await readFile(process.argv[2], 'utf8')).tokens : await fetchTokens();
  if (!raw.length) throw new Error('API returned no tokens; keeping the previous data.json');
  const prev = await readFile('data.json', 'utf8').then(JSON.parse, () => null);
  const data = build(raw, prev, new Date().toISOString());
  data.ai = prev?.ai ?? null;
  if (!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN)) console.log('No Anthropic credential: template brief only.');
  else if (needsAnalyst(data, prev)) {
    try {
      data.ai = await (await import('./analyst.mjs')).analyse(data, prev);
      console.log(`Analyst: ${data.ai.headline} (${data.ai.steps.length} tool calls)`);
    } catch (e) {
      console.error(`Analyst failed, keeping the previous brief: ${e.message}`); // the data run must still publish
    }
  }
  await writeFile('data.json', JSON.stringify(data));
  console.log(data.lead.join('\n'));
}
