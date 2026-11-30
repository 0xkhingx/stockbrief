import test from 'node:test';
import assert from 'node:assert/strict';
import { brief, diff, build, needsAnalyst, summarisePairs, MIN_LIQ } from './agent.mjs';
import Anthropic from '@anthropic-ai/sdk';
import { makeTools, collect, ungrounded, usMarketOpen, analyse } from './analyst.mjs';

const tok = (o) => ({ symbol: 'AAAc', name: 'Aaa Inc.', supply: 100, multiplier: 1, nav: 0, paused: [], price: 0, chg24: 0, vol24: 0, value: 0, gap: null, ...o });
const raw = () => [
  { symbol: 'AAAc', name: 'Aaa', contract_address: '0xAA', total_supply: 100, multiplier: 1, nav_price: 10, first_mint_date: '2026-11-24T11:00:00Z' },
  { symbol: 'BBBc', name: 'Bbb', contract_address: '0xBB', total_supply: 5, multiplier: 8 },
  { symbol: 'CCCc', name: 'Ccc', contract_address: '0xCC' },
];
const pair = (addr, o) => ({ baseToken: { address: addr }, priceUsd: '11', liquidity: { usd: MIN_LIQ * 2 }, volume: { h24: 500 }, priceChange: { h24: 2.5 }, txns: { h24: { buys: 3, sells: 1 } }, url: 'https://dexscreener.com/base/0x1', ...o });

test('brief explains multiplier, market price, gap and empty supply', () => {
  assert.match(brief(tok({ multiplier: 8 })), /tracks 8 shares/);
  assert.match(brief(tok({})), /One token tracks one share.*no pool deep enough/);
  assert.match(brief(tok({ nav: 10, nav_at: '2026-11-30T00:00:00Z', price: 11, value: 1100, gap: 0.1, vol24: 500 })), /near \$11 on Base.*worth about \$1,100.*10% above/);
  assert.match(brief(tok({ supply: 0 })), /no tokens are in circulation/);
});

test('market summary takes price from the deepest pool and ignores thin ones', () => {
  const m = summarisePairs([pair('0xAA', { priceUsd: '99', liquidity: { usd: 10 } }), pair('0xAA'), { baseToken: { address: '0xZZ' } }]);
  assert.equal(m.get('0xaa').price, 11);
  assert.equal(m.get('0xaa').vol24, 1000);
  assert.equal(m.has('0xzz'), false);
  const thin = build(raw(), null, '2026-11-30T00:00:00Z', summarisePairs([pair('0xAA', { liquidity: { usd: 100 } })]));
  assert.equal(thin.tokens.find((t) => t.symbol === 'AAAc').price, 0);
  const evil = build(raw(), null, '2026-11-30T00:00:00Z', summarisePairs([pair('0xAA', { url: 'javascript:alert(1)' })]));
  assert.equal(evil.tokens.find((t) => t.symbol === 'AAAc').pool, '');
});

test('diff reports each kind of change once', () => {
  const prev = new Map([['AAAc', tok({})]]);
  assert.equal(diff(prev, [tok({ supply: 101 })], 't').length, 0);
  assert.match(diff(prev, [tok({ supply: 110 })], 't')[0].text, /rose 10% to 110/);
  assert.match(diff(prev, [tok({ supply: 80 })], 't')[0].text, /fell 20%/);
  assert.equal(diff(prev, [tok({ multiplier: 2 })], 't')[0].type, 'multiplier');
  assert.equal(diff(prev, [tok({ paused: ['mint'] })], 't')[0].type, 'pause');
  assert.equal(diff(prev, [tok({ symbol: 'NEWc' })], 't').length, 0);
  const moved = tok({ price: 11, chg24: -9, nav: 10, gap: 0.1 });
  assert.deepEqual(diff(prev, [moved], 't').map((e) => e.type), ['price', 'gap']);
  assert.equal(diff(new Map([['AAAc', moved]]), [moved], 't').length, 0);
});

