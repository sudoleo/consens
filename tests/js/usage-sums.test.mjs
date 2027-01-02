// The arithmetic of the page Usage (static/js/usage-sums.js) with the prices as the server has them.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadScripts } from './helpers/appWindow.mjs';

const prices = JSON.parse(readFileSync('app/services/api_prices.json', 'utf8'));
const NOW = new Date(2026, 11, 26, 10, 30).getTime();
const M = 1e6;
let ctx, sums;
beforeEach(() => { ctx = loadScripts(['static/js/usage-sums.js']); sums = ctx.window.App.usageSums; });
afterEach(() => ctx.dom.window.close());

const row = (day, plan, model, ours, parts, requests = 1, long = 0, fast = 0) => [day, plan, model, ours, long, fast, ...parts, requests];
const plain = value => JSON.parse(JSON.stringify(value));

describe('names', () => {
  it.each([['claude-opus-5-6', 'Opus 5.6'], ['claude-haiku-4-5', 'Haiku 4.5'], ['claude-fable-5', 'Fable 5'], ['claude-3-5-sonnet', 'Sonnet 3.5'],
    ['gpt-6.3-astra', 'GPT-6.3 Astra'], ['gpt-6-luna', 'GPT-6 Luna'], ['gpt-5.5', 'GPT-5.5'], ['gpt-5.3-codex', 'GPT-5.3 Codex']])('%s is %s', (id, name) => {
    expect(sums.modelName(id)).toBe(name);
  });
});

describe('the API value', () => {
  const worth = (model, parts, more = {}) => sums.worth({ model, parts, long: 0, fast: false, ...more }, prices);
  it('adds each kind at its own list price', () => {
    // 4 + 0.20 + 5 + 8 + 20 dollars for a million of each.
    expect(worth('claude-opus-5-6', [M, M, M, M, M])).toBeCloseTo(37.2);
    expect(worth('gpt-6.3-astra', [M, M, M, 0, M])).toBeCloseTo(58.4);
  });
  it('takes the price of a long request only where the model has one, and only over its own limit', () => {
    expect(worth('gpt-6.3-astra', [M, 0, 0, 0, 0], { long: 1 })).toBeCloseTo(8);
    expect(worth('gpt-6.3-astra', [M, 0, 0, 0, 0], { long: 2 })).toBeCloseTo(16);
    expect(worth('claude-haiku-5-5', [M, 0, 0, 0, 0], { long: 1 })).toBeCloseTo(0.5);
    expect(worth('claude-opus-5-6', [M, 0, 0, 0, 0], { long: 2 })).toBeCloseTo(4);
  });
  it('doubles fast mode where it has a price, and guesses nothing', () => {
    expect(worth('claude-opus-5-6', [M, 0, 0, 0, 0], { fast: true })).toBeCloseTo(8);
    expect(worth('claude-sonnet-5-6', [M, 0, 0, 0, 0], { fast: true })).toBeNull();
    expect(worth('gpt-7-nova', [M, 0, 0, 0, 0])).toBeNull();
    expect(worth('gpt-6.3-astra', [0, 0, 0, M, 0])).toBeNull();
    expect(sums.worth({ model: 'claude-opus-5-6', parts: [M, 0, 0, 0, 0] }, null)).toBeNull();
  });
});

