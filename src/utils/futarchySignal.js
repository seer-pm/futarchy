/**
 * Futarchy signal: what the home page reads from a proposal's prices.
 *
 * The signal is the gap between the pass (YES) and fail (NO) prices of the
 * company token, as a share of the higher one:
 *   (pass − fail) / max(pass, fail) × 100
 * It comes from the TWAP over the proposal's TWAP window once that window
 * has ended, and from the last pool prices otherwise.
 *
 * The TWAP here is the arithmetic mean of hourly candle closes over the
 * window, each hour holding the last close at or before it (candles exist
 * only for hours with a swap). It approximates the on-chain TWAP the market
 * page reads.
 *
 * Pure — no imports — so it can be unit tested directly.
 */

const HOUR = 3600;

/**
 * The proposal's code, such as "GIP-150" or "EIP-8363", from its title
 * ("if GIP-150 is approved?"). Null when the title carries none.
 */
export function proposalCode(...titles) {
    for (const t of titles) {
        const m = /\b([A-Z][A-Z0-9]*-\d+)\b/.exec(String(t || ''));
        if (m) return m[1];
    }
    return null;
}

/** (pass − fail) / max(pass, fail) × 100, or null without two positive prices */
export function gapPct(pass, fail) {
    if (pass === null || pass === undefined || fail === null || fail === undefined) return null;
    const y = Number(pass), n = Number(fail);
    if (!Number.isFinite(y) || !Number.isFinite(n)) return null;
    const max = Math.max(y, n);
    return max > 0 ? ((y - n) / max) * 100 : null;
}

/**
 * Mean of hourly closes over [startUnix, endUnix), forward-filled.
 *
 * @param {Array<{periodStartUnix: string|number, close: string|number}>} candles
 *   hourly candles, any order; include the last one before the window so the
 *   first hours have a price
 * @returns {number|null} null when no hour in the window has a price
 */
export function twapFromCandles(candles, startUnix, endUnix) {
    const rows = (candles || [])
        .map(c => [Number(c.periodStartUnix), Number(c.close)])
        .filter(([t, v]) => Number.isFinite(t) && Number.isFinite(v))
        .sort((a, b) => a[0] - b[0]);
    let i = 0, last = null, sum = 0, hours = 0;
    for (let h = startUnix; h < endUnix; h += HOUR) {
        while (i < rows.length && rows[i][0] <= h) last = rows[i++][1];
        if (last === null) continue;
        sum += last;
        hours += 1;
    }
    return hours ? sum / hours : null;
}

/**
 * The proposal's TWAP window from its metadata, in Unix seconds, or null.
 * twapStartTimestamp (seconds) and twapDurationHours (default 24).
 */
export function twapWindow(metadata = {}) {
    const start = Number(metadata.twapStartTimestamp);
    if (!Number.isFinite(start) || start <= 0) return null;
    const hours = Number(metadata.twapDurationHours);
    const duration = (Number.isFinite(hours) && hours > 0 ? hours : 24) * HOUR;
    return { startUnix: Math.floor(start), endUnix: Math.floor(start) + duration };
}

export const RULES = {
    advisory_two_way: 'Advisory, two-way',
    advisory_three_way_band: 'Advisory with a band',
    binding_test_pass_gte_fail: 'Binding test',
};

/**
 * The proposal's decision rule from metadata.twapRule and metadata.twapBand
 * (a fraction: 0.01 is ±1%). type is null when no known rule is recorded.
 */
export function ruleOf(metadata = {}) {
    const type = Object.prototype.hasOwnProperty.call(RULES, metadata.twapRule) ? metadata.twapRule : null;
    const band = Number(metadata.twapBand);
    return {
        type,
        // Percent, like the signal; only a three-way rule has a band
        band: type === 'advisory_three_way_band' && Number.isFinite(band) && band > 0 ? band * 100 : 0,
    };
}

/**
 * What the market advised under the rule: 'pass', 'fail', 'neither' (inside
 * the band), or null when there is no rule or no signal.
 */
export function adviceOf(signal, rule) {
    if (signal === null || signal === undefined || !rule?.type) return null;
    switch (rule.type) {
        case 'binding_test_pass_gte_fail':
            return signal >= 0 ? 'pass' : 'fail';
        case 'advisory_three_way_band':
            return signal > rule.band ? 'pass' : signal < -rule.band ? 'fail' : 'neither';
        default:
            return signal > 0 ? 'pass' : signal < 0 ? 'fail' : 'neither';
    }
}

/**
 * The DAO went against a signal of 1% or more: it rejected a proposal the
 * market priced higher if passed, or passed one priced higher if rejected.
 *
 * @param {number|null} signal
 * @param {'yes'|'no'|null} outcome
 */
export function wentAgainst(signal, outcome) {
    if (signal === null || signal === undefined || Math.abs(signal) < 1) return false;
    return (signal > 0 && outcome === 'no') || (signal < 0 && outcome === 'yes');
}

/**
 * Hourly [time, value] steps of a candle series, ascending, for charting:
 * one point per candle, each holding until the next.
 */
export function candleSeries(candles) {
    return (candles || [])
        .map(c => [Number(c.periodStartUnix), Number(c.close)])
        .filter(([t, v]) => Number.isFinite(t) && Number.isFinite(v))
        .sort((a, b) => a[0] - b[0]);
}

/**
 * The gap at every time either series moves, each side holding its last
 * price. Starts once both sides have one.
 */
export function gapSeries(pass, fail) {
    const times = [...new Set([...pass, ...fail].map(p => p[0]))].sort((a, b) => a - b);
    const out = [];
    let i = 0, j = 0, y = null, n = null;
    for (const t of times) {
        while (i < pass.length && pass[i][0] <= t) y = pass[i++][1];
        while (j < fail.length && fail[j][0] <= t) n = fail[j++][1];
        const g = y !== null && n !== null ? gapPct(y, n) : null;
        if (g !== null) out.push([t, g, y, n]);
    }
    return out;
}

/** "+0.98%", "−1.83%", "level" for exactly 0, "<0.01%" for a hair either way */
export function formatSignal(v, digits = 2) {
    if (v === null || v === undefined || !Number.isFinite(v)) return 'no prices';
    if (v === 0) return 'level';
    if (Math.abs(v) < 0.005) return '<0.01%';
    const t = Math.abs(v).toFixed(digits);
    return (Number(t) === 0 ? '' : v > 0 ? '+' : '−') + t + '%';
}

/* Symlog axis for the signal chart: linear inside ±3%, log-compressed beyond */
export const SIGNAL_LINEAR = 3;
export function symlog(v) {
    const a = Math.abs(v);
    return a <= SIGNAL_LINEAR ? v : Math.sign(v) * (SIGNAL_LINEAR + SIGNAL_LINEAR * Math.log10(a / SIGNAL_LINEAR));
}
export function unsymlog(s) {
    const a = Math.abs(s);
    return a <= SIGNAL_LINEAR ? s : Math.sign(s) * SIGNAL_LINEAR * Math.pow(10, (a - SIGNAL_LINEAR) / SIGNAL_LINEAR);
}