test('build values tokens, keeps one history point a day and earlier events', () => {
  const r = raw();
  const mk = () => summarisePairs([pair('0xAA')]);
  const one = build(r, null, '2026-11-30T00:00:00Z', mk());
  const a = one.tokens[0];
  assert.equal(a.symbol, 'AAAc');
  assert.equal(a.value, 1100);
  assert.ok(Math.abs(a.gap - 0.1) < 1e-9);
  assert.equal(one.totals.value, 1100);
  assert.deepEqual(one.counts, { registered: 3, live: 2, traded: 1, valued: 1 });
  r[0].total_supply = 200;
  const two = build(r, one, '2026-11-30T06:00:00Z', mk());
  const three = build(r, two, '2026-12-01T00:00:00Z', mk());
  assert.deepEqual(three.tokens[0].hist.map((h) => [h[0], h[1]]), [['2026-11-30', 200], ['2026-12-01', 200]]);
  assert.deepEqual(three.events.map((e) => e.type), ['supply', 'listed']);
});

test('grounding check accepts rounded tool figures and rejects invented ones', () => {
  const seen = collect({ total: 46312877, vol: 39683380.27, chg: 0.89, gap: 0.017, n: 138, text: 'supply rose 6.2% to 73,227 tokens' });
  assert.deepEqual(ungrounded('About $46.3 million across 138 stocks, $39.7M traded, up 0.89%, 1.7% above, 73,227 tokens after a 6.2% rise.', seen), []);
  assert.deepEqual(ungrounded('Three of the top 10 moved in 24 hours since 30 Nov 2026.', seen), []);
  assert.deepEqual(ungrounded('Worth $52 million after a 14% jump across 512 stocks.', seen), ['$52 million', '14%', '512']);
});

test('analyst tools read the snapshot and refuse a bad brief', () => {
  const data = build(raw(), null, '2026-11-30T00:00:00Z', summarisePairs([pair('0xAA')]));
  const { tools, out } = makeTools(data, null);
  assert.deepEqual(tools.list_stocks({ sort: 'multiplier' }).map((t) => t.symbol), ['BBBc', 'AAAc']);
  assert.throws(() => tools.list_stocks({ sort: 'nope' }), /sort must be/);
  assert.equal(tools.get_stock({ symbol: 'bbbc' }).shares_per_token, 8);
  assert.throws(() => tools.get_stock({ symbol: 'ZZZc' }), /No tokenized stock/);
  const o = tools.get_overview();
  assert.equal(o.total_value_usd, 1100);
  assert.equal(o.largest[0].share_of_total_pct, 100);
  const ok = { headline: 'AAAc is worth $1,100', points: ['It trades near $11.', 'That is 10% above its $10 reference value.', 'Volume was $500.'] };
  assert.throws(() => tools.publish_brief({ ...ok, points: ['a'] }), /3-5/);
  assert.throws(() => tools.publish_brief({ ...ok, notes: [{ symbol: 'ZZZc', text: 'x' }] }), /not a listed/);
  assert.throws(() => tools.publish_brief({ ...ok, notes: [{ symbol: 'AAAc', text: 'x', source_url: 'javascript:alert(1)' }] }), /https/);
  assert.throws(() => tools.publish_brief({ ...ok, headline: 'AAAc is worth $9,999' }), /match no tool result: \$9,999/);
  assert.throws(() => tools.publish_brief({ ...ok, points: [...ok.points, 'You should buy now.'] }), /advice or prediction/);
  assert.throws(() => tools.publish_brief({ ...ok, notes: [{ symbol: 'AAAc', text: 'Split 7,777-for-1.' }] }), /7,777/);
  assert.equal(out.brief, null);
  tools.publish_brief({ ...ok, notes: [{ symbol: 'AAAc', text: 'Split 7,777-for-1.', source_url: 'https://example.com/a' }] });
  assert.equal(out.brief.notes[0].source_url, 'https://example.com/a');
  assert.deepEqual(out.steps.map((s) => s.tool), ['list_stocks', 'get_stock', 'get_overview', 'publish_brief']);
});