describe('what the page shows of the answers', () => {
  const answer = {
    hours: [row(Math.floor(NOW / 3600e3) * 3600e3, 0, 'claude-opus-5-6', 1, [5, 0, 0, 0, 0])],
    days: [row('2026-12-26', 0, 'claude-opus-5-6', 1, [M, 0, 0, 0, 0], 2), row('2026-12-26', 1, 'gpt-7-nova', 0, [3 * M, 0, 0, 0, 0], 4), row('2026-12-20', 0, 'claude-opus-5-6', 0, [0, M, 0, 0, M], 1),
      row('2026-12-19', 0, 'claude-opus-5-6', 0, [M, 0, 0, 0, 0]), ['broken'], row('2026-12-26', 7, 'x', 0, [1, 1, 1, 1, 1])],
    sessions: [[7, 0, 1, 2], [7, 1, 0, 1], [30, 0, 1, 9]],
  };
  const look = (answers, range) => sums.overview(answers, { range, prices, now: NOW });

  it('shows a reported 1M variant separately with the price of the same model version', () => {
    const normal = row('2026-12-26', 0, 'claude-sonnet-5-6', 1, [M, 0, 0, 0, 0]);
    const found = look([{ days: [normal, [...normal, 1]] }], 7);
    expect(found.models.map(item => item.name)).toEqual(['Sonnet 5.6', 'Sonnet 5.6 1M']);
    expect(found.total).toMatchObject({ tokens: 2 * M, requests: 2, unpriced: 0 });
    expect(found.total.value).toBe(2 * look([{ days: [normal] }], 7).total.value);
  });
  it('takes the days of the range and nothing before them', () => {
    const found = look([answer], 7);
    expect(found.points).toHaveLength(7);
    expect([found.points[0].key, found.points.at(-1).key]).toEqual(['2026-12-20', '2026-12-26']);
    expect(found.total).toMatchObject({ tokens: 6 * M, requests: 7, sessions: 3 });
    expect(look([answer], 30).total.tokens).toBe(7 * M);
  });
  it('says of a model without a price that it is missing, and keeps its tokens', () => {
    const found = look([answer], 7);
    expect(plain(found.unpriced)).toEqual(['GPT-7 Nova']);
    expect(found.total.unpriced).toBe(3 * M);
    expect(found.total.value).toBeCloseTo(4 + 20.2);
    expect(found.models.find(({ name }) => name === 'GPT-7 Nova')).toMatchObject({ value: 0, unpriced: 3 * M, tokens: 3 * M });
  });
  it('splits into parts that together are the whole', () => {
    const { total, kinds, places, plans, days } = look([answer], 7);
    for (const name of ['tokens', 'value']) {
      const whole = list => list.reduce((sum, one) => sum + one[name], 0);
      for (const list of [Object.values(kinds), Object.values(places), plans, days]) expect(whole(list)).toBeCloseTo(total[name]);
    }
    expect(places.ours).toMatchObject({ tokens: M, sessions: 2 });
  });
  it('adds several computers up', () => {
    const [one, two] = [look([answer], 7), look([answer, answer], 7)];
    expect([two.total.tokens, two.total.sessions]).toEqual([2 * one.total.tokens, 2 * one.total.sessions]);
  });
  it('has 24 hours by the hour', () => {
    const found = look([answer], 1);
    expect(found.points).toHaveLength(24);
    expect(found.days.at(-1).tokens).toBe(5);
  });
  it('counts no sessions of a computer whose last use is out of the range by now', () => {
    const kept = { ...answer, sessions: [[1, 0, 1, 2], [7, 0, 1, 3], [7, 1, 0, 4], [30, 0, 1, 5]] };
    const later = range => sums.overview([kept], { range, prices, now: NOW + 8 * 24 * 3600e3 });
    for (const range of [1, 7]) expect(later(range).total).toMatchObject({ tokens: 0, requests: 0, sessions: 0 });
    expect(later(30).total).toMatchObject({ tokens: 7 * M, sessions: 5 });
  });
  it('keeps undated records separate and applies the same local boundaries as the chart', () => {
    const hour = Math.floor(NOW / sums.HOUR) * sums.HOUR;
    const mixed = { skipped: [[hour - 23 * sums.HOUR, 0, 1], [hour - 24 * sums.HOUR, 1, 2],
      [hour - 29 * 24 * sums.HOUR, 0, 4], [hour - 30 * 24 * sums.HOUR, 0, 8], [null, 1, 16]] };
    expect(look([mixed, answer], 1).skipped).toEqual({ inRange: 1, undated: 16 });
    expect(look([mixed], 7).skipped).toEqual({ inRange: 3, undated: 16 });
    expect(look([mixed, mixed], 30).skipped).toEqual({ inRange: 14, undated: 32 });
    expect(look([mixed], 90).skipped).toEqual({ inRange: 15, undated: 16 });
    expect(look([answer], 30).skipped).toEqual({ inRange: 0, undated: 0 });
  });
  it('is empty without an answer', () => {
    expect(look([], 30)).toMatchObject({ total: { tokens: 0, value: 0 }, plans: [], models: [] });
  });
});

describe('the models of consens', () => {
  it('are requests and tokens of the days of the range, and nothing else', () => {
    const days = [{ day: '2026-12-01', requests: 9, tokens: [1, 1, 1, 1] }, { day: '2026-12-26', requests: 2, tokens: [10, 20, 0, 5] }];
    const now = Date.parse('2026-12-26T10:00:00Z');
    expect(plain(sums.consens(days, 7, now))).toEqual({ requests: 2, tokens: 35 });
    expect(plain(sums.consens(days, 30, now))).toEqual({ requests: 11, tokens: 39 });
    expect(sums.consens(null, 7, now)).toBeNull();
  });
});

describe('the curve', () => {
  const shapes = [[0, 0, 100, 0, 0], [5, 80, 3, 3, 70, 0, 1], [0, 1, 2, 300, 299, 0], [7], [0, 0], [3, 9]];
  it('goes through every point and never leaves what lies between two of them', () => {
    for (const values of shapes) {
      const at = sums.curve(values);
      values.forEach((value, index) => expect(at(index)).toBeCloseTo(value));
      for (let x = 0; x <= values.length - 1; x += 0.05) {
        const [a, b] = [values[Math.floor(x)], values[Math.min(values.length - 1, Math.ceil(x))]];
        expect(at(x)).toBeGreaterThanOrEqual(Math.min(a, b) - 1e-9);
        expect(at(x)).toBeLessThanOrEqual(Math.max(a, b) + 1e-9);
      }
    }
  });
  // The path at rest is a Bézier with the same tangents: its handles must stay between the points too.
  it('has handles that stay between the points', () => {
    for (const values of shapes) {
      const slopes = sums.tangents(values);
      for (let index = 1; index < values.length; index++) {
        const [low, high] = [Math.min(values[index - 1], values[index]), Math.max(values[index - 1], values[index])];
        for (const handle of [values[index - 1] + slopes[index - 1] / 3, values[index] - slopes[index] / 3]) {
          expect(handle).toBeGreaterThanOrEqual(low - 1e-9);
          expect(handle).toBeLessThanOrEqual(high + 1e-9);
        }
      }
    }
  });
  it('stands under a round scale with room for all of it', () => {
    for (const most of [0.4, 7, 208, 320e6, 999, 1000, 4.6e9]) {
      const { top, lines } = sums.scale(most);
      expect(top).toBeGreaterThan(most);
      expect(lines.length).toBeGreaterThanOrEqual(2);
      expect(lines.length).toBeLessThanOrEqual(4);
      expect(lines.at(-1)).toBeLessThanOrEqual(most * 1.000001);
    }
    expect(plain(sums.scale(0))).toEqual({ top: 1, lines: [] });
  });
});
