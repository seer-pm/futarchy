/**
 * The Guided tab of the categorical trade panel (src/utils/guidedTrade.js):
 * the swap each intent sends, what each resolution leaves the wallet with,
 * and when a chance trade is close enough to the answer's chance to offer.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseUnits } from 'viem';
import { chancePrice, chanceReference, guidedOutcomes, guidedTrade, withinTolerance } from '../../src/utils/guidedTrade.js';
import { familyLeaves } from '../../src/utils/proposalFamily.js';

const units = (value) => parseUnits(String(value), 18);
const addr = (n) => `0x${n.toString(16).padStart(40, '0')}`;

// One categorical proposal, PNK/WETH, with three answers and INVALID
const PNK = addr(1);
const WETH = addr(2);
const outcome = (i, label) => ({ label, company: { address: addr(100 + i), name: `${label}_PNK` }, currency: { address: addr(200 + i), name: `${label}_WETH` } });
const root = {
    proposal: {
        address: addr(9),
        companyToken: PNK,
        currencyToken: WETH,
        outcomes: [outcome(0, 'A'), outcome(1, 'B'), outcome(2, 'C')],
        invalid: outcome(3, 'INVALID'),
    },
    children: new Map(),
    parent: null,
    depth: 0,
};
const family = { root };
const leaves = familyLeaves(family).map((leaf) => ({ ...leaf, conditional: { address: addr(300) } }));
const [A] = leaves;

test('a chance trade swaps the collateral and the answer currency token; selling splits first', () => {
    assert.deepEqual(guidedTrade('buyChance', A).tokenIn.address, WETH);
    assert.equal(guidedTrade('buyChance', A).split, null);
    assert.equal(guidedTrade('sellChance', A).tokenIn, A.currency);
    assert.equal(guidedTrade('sellChance', A).split, 'currency');
    assert.equal(guidedTrade('sellPnk', A).tokenOut, A.currency);
});

test('only what is split comes back if another answer wins; answer tokens already held pay nothing', () => {
    const sold = guidedOutcomes('sellPnk', { amountIn: units(10000), amountOut: units(0.06), heldIn: units(4000) });
    assert.deepEqual(sold.win, { amount: units(0.06), unit: 'currency' });
    assert.deepEqual(sold.other, { amount: units(6000), unit: 'company' });
    assert.deepEqual(sold.invalid, { amount: units(6000), unit: 'company' });
});

test('a chance bought pays only if its answer wins; a chance sold keeps the sale either way', () => {
    const bought = guidedOutcomes('buyChance', { amountIn: units(0.1), amountOut: units(0.24) });
    assert.equal(bought.win.amount, units(0.24));
    assert.equal(bought.other.amount, 0n);
    assert.equal(bought.invalid.amount, 0n);
    const sold = guidedOutcomes('sellChance', { amountIn: units(0.1), amountOut: units(0.03) });
    assert.equal(sold.win.amount, units(0.03));
    assert.equal(sold.other.amount, units(0.13));
    assert.equal(sold.invalid.amount, units(0.13));
    // Selling 0.04 A_WETH already held plus 0.06 split: the held part is not split, so it does not come back
    const soldHeld = guidedOutcomes('sellChance', { amountIn: units(0.1), amountOut: units(0.03), heldIn: units(0.04) });
    assert.equal(soldHeld.other.amount, units(0.09));
    assert.equal(soldHeld.invalid.amount, units(0.09));
});

test('the chance check trades about $30 of the collateral, whatever it is', () => {
    // From the collateral's USD price, to two significant digits
    assert.equal(chanceReference(3000, 'WETH'), units(0.01));
    assert.equal(chanceReference(3700, 'WETH'), units(0.0081));
    assert.equal(chanceReference(1.2, 'sDAI'), units(25));
    // Without a price: the listed amount of the collateral, matched by symbol in any case
    assert.equal(chanceReference(undefined, 'sDAI'), units(25));
    assert.equal(chanceReference(null, 'GNO'), units(0.4));
    assert.equal(chanceReference(0, 'weth'), units(0.02));
    // A collateral the table does not list: 0.01 of it
    assert.equal(chanceReference(null, 'USDS'), units(0.01));
});

test('a chance trade passes when its average is at most 10% worse than the chance, in the right direction', () => {
    const buy = (paid, got) => withinTolerance('buyChance', chancePrice('buyChance', units(paid), units(got)), 0.35);
    const sell = (sold, got) => withinTolerance('sellChance', chancePrice('sellChance', units(sold), units(got)), 0.35);
    // Chance 35%: buying at 38% passes (≤ 38.5%), at 39% it does not; a cheaper buy is good for the trader
    assert.equal(buy(0.038, 0.1), true);
    assert.equal(buy(0.039, 0.1), false);
    assert.equal(buy(0.02, 0.1), true);
    // Selling at 32% passes (≥ 31.5%), at 31% it does not; a dearer sale is good for the trader
    assert.equal(sell(0.1, 0.032), true);
    assert.equal(sell(0.1, 0.031), false);
    assert.equal(sell(0.1, 0.05), true);
    // A quote that returned nothing never passes
    assert.equal(withinTolerance('buyChance', chancePrice('buyChance', units(0.01), 0n), 0.35), false);
});