test('US market hours follow New York time', () => {
  assert.equal(usMarketOpen('2026-11-30T15:00:00Z'), true); // Monday 10:00 in New York
  assert.equal(usMarketOpen('2026-11-30T03:00:00Z'), false); // Sunday night
  assert.equal(usMarketOpen('2026-11-28T16:00:00Z'), false); // Saturday
  assert.equal(usMarketOpen('2026-07-01T13:45:00Z'), true); // summer time, 09:45
});

test('analyst runs on news or after a day, not otherwise', () => {
  const r = raw();
  const one = build(r, null, '2026-11-30T00:00:00Z');
  assert.equal(needsAnalyst(one, null), true);
  one.analysis = { written_at: one.generated_at };
  assert.equal(needsAnalyst(build(r, one, '2026-11-30T06:00:00Z'), one), false);
  assert.equal(needsAnalyst(build(r, one, '2026-12-01T06:00:00Z'), one), true);
  r[0].total_supply = 200;
  assert.equal(needsAnalyst(build(r, one, '2026-11-30T06:00:00Z'), one), true);
});

// A stand-in for the API that drives the real tool wrappers the way the model would.
const script = (calls, log = []) => ({
  log,
  beta: { messages: { toolRunner: async (p) => {
    log.push(p);
    const run = (name, input) => p.tools.find((x) => x.name === name).run(input);
    for (const [name, input] of calls) log.push(run(name, input));
    return { stop_reason: 'end_turn' };
  } } },
});

test('a full analyst session: a bad figure is refused, the corrected brief is published', async () => {
  const data = build(raw(), null, '2026-11-30T00:00:00Z', summarisePairs([pair('0xAA')]));
  const good = { headline: 'AAAc is worth $1,100', points: ['It trades near $11.', 'That is 10% above its $10 reference value.', 'Volume was $500.'] };
  const fake = script([['get_overview', {}], ['get_stock', { symbol: 'nope' }], ['publish_brief', { ...good, headline: 'AAAc is worth $9 million' }], ['publish_brief', good]]);
  const res = await analyse(data, null, fake);
  assert.match(fake.log[2], /^Error: No tokenized stock/);
  assert.ok(fake.log[3].startsWith('Error: These figures match no tool result: $9 million'));
  assert.equal(res.headline, good.headline);
  assert.deepEqual(res.steps.map((s) => s.tool), ['get_overview', 'publish_brief']);
  assert.equal(fake.log[0].tools.at(-1).name, 'web_search');
  assert.equal(fake.log[0].fallbacks, 'default');
  await assert.rejects(analyse(data, null, script([['get_overview', {}]])), /without publishing/);
});

test('a rejected request is retried once without web search; other errors are not', async () => {
  const data = build(raw(), null, '2026-11-30T00:00:00Z', summarisePairs([pair('0xAA')]));
  const good = { headline: 'AAAc is worth $1,100', points: ['It trades near $11.', 'Supply is 100 tokens.', 'Volume was $500.'] };
  const ok = script([['get_overview', {}], ['publish_brief', good]]);
  let n = 0;
  const flaky = { beta: { messages: { toolRunner: (p) => { if (!n++) throw new Anthropic.BadRequestError(400, { error: { message: 'web search is not enabled' } }, 'web search is not enabled', new Headers()); return ok.beta.messages.toolRunner(p); } } } };
  const res = await analyse(data, null, flaky);
  assert.equal(res.web_search, false);
  assert.equal(ok.log[0].tools.some((x) => x.name === 'web_search'), false);
  assert.equal('fallbacks' in ok.log[0], false);
  const down = { beta: { messages: { toolRunner: () => { throw new Anthropic.AuthenticationError(401, {}, 'bad key', new Headers()); } } } };
  await assert.rejects(analyse(data, null, down), Anthropic.AuthenticationError);
});
