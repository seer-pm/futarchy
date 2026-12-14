const SUBSCRIPT = '₀₁₂₃₄₅₆₇₈₉';

/**
 * A price under 0.001, such as PNK in WETH (0.000005395), with four
 * significant digits. From four zeros after the point on, the zeros are
 * counted in a subscript, as GeckoTerminal and DexScreener show them:
 * 0.000005395 → 0.0₅5395. Fewer zeros stay as they are: 0.0009996.
 *
 * @param {number} value a price, 0 < |value| < 0.001
 * @returns {string}
 */
export function formatSmallPrice(value) {
    const sign = value < 0 ? '-' : '';
    const digits = Math.abs(value).toLocaleString('en-US', {
        minimumSignificantDigits: 4, maximumSignificantDigits: 4, useGrouping: false,
    });
    const match = /^0\.(0+)(\d+)$/.exec(digits);
    if (!match || match[1].length < 4) return `${sign}${digits}`;
    const zeros = [...String(match[1].length)].map((digit) => SUBSCRIPT[digit]).join('');
    return `${sign}0.0${zeros}${match[2]}`;
}

/**
 * The full price for a tooltip, since a formatted price drops digits.
 *
 * @param {number | null | undefined} value
 * @returns {string | undefined}
 */
export function priceTitle(value) {
    return Number.isFinite(value) ? String(value) : undefined;
}
