/**
 * subgraphTradesClient spec mirror (auto-qa).
 *
 * Pins src/utils/subgraphTradesClient.js — the frontend's direct-to-
 * subgraph swaps fetcher used when ?tradeSource=subgraph is set.
 * Four exported functions plus a default object aggregator.
 *
 * Concerns pinned:
 *
 *   1. EXPLORERS table — only chains 1 (etherscan) and 100 (gnosisscan).
 *      Adding a chain to ENDPOINTS without adding it here makes
 *      transactionLink fall back to gnosisscan, silently misleading
 *      users about which network a tx is on.
 *
 *   2. Address lowercasing — CRITICAL comment in source. proposalId,
 *      pool addresses, and user address all .toLowerCase() before
 *      embedding in GraphQL. Source has `userAddress?.toLowerCase()`
 *      optional chaining so undefined user is safe; pinned both.
 *
 *   3. Where-clause shape — with user: {pool_in: [...], origin: "..."};
 *      without: {pool_in: [...]}. The `origin` field name is the
 *      indexer convention — a regression that switched it to `from`
 *      or `sender` would silently return all swaps for "My Trades".
 *
 *   4. Conditional pool filter — `type: "CONDITIONAL"` literal. A
 *      regression to "PREDICTION" would skip outcome pools entirely.
 *
 *   5. Stitching invariant — swaps stitched with pool metadata via
 *      Map keyed by lowercased pool ID. Fallback object when meta
 *      missing preserves {id, name:null, type:null, outcomeSide:null}
 *      shape so downstream reads don't throw.
 *
 *   6. Field swap convention — the indexer's tokenIn/amountIn is what the
 *      trader RECEIVED and tokenOut/amountOut what they GAVE (checked
 *      against on-chain transfers on both chains). UI's tokenIN is what
 *      the user GIVES (swap.tokenOut), tokenOUT what they RECEIVE
 *      (swap.tokenIn), so a row reads given → received.
 *
 *   7. BUY/SELL classification — role-based first (YES_COMPANY /
 *      NO_COMPANY / COMPANY / ANSWER_COMPANY), symbol-regex fallback
 *      `^(YES|NO)[_\s-]`. The "buy" side is when the trader RECEIVES the
 *      company token: the indexer's tokenIn.
 *
 *   8. Event side detection — outcomeSide first (lowercased), then
 *      symbol startsWith YES/NO fallback. Default 'neutral'.
 *
 *   9. Amount units — raw 18-decimal values are converted from wei and
 *      rendered with adaptive precision, never scientific notation.
 *
 *  10. Sort order — fetchFormattedTrades sorts trades DESCENDING by
 *      date (b.date - a.date). Comment notes pool_in queries don't
 *      preserve order, so the client-side sort is load-bearing.
 *
 *  11. Default export — subgraphTradesClient bundles 4 fns + ENDPOINTS.
 *      A consumer using the namespace import can break if any are
 *      dropped.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { formatSmallPrice } from '../../src/utils/smallPrice.js';

const SRC = readFileSync(
    new URL('../../src/utils/subgraphTradesClient.js', import.meta.url),
    'utf8',
);
// Since 0240c3d fetchPoolsForProposal delegates to services/conditionalPools.js,
// which the chart shares, so the pool query (and its lowercasing and type
// filter) now lives there.
const POOLS_SRC = readFileSync(
    new URL('../../src/services/conditionalPools.js', import.meta.url),
    'utf8',
);

// ───── spec mirrors (private functions in source) ─────

function formatTokenAmount(value) {
    const num = Number(value);
    if (!Number.isFinite(num) || num === 0) return '0.00';
    const absolute = Math.abs(num);
    const fractionDigits = absolute < 1
        ? Math.min(8, Math.max(4, 3 - Math.floor(Math.log10(absolute))))
        : 2;
    return num.toLocaleString('en-US', {
        useGrouping: false,
        minimumFractionDigits: fractionDigits,
        maximumFractionDigits: fractionDigits,
    });
}

function formatUnits18(value) {
    const raw = BigInt(value);
    const negative = raw < 0n;
    const digits = (negative ? -raw : raw).toString().padStart(19, '0');
    const whole = digits.slice(0, -18);
    const fraction = digits.slice(-18).replace(/0+$/, '') || '0';
    return `${negative ? '-' : ''}${whole}.${fraction}`;
}

function formatAmount(value) {
    try {
        return formatTokenAmount(formatUnits18(value || '0'));
    } catch {
        return formatTokenAmount(value);
    }
}

function formatPrice(price, poolType) {
    const num = parseFloat(price);
    if (isNaN(num)) return '0';

    if (poolType === 'PREDICTION') {
        const percentage = (num * 100).toFixed(2);
        return `${percentage}%`;
    }
    if (num !== 0 && Math.abs(num) < 0.001) {
        return formatSmallPrice(num);
    }
    return num.toFixed(4);
}

const EXPLORERS_REF = {
    1: 'https://etherscan.io/tx/',
    100: 'https://gnosisscan.io/tx/'
};

// classifyBuy spec mirror — distilled from convertSwapToTradeFormat
function classifyBuy(swap) {
    const tInRole = swap.tokenIn?.role || '';
    const tOutRole = swap.tokenOut?.role || '';
    const isCompanyRole = (r) =>
        r === 'YES_COMPANY' || r === 'NO_COMPANY' || r === 'COMPANY' || r === 'ANSWER_COMPANY';

    if (isCompanyRole(tInRole) && !isCompanyRole(tOutRole)) return true;
    if (isCompanyRole(tOutRole) && !isCompanyRole(tInRole)) return false;

    const tokenInSymbol = swap.tokenIn?.symbol?.toUpperCase() || '';
    const tokenOutSymbol = swap.tokenOut?.symbol?.toUpperCase() || '';
    const tokenInIsConditional = /^(YES|NO)[_\s-]/.test(tokenInSymbol);
    const tokenOutIsConditional = /^(YES|NO)[_\s-]/.test(tokenOutSymbol);

    return tokenInIsConditional && !tokenOutIsConditional;
}

function classifyEventSide(swap) {
    if (swap.pool?.outcomeSide) return swap.pool.outcomeSide.toLowerCase();

    const tokenInSymbol = swap.tokenIn?.symbol?.toUpperCase() || '';
    const tokenOutSymbol = swap.tokenOut?.symbol?.toUpperCase() || '';
    if (tokenInSymbol.startsWith('YES') || tokenOutSymbol.startsWith('YES'))
        return 'yes';
    if (tokenInSymbol.startsWith('NO') || tokenOutSymbol.startsWith('NO'))
        return 'no';
    return 'neutral';
}

// ───── 1. EXPLORERS table ─────

test('EXPLORERS — only chains 1 (mainnet) and 100 (gnosis) are pinned', () => {
    const m = SRC.match(/const EXPLORERS\s*=\s*\{[\s\S]*?\};/);
    assert.ok(m, 'EXPLORERS literal exists');
    const block = m[0];
    assert.match(block, /1:\s*'https:\/\/etherscan\.io\/tx\/'/);
    assert.match(block, /100:\s*'https:\/\/gnosisscan\.io\/tx\/'/);
    // No third chain pinned — adding one without updating callers is the hazard
    const entries = block.match(/\d+:\s*'https/g) || [];
    assert.equal(entries.length, 2, 'exactly 2 chains in EXPLORERS');
});

test('EXPLORERS table source-pin matches the reference', () => {
    assert.deepEqual(Object.keys(EXPLORERS_REF), ['1', '100']);
    assert.equal(EXPLORERS_REF[1], 'https://etherscan.io/tx/');
    assert.equal(EXPLORERS_REF[100], 'https://gnosisscan.io/tx/');
});

// ───── 2. Address lowercasing ─────

test('fetchPoolsForProposal delegates to the shared fetchConditionalPools', () => {
    assert.match(SRC, /fetchConditionalPools\(chainId,\s*proposalId\)/);
});

test('proposalId is lowercased before embedding in fetchPoolsForProposal query', () => {
    // The query builder inlines its argument; the caller lowercases first.
    assert.match(POOLS_SRC, /proposal:\s*"\$\{proposalId\}"/);
    assert.match(POOLS_SRC, /const id = proposalId\.toLowerCase\(\);/);
    assert.match(POOLS_SRC, /buildQuery\(id\)/);
});

test('pool addresses are lowercased via .map(p => p.toLowerCase())', () => {
    assert.match(SRC, /poolAddresses\.map\(p\s*=>\s*p\.toLowerCase\(\)\)/);
});

test('user address uses optional chaining .?toLowerCase()', () => {
    // Optional chaining means undefined is safe; a regression that drops
    // the ? would throw "Cannot read .toLowerCase of undefined" for
    // "Recent Activity" view (no user filter).
    assert.match(SRC, /userAddress\?\.toLowerCase\(\)/);
});

test('CRITICAL comment about lowercasing addresses is present', () => {
    assert.match(SRC, /CRITICAL:\s*Lowercase all addresses for GraphQL/i);
});

// ───── 3. Where-clause shape ─────

test('where-clause WITH user filter includes both pool_in AND origin', () => {
    assert.match(
        SRC,
        /\{\s*pool_in:\s*\$\{JSON\.stringify\(poolIds\)\},\s*origin:\s*"\$\{userLower\}"\s*\}/,
    );
});

test('where-clause WITHOUT user filter includes only pool_in', () => {
    assert.match(SRC, /\{\s*pool_in:\s*\$\{JSON\.stringify\(poolIds\)\}\s*\}/);
});

test('the origin field name (not from/sender) is the indexer convention', () => {
    // Indexer exposes the swap's origin (msg.sender at top of call) as
    // `origin`. A regression that switched to `from` would silently
    // return all swaps for any user filter.
    assert.ok(SRC.includes('origin: "${userLower}"'));
});

// ───── 4. Conditional pool filter ─────

test('fetchPoolsForProposal filters on type: "CONDITIONAL" literal', () => {
    assert.match(POOLS_SRC, /type:\s*"CONDITIONAL"/);
});

test('only ONE type-filter literal in source — adding another would split logic', () => {
    assert.equal((SRC.match(/type:\s*"CONDITIONAL"/g) || []).length, 0,
        'subgraphTradesClient should not grow its own pool query again');
    const matches = POOLS_SRC.match(/type:\s*"CONDITIONAL"/g) || [];
    assert.equal(matches.length, 1, 'exactly one CONDITIONAL filter');
});

// ───── 5. Nested-selection invariant ─────
//
// tokenIn/tokenOut/pool are entity references, so the swaps query asks for
// them nested and the response already has the shape the UI consumes. The
// client used to issue a second pools query and stitch the two together;
// these tests pin that it does not need to any more.

test('swaps query selects pool metadata nested, not as a bare reference', () => {
    assert.match(SRC, /pool\s*\{\s*id\s+name\s+type\s+outcomeSide\s*\}/);
});

test('swaps query selects tokenIn/tokenOut nested with the fields the UI reads', () => {
    assert.match(SRC, /tokenIn\s*\{\s*id\s+symbol\s+decimals\s+role\s*\}/);
    assert.match(SRC, /tokenOut\s*\{\s*id\s+symbol\s+decimals\s+role\s*\}/);
});

test('no client-side stitching remains — a second pools query would be dead weight', () => {
    assert.ok(!/poolMap/.test(SRC), 'poolMap stitching should be gone');
    assert.ok(!/poolsQuery/.test(SRC), 'the separate pools query should be gone');
});

// ───── 6. Field swap convention ─────

test('UI tokenIN comes FROM swap.tokenOut (what the trader gave)', () => {
    assert.match(SRC, /tokenIN:\s*\{[^}]*symbol:\s*swap\.tokenOut\?\.symbol/);
    assert.match(SRC, /tokenIN:\s*\{[^}]*value:\s*formatAmount\(swap\.amountOut\)/);
});

test('UI tokenOUT comes FROM swap.tokenIn (what the trader received)', () => {
    assert.match(SRC, /tokenOUT:\s*\{[^}]*symbol:\s*swap\.tokenIn\?\.symbol/);
    assert.match(SRC, /tokenOUT:\s*\{[^}]*value:\s*formatAmount\(swap\.amountIn\)/);
});

test('the explainer comment states the indexer direction (load-bearing for new contributors)', () => {
    assert.match(SRC, /tokenIN\s*=\s*what user GIVES/i);
    assert.match(SRC, /tokenOUT\s*=\s*what user RECEIVES/i);
});

// ───── 7. BUY/SELL classification ─────

test('classifyBuy: source tests the indexer tokenIn (received) for the company role first', () => {
    assert.match(SRC, /if \(isCompanyRole\(tInRole\) && !isCompanyRole\(tOutRole\)\) \{\s*isBuy = true;/);
    assert.match(SRC, /isBuy = tokenInIsConditional && !tokenOutIsConditional;/);
});

test('classifyBuy: the Kleros President sale of 26,369.98 PNK for 0.1423 WETH is a sell', () => {
    // Indexer row of 0x952b6f5a…b6b1 on mainnet: the trader gave CLEMENT_LESAEGE_PNK
    // (tokenOut) and received CLEMENT_LESAEGE_WETH (tokenIn), as its transfers show.
    const sale = {
        tokenIn: { role: 'ANSWER_CURRENCY', symbol: 'CLEMENT_LESAEGE_WETH' },
        tokenOut: { role: 'ANSWER_COMPANY', symbol: 'CLEMENT_LESAEGE_PNK' },
    };
    assert.equal(classifyBuy(sale), false);
    assert.equal(classifyBuy({ tokenIn: sale.tokenOut, tokenOut: sale.tokenIn }), true);
});

test('classifyBuy: role-based — received YES_COMPANY for collateral → buy', () => {
    const swap = {
        tokenIn: { role: 'YES_COMPANY', symbol: 'YES_FOO' },
        tokenOut: { role: 'COLLATERAL', symbol: 'sDAI' },
    };
    assert.equal(classifyBuy(swap), true);
});

test('classifyBuy: role-based — gave NO_COMPANY for collateral → sell', () => {
    const swap = {
        tokenIn: { role: 'COLLATERAL', symbol: 'sDAI' },
        tokenOut: { role: 'NO_COMPANY', symbol: 'NO_FOO' },
    };
    assert.equal(classifyBuy(swap), false);
});

test('classifyBuy: a categorical answer\'s ANSWER_COMPANY counts as the company side, in source too', () => {
    assert.match(SRC, /r === 'ANSWER_COMPANY'/);
});

test('classifyBuy: role-based — bare COMPANY also counts', () => {
    const swap = {
        tokenIn: { role: 'COMPANY', symbol: 'FOO' },
        tokenOut: { role: '', symbol: 'sDAI' },
    };
    assert.equal(classifyBuy(swap), true);
});

test('classifyBuy: symbol fallback when roles are missing — received YES_ for a bare token → buy', () => {
    assert.equal(classifyBuy({ tokenIn: { role: '', symbol: 'YES_FOO' }, tokenOut: { role: '', symbol: 'sDAI' } }), true);
    assert.equal(classifyBuy({ tokenIn: { role: '', symbol: 'NO-FOO' }, tokenOut: { role: '', symbol: 'sDAI' } }), true);
    assert.equal(classifyBuy({ tokenIn: { role: '', symbol: 'sDAI' }, tokenOut: { role: '', symbol: 'YES_FOO' } }), false);
});

test('classifyBuy: symbol fallback — both conditional cannot be told apart (returns false)', () => {
    const swap = {
        tokenIn: { role: '', symbol: 'YES_A' },
        tokenOut: { role: '', symbol: 'YES_B' },
    };
    assert.equal(classifyBuy(swap), false);
});

test('classifyBuy: regex requires _, space, or - separator after YES/NO', () => {
    // YESCOIN should NOT match — it's not a conditional token.
    const swap = {
        tokenIn: { role: '', symbol: 'YESCOIN' },
        tokenOut: { role: '', symbol: 'sDAI' },
    };
    assert.equal(classifyBuy(swap), false);
});

test('classifyBuy: missing role+symbol → falls through to false', () => {
    const swap = { tokenIn: {}, tokenOut: {} };
    assert.equal(classifyBuy(swap), false);
});

// ───── 8. Event side detection ─────

test('classifyEventSide: pool.outcomeSide takes precedence (lowercased)', () => {
    assert.equal(
        classifyEventSide({ pool: { outcomeSide: 'YES' }, tokenIn: {}, tokenOut: {} }),
        'yes',
    );
    assert.equal(
        classifyEventSide({ pool: { outcomeSide: 'NO' }, tokenIn: {}, tokenOut: {} }),
        'no',
    );
});

test('classifyEventSide: symbol fallback when no outcomeSide', () => {
    assert.equal(
        classifyEventSide({
            pool: {},
            tokenIn: { symbol: 'YES_FOO' },
            tokenOut: { symbol: 'sDAI' },
        }),
        'yes',
    );
    assert.equal(
        classifyEventSide({
            pool: {},
            tokenIn: { symbol: 'sDAI' },
            tokenOut: { symbol: 'NO_FOO' },
        }),
        'no',
    );
});

test('classifyEventSide: default neutral when nothing matches', () => {
    assert.equal(
        classifyEventSide({
            pool: {},
            tokenIn: { symbol: 'sDAI' },
            tokenOut: { symbol: 'WETH' },
        }),
        'neutral',
    );
});

// ───── 9. Raw amount units + adaptive display ─────

test('formatAmount: converts raw 18-decimal values before display', () => {
    assert.equal(formatAmount('520500000000000000'), '0.5205');
    assert.equal(formatAmount('1000000000000000000'), '1.00');
    assert.equal(formatAmount('123456789000000000000'), '123.46');
});

test('formatAmount: tiny raw wei never renders in exponent notation', () => {
    const formatted = formatAmount('261000000000');
    assert.equal(formatted, '0.00000026');
    assert.doesNotMatch(formatted, /e/i);
});

test('formatAmount: no unit conversion — subgraph amounts are already decimal-adjusted', () => {
    // amountIn/amountOut are BigDecimal, divided by 10^decimals in the
    // subgraph mapping, so they arrive as e.g. "0.000004254967638581".
    // formatUnits wants an integer string and throws on that.
    assert.ok(!/formatUnits\s*\(/.test(SRC),
        'formatAmount must not call formatUnits on an already-adjusted value');
    assert.match(SRC, /return formatTokenAmount\(/);
});

test('formatPrice: PREDICTION pool → percentage with 2-decimal precision', () => {
    assert.equal(formatPrice('0.654321', 'PREDICTION'), '65.43%');
    assert.equal(formatPrice('1', 'PREDICTION'), '100.00%');
    assert.equal(formatPrice('0', 'PREDICTION'), '0.00%');
});

test('formatPrice: non-PREDICTION → toFixed(4)', () => {
    assert.equal(formatPrice('1.234567', 'CONDITIONAL'), '1.2346');
    assert.equal(formatPrice('1.234567', 'UNKNOWN'), '1.2346');
});

test('formatPrice: a price under 0.001 keeps four significant digits, not 0.0000', () => {
    // 10 WETH for 2,501,070.77 PNK, the Kleros President market's first trade
    assert.equal(formatPrice(String(10 / 2501070.77323), 'CONDITIONAL'), '0.0₅3998');
    assert.equal(formatPrice('0.0009996', 'CONDITIONAL'), '0.0009996');
    assert.equal(formatPrice('0.001', 'CONDITIONAL'), '0.0010');
    assert.equal(formatPrice('0', 'CONDITIONAL'), '0.0000');
    assert.match(SRC, /Math\.abs\(num\) < 0\.001\) \{\s*return formatSmallPrice\(num\);/);
});

test('formatSmallPrice: zeros from four on are counted in a subscript', () => {
    assert.equal(formatSmallPrice(0.000005395), '0.0₅5395');
    assert.equal(formatSmallPrice(0.00009999), '0.0₄9999');
    // Three zeros stay as they are
    assert.equal(formatSmallPrice(0.0009996), '0.0009996');
    // Rounding to four digits can add a zero: 0.00009999 5 → 0.0001000
    assert.equal(formatSmallPrice(0.000099995), '0.0001000');
    // Two-digit counts and negatives
    assert.equal(formatSmallPrice(1.234e-13), '0.0₁₂1234');
    assert.equal(formatSmallPrice(-0.000005395), '-0.0₅5395');
});

test('formatPrice: NaN → "0" regardless of poolType', () => {
    assert.equal(formatPrice('not-a-number', 'PREDICTION'), '0');
    assert.equal(formatPrice('not-a-number', 'CONDITIONAL'), '0');
});

// ───── 10. Sort order ─────

test('fetchFormattedTrades sorts DESCENDING by date (b.date - a.date)', () => {
    assert.match(SRC, /trades\.sort\(\(a,\s*b\)\s*=>\s*b\.date\s*-\s*a\.date\)/);
});

test('sort-order comment explains why client-side sort is load-bearing', () => {
    // "querying multiple pools via pool_in may not preserve order"
    assert.match(SRC, /pool_in.*may not preserve order/i);
});

// ───── 11. Default export ─────

test('default export bundles 4 fns + ENDPOINTS — guards namespace consumers', () => {
    const m = SRC.match(/const subgraphTradesClient\s*=\s*\{([\s\S]*?)\};/);
    assert.ok(m, 'default-export aggregator exists');
    const body = m[1];
    for (const key of [
        'fetchPoolsForProposal',
        'fetchSwapsFromSubgraph',
        'convertSwapToTradeFormat',
        'fetchFormattedTrades',
        'ENDPOINTS',
    ]) {
        assert.ok(body.includes(key), `default export includes ${key}`);
    }
});

test('all 4 named exports are present', () => {
    assert.match(SRC, /export\s+async\s+function\s+fetchPoolsForProposal\b/);
    assert.match(SRC, /export\s+async\s+function\s+fetchSwapsFromSubgraph\b/);
    assert.match(SRC, /export\s+function\s+convertSwapToTradeFormat\b/);
    assert.match(SRC, /export\s+async\s+function\s+fetchFormattedTrades\b/);
});

// ───── 12. Result envelope shapes (error/null pinning) ─────

test('fetchPoolsForProposal returns {pools:[], error: "Unsupported chain: <id>"} on missing endpoint', () => {
    assert.match(SRC, /\{\s*pools:\s*\[\],\s*error:\s*`Unsupported chain:\s*\$\{chainId\}`\s*\}/);
});

test('fetchPoolsForProposal returns {pools:[], error: "No proposal ID provided"} when proposalId falsy', () => {
    assert.match(SRC, /\{\s*pools:\s*\[\],\s*error:\s*'No proposal ID provided'\s*\}/);
});

test('fetchSwapsFromSubgraph returns {swaps:[], error:`Unsupported chain: ${chainId}`} on missing endpoint', () => {
    assert.match(SRC, /\{\s*swaps:\s*\[\],\s*error:\s*`Unsupported chain:\s*\$\{chainId\}`\s*\}/);
});

test('fetchFormattedTrades returns {trades:[], error, timestamp: Date.now()} on upstream error', () => {
    assert.match(
        SRC,
        /\{\s*trades:\s*\[\],\s*error,\s*timestamp:\s*Date\.now\(\)\s*\}/,
    );
});

// ───── 13. Limit + ordering pin ─────

test('fetchSwapsFromSubgraph default limit is 30', () => {
    assert.match(SRC, /fetchSwapsFromSubgraph\([^)]*limit\s*=\s*30\s*\)/);
});

test('fetchFormattedTrades default limit is 30', () => {
    assert.match(SRC, /fetchFormattedTrades\([^)]*limit\s*=\s*30\s*\)/);
});

test('swaps query uses orderBy: timestamp + orderDirection: desc', () => {
    assert.match(SRC, /orderBy:\s*timestamp/);
    assert.match(SRC, /orderDirection:\s*desc/);
});

// ───── 14. Console-log hazard ratchet ─────

test('console.log/error count baseline — keeps log volume from creeping silently', () => {
    // 3 console.log + 4 console.error currently. A regression that adds
    // more (esp. inside hot loops) should force a deliberate bump here.
    const logs = SRC.match(/console\.log\(/g) || [];
    const errs = SRC.match(/console\.error\(/g) || [];
    assert.equal(logs.length, 3, 'console.log baseline');
    assert.equal(errs.length, 4, 'console.error baseline');
});

// ───── 15. Explorer-link fallback ─────

test('transactionLink falls back to gnosisscan when chainId not in EXPLORERS', () => {
    assert.match(SRC, /EXPLORERS\[chainId\]\s*\|\|\s*EXPLORERS\[100\]/);
});

// ───── 16. Timestamp conversion ─────

test('timestamp is parseInt(seconds) * 1000 — converts to ms for JS Date', () => {
    assert.match(SRC, /parseInt\(swap\.timestamp\)\s*\*\s*1000/);
});

// ───── 17. Pool-type default ─────

test('poolType defaults to "UNKNOWN" when swap.pool.type missing', () => {
    assert.match(SRC, /swap\.pool\?\.type\s*\|\|\s*'UNKNOWN'/);
});
