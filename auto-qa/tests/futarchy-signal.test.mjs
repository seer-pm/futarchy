/**
 * Futarchy signal test (auto-qa).
 *
 * The home page reads every proposal through src/utils/futarchySignal.js:
 * the gap between pass and fail prices, the TWAP over the proposal's window
 * (hourly candles, forward-filled), and what its decision rule advised.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const source = await readFile(resolve(here, '../../src/utils/futarchySignal.js'), 'utf8');
const { proposalCode, gapPct, twapFromCandles, twapWindow, ruleOf, adviceOf, wentAgainst } =
    await import(`data:text/javascript;charset=utf-8,${encodeURIComponent(source)}`);

const H = 3600;

test('gapPct is the difference as a share of the higher price', () => {
    assert.equal(gapPct(2, 1), 50);
    assert.equal(gapPct(1, 2), -50);
    assert.equal(gapPct(0, 0), null);
    assert.equal(gapPct(null, 1), null);
});

test('twapFromCandles holds each close until the next candle, including one from before the window', () => {
    // Hours 0..3 read 5 (held from before), 20, 20, 20; the candle at the end is outside
    const candles = [
        { periodStartUnix: String(H), close: '20' },
        { periodStartUnix: String(-H), close: '5' },
        { periodStartUnix: String(4 * H), close: '1000' },
    ];
    assert.equal(twapFromCandles(candles, 0, 4 * H), 16.25);
});

test('twapFromCandles skips hours before the first price and returns null without one', () => {
    assert.equal(twapFromCandles([{ periodStartUnix: 2 * H, close: 8 }], 0, 4 * H), 8);
    assert.equal(twapFromCandles([], 0, 4 * H), null);
});

test('twapWindow starts at twapStartTimestamp and lasts twapDurationHours, 24 by default', () => {
    assert.deepEqual(twapWindow({ twapStartTimestamp: '1000', twapDurationHours: 48 }), { startUnix: 1000, endUnix: 1000 + 48 * H });
    assert.deepEqual(twapWindow({ twapStartTimestamp: 1000 }), { startUnix: 1000, endUnix: 1000 + 24 * H });
    assert.equal(twapWindow({}), null);
});

test('ruleOf turns the band fraction into percent, for band rules only', () => {
    assert.deepEqual(ruleOf({ twapRule: 'advisory_three_way_band', twapBand: 0.01 }), { type: 'advisory_three_way_band', band: 1 });
    assert.deepEqual(ruleOf({ twapRule: 'advisory_two_way', twapBand: 0.01 }), { type: 'advisory_two_way', band: 0 });
    assert.deepEqual(ruleOf({ twapRule: 'something_else' }), { type: null, band: 0 });
});

test('adviceOf: a band rule advises neither inside the band, edges included', () => {
    const rule = ruleOf({ twapRule: 'advisory_three_way_band', twapBand: 0.01 });
    assert.equal(adviceOf(1, rule), 'neither');
    assert.equal(adviceOf(-1, rule), 'neither');
    assert.equal(adviceOf(1.01, rule), 'pass');
    assert.equal(adviceOf(-1.01, rule), 'fail');
});

test('adviceOf: the binding test passes a level market; two-way advises neither on it', () => {
    assert.equal(adviceOf(0, { type: 'binding_test_pass_gte_fail', band: 0 }), 'pass');
    assert.equal(adviceOf(-0.01, { type: 'binding_test_pass_gte_fail', band: 0 }), 'fail');
    assert.equal(adviceOf(0, { type: 'advisory_two_way', band: 0 }), 'neither');
    assert.equal(adviceOf(2, { type: null, band: 0 }), null);
});

test('wentAgainst needs a signal of 1% or more against the outcome', () => {
    assert.equal(wentAgainst(1, 'no'), true);
    assert.equal(wentAgainst(-1.5, 'yes'), true);
    assert.equal(wentAgainst(0.99, 'no'), false);
    assert.equal(wentAgainst(2, 'yes'), false);
    assert.equal(wentAgainst(-2, null), false);
});

test('proposalCode reads the code from the first title that has one', () => {
    assert.equal(proposalCode('if GIP-150 is approved?'), 'GIP-150');
    assert.equal(proposalCode('What will the price be', 'if KIP-90 passes?'), 'KIP-90');
    assert.equal(proposalCode('if Jensen Huang ceases to be CEO?'), null);
});
