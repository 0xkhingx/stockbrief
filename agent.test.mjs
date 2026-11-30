import test from 'node:test';
import assert from 'node:assert/strict';
import { brief, diff, build, needsAnalyst } from './agent.mjs';
import { makeTools } from './analyst.mjs';

test('analyst tools read the snapshot and reject a bad brief', () => {
  const raw = [
    { symbol: 'AAAc', name: 'Aaa', contract_address: '0x1', total_supply: 100, multiplier: 1, first_mint_date: '2026-11-24T11:00:00Z' },
    { symbol: 'BBBc', name: 'Bbb', contract_address: '0x2', total_supply: 5, multiplier: 8 },
    { symbol: 'CCCc', name: 'Ccc', contract_address: '0x3' },
  ];
  const data = build(raw, null, '2026-11-30T00:00:00Z');
  const { tools, out } = makeTools(data, null);
  assert.deepEqual(tools.list_stocks({ sort: 'multiplier' }).map((t) => t.symbol), ['BBBc', 'AAAc']);
  assert.equal(tools.get_stock({ symbol: 'bbbc' }).multiplier, 8);
  assert.throws(() => tools.get_stock({ symbol: 'ZZZc' }), /No tokenized stock/);
  assert.equal(tools.get_changes().counts.live, 2);
  const ok = { headline: 'h', paragraphs: ['a', 'b'] };
  assert.throws(() => tools.publish_brief({ ...ok, paragraphs: ['a'] }), /2-5/);
  assert.throws(() => tools.publish_brief({ ...ok, notes: [{ symbol: 'ZZZc', text: 'x' }] }), /not a listed/);
  assert.throws(() => tools.publish_brief({ ...ok, notes: [{ symbol: 'AAAc', text: 'x', source_url: 'javascript:alert(1)' }] }), /https/);
  assert.equal(out.brief, null);
  tools.publish_brief({ ...ok, notes: [{ symbol: 'AAAc', text: 'x', source_url: 'https://example.com/a' }] });
  assert.equal(out.brief.notes[0].source_url, 'https://example.com/a');
  assert.deepEqual(out.steps.map((s) => s.tool), ['list_stocks', 'get_stock', 'get_stock', 'get_changes', 'publish_brief']);
});

test('analyst runs on news or after a day, not otherwise', () => {
  const raw = [{ symbol: 'AAAc', name: 'Aaa', contract_address: '0x1', total_supply: 100, multiplier: 1, first_mint_date: '2026-11-24T11:00:00Z' }];
  const one = build(raw, null, '2026-11-30T00:00:00Z');
  assert.equal(needsAnalyst(one, null), true);
  one.ai = { written_at: one.generated_at };
  assert.equal(needsAnalyst(build(raw, one, '2026-11-30T06:00:00Z'), one), false);
  assert.equal(needsAnalyst(build(raw, one, '2026-12-01T06:00:00Z'), one), true);
  raw[0].total_supply = 200;
  assert.equal(needsAnalyst(build(raw, one, '2026-11-30T06:00:00Z'), one), true);
});

const tok = (o) => ({ symbol: 'AAAc', name: 'Aaa Inc.', supply: 100, multiplier: 1, nav: 0, paused: [], ...o });

test('brief explains multiplier, value and empty supply', () => {
  assert.match(brief(tok({ multiplier: 8 })), /tracks 8 shares/);
  assert.match(brief(tok({})), /One token tracks one share/);
  assert.match(brief(tok({ nav: 10, nav_at: '2026-11-30T00:00:00Z' })), /\$10 per token.*\$1,000 onchain/);
  assert.match(brief(tok({ supply: 0 })), /no tokens are in circulation/);
});

test('diff reports big supply moves, multiplier and pause changes only', () => {
  const prev = new Map([['AAAc', tok({})]]);
  assert.equal(diff(prev, [tok({ supply: 101 })], 't').length, 0);
  assert.match(diff(prev, [tok({ supply: 110 })], 't')[0].text, /rose 10% to 110/);
  assert.match(diff(prev, [tok({ supply: 80 })], 't')[0].text, /fell 20%/);
  assert.equal(diff(prev, [tok({ multiplier: 2 })], 't')[0].type, 'multiplier');
  assert.equal(diff(prev, [tok({ paused: ['mint'] })], 't')[0].type, 'pause');
  assert.equal(diff(prev, [tok({ symbol: 'NEWc' })], 't').length, 0);
});

test('build keeps earlier events and does not duplicate listings', () => {
  const raw = [{ symbol: 'AAAc', name: 'Aaa', contract_address: '0x1', total_supply: 100, multiplier: 1, first_mint_date: '2026-11-24T11:00:00Z' }];
  const one = build(raw, null, '2026-11-30T00:00:00Z');
  raw[0].total_supply = 200;
  const two = build(raw, one, '2026-12-01T00:00:00Z');
  const three = build(raw, two, '2026-12-02T00:00:00Z');
  assert.deepEqual(three.events.map((e) => e.type), ['supply', 'listed']);
  assert.equal(one.counts.live, 1);
});
