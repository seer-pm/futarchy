/**
 * The Guided tab of a categorical market's trade panel: the trade starts
 * from what the user thinks of one answer, not from Buy or Sell.
 *
 *   - buyPnk / sellPnk: the company token is worth more / less than the
 *     market says if the answer wins. Buy or sell it in the answer's
 *     conditional pool, as the Buy/Sell tab does.
 *   - buyChance / sellChance: the answer wins / does not. Buy its currency
 *     token with the collateral in its prediction pool, or split the
 *     collateral and sell it there.
 *
 * Prediction pools can hold little, so a chance trade is offered only when a
 * trade of CHANCE_REFERENCE averages no more than CHANCE_TOLERANCE worse than
 * the answer's chance, and a trade goes out only when its own quote does too
 * (withinTolerance). Only the worse side counts: the chance is the prediction
 * pool's price, and a better average (the quoter may route through another
 * venue) is good for the trader.
 */

import { parseUnits } from 'viem';

export const CHANCE_TOLERANCE = 0.1;
export const CHANCE_REFERENCE = parseUnits('0.01', 18);

/**
 * The swap an intent sends for an answer (proposalFamily.js familyLeaves row
 * with its pools).
 * @returns {{split: 'company'|'currency'|null, tokenIn: {address: string, name: string|null},
 *   tokenOut: {address: string, name: string|null}, unit: 'company'|'currency', pool: 'conditional'|'prediction'}}
 *   split: the side split for what the wallet lacks of tokenIn, null when
 *   tokenIn is the collateral itself; unit: the collateral the amount is in
 */
export function guidedTrade(intent, leaf) {
    const collateral = { address: leaf.node.proposal.currencyToken, name: null };
    switch (intent) {
        case 'buyPnk': return { split: 'currency', tokenIn: leaf.currency, tokenOut: leaf.company, unit: 'currency', pool: 'conditional' };
        case 'sellPnk': return { split: 'company', tokenIn: leaf.company, tokenOut: leaf.currency, unit: 'company', pool: 'conditional' };
        case 'buyChance': return { split: null, tokenIn: collateral, tokenOut: leaf.currency, unit: 'currency', pool: 'prediction' };
        case 'sellChance': return { split: 'currency', tokenIn: leaf.currency, tokenOut: collateral, unit: 'currency', pool: 'prediction' };
        default: throw new Error(`Unknown intent ${intent}`);
    }
}

/**
 * What the wallet ends with for each resolution, in raw units of the
 * collateral the answer's tokens redeem for. `heldIn` is the part of
 * amountIn the wallet already held as the answer's token: it is not split
 * from the collateral, so another answer winning returns nothing for it.
 * @returns {{win: {amount: bigint, unit: 'company'|'currency'}, other: {amount: bigint, unit: string}, invalid: {amount: bigint, unit: string}}}
 */
export function guidedOutcomes(intent, { amountIn, amountOut, heldIn = 0n }) {
    const split = amountIn > heldIn ? amountIn - heldIn : 0n;
    const both = (amount, unit) => ({ other: { amount, unit }, invalid: { amount, unit } });
    switch (intent) {
        case 'buyPnk': return { win: { amount: amountOut, unit: 'company' }, ...both(split, 'currency') };
        case 'sellPnk': return { win: { amount: amountOut, unit: 'currency' }, ...both(split, 'company') };
        // Only the answer's token was bought: it pays nothing unless the answer wins
        case 'buyChance': return { win: { amount: amountOut, unit: 'currency' }, ...both(0n, 'currency') };
        // The split's other tokens pay if the answer loses, on top of what the sale gave
        case 'sellChance': return { win: { amount: amountOut, unit: 'currency' }, ...both(split + amountOut, 'currency') };
        default: throw new Error(`Unknown intent ${intent}`);
    }
}

/**
 * The average price a chance trade gets, in collateral per answer token:
 * paid per token bought, or received per token sold.
 */
export function chancePrice(intent, amountIn, amountOut) {
    const [paid, got] = [Number(amountIn), Number(amountOut)];
    if (!(paid > 0) || !(got > 0)) return null;
    return intent === 'buyChance' ? paid / got : got / paid;
}

/** Whether a chance trade's average price is no more than the tolerance worse than the answer's chance. */
export function withinTolerance(intent, price, chance, tolerance = CHANCE_TOLERANCE) {
    if (price === null || !(chance > 0)) return false;
    return intent === 'buyChance' ? price <= chance * (1 + tolerance) : price >= chance * (1 - tolerance);
}
