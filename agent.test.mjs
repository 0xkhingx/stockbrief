import test from 'node:test';
import assert from 'node:assert/strict';
import { brief, diff, build } from './agent.mjs';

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
