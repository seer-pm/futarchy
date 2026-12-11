/**
 * Adding liquidity to a market's pool (auto-qa).
 *
 * Imports the real src/utils/poolLiquidity.js against fake viem clients. The
 * add-liquidity dialog deposits tokens the wallet already holds into the
 * market's Swapr (Gnosis) or Uniswap V3 (Ethereum, 0.05%) pool. These are its
 * rules: prices are token A in token B whichever token the pool holds first,
 * the mint is the right call for each chain's position manager, the position
 * manager is approved for exactly what the mint can pull, and a short balance
 * sends nothing. The wallet's positions are read from either position
 * manager's layout, and removing one takes out the chosen share with its fees,
 * burning the NFT only when it takes everything.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeFunctionData, erc20Abi, parseAbi } from 'viem';
import { TickMath, nearestUsableTick } from '@uniswap/v3-sdk';
import {
    LiquidityRangeTooNarrowError,
    addLiquidity,
    currentPrice,
    depositSides,
    isInRange,
    managePosition,
    mintAmounts,
    newPool,
    pairedAmounts,
    positionAmounts,
    positionsInPool,
    rangeToTicks,
    UnprotectedRemovalError,
    isDepositPool,
    readLiquidityPools,
    readPositions,
    removeCall,
    tickToPrice,
} from '../../src/utils/poolLiquidity.js';

// The widest range the pool accepts, as positions opened outside the app can have
const fullRangeTicks = (pool) => ({
    tickLower: nearestUsableTick(TickMath.MIN_TICK, pool.tickSpacing),
    tickUpper: nearestUsableTick(TickMath.MAX_TICK, pool.tickSpacing),
});

const ACCOUNT = '0x00000000000000000000000000000000000000ee';
const LOW = '0x1000000000000000000000000000000000000001';
const HIGH = '0x9000000000000000000000000000000000000009';
const POOL = '0x00000000000000000000000000000000000000b0';
const SWAPR_NFPM = '0x91fD594c46D8B01E62dBDeBed2401dde01817834';
const UNISWAP_NFPM = '0xC36442b4a4522E871399CD717aBDD847Ab11FE88';

const MINT_ABIS = parseAbi([
    'function mint((address token0, address token1, uint24 fee, int24 tickLower, int24 tickUpper, uint256 amount0Desired, uint256 amount1Desired, uint256 amount0Min, uint256 amount1Min, address recipient, uint256 deadline) params)',
    'function mint((address token0, address token1, int24 tickLower, int24 tickUpper, uint256 amount0Desired, uint256 amount1Desired, uint256 amount0Min, uint256 amount1Min, address recipient, uint256 deadline) params)',
]);

// sqrtPriceX96 for a raw price (raw token1 per raw token0)
const sqrtPriceFor = (rawPrice) => BigInt(Math.round(Math.sqrt(rawPrice) * 2 ** 48)) * 2n ** 48n;

/**
 * A pool as readLiquidityPools returns it, at `priceAinB` whole token B per
 * whole token A. With `aIsToken0` false token A is the pool's token1.
 */
function makePool({ chainId = 100, fee = chainId === 1 ? 500 : undefined, aIsToken0 = true, decimalsA = 18, decimalsB = 18, priceAinB = 120, tickSpacing = 60, balances = [0n, 0n] } = {}) {
    const [addressA, addressB] = aIsToken0 ? [LOW, HIGH] : [HIGH, LOW];
    const [dec0, dec1] = aIsToken0 ? [decimalsA, decimalsB] : [decimalsB, decimalsA];
    const price1Per0 = aIsToken0 ? priceAinB : 1 / priceAinB;
    return {
        chainId,
        pool: POOL,
        fee,
        positionManager: chainId === 1 ? UNISWAP_NFPM : SWAPR_NFPM,
        sqrtPriceX96: sqrtPriceFor(price1Per0 * 10 ** (dec1 - dec0)),
        tickSpacing,
        aIsToken0,
        tokenA: { address: addressA, symbol: 'A', decimals: decimalsA, balance: balances[0] },
        tokenB: { address: addressB, symbol: 'B', decimals: decimalsB, balance: balances[1] },
    };
}

const close = (actual, expected, relTolerance, message) =>
    assert.ok(Math.abs(actual - expected) <= Math.abs(expected) * relTolerance, `${message}: ${actual} vs ${expected}`);

function fakePublicClient({ balances = {}, allowances = {}, reads = [] } = {}) {
    return {
        async readContract({ address, functionName, args }) {
            reads.push([address, functionName, args]);
            if (functionName === 'balanceOf') return balances[address] ?? 0n;
            if (functionName === 'allowance') return allowances[address] ?? 0n;
            throw new Error(`unexpected read ${functionName}`);
        },
        async waitForTransactionReceipt({ hash }) {
            return { status: 'success', transactionHash: hash };
        },
    };
}

function fakeWalletClient({ chainId = 100 } = {}) {
    const sent = [];
    const batches = [];
    return {
        sent,
        batches,
        chain: { id: chainId },
        async getChainId() { return chainId; },
        async writeContract(request) {
            sent.push({ to: request.address, functionName: request.functionName, args: request.args });
            return `0xhash${sent.length}`;
        },
        async sendTransaction(request) {
            const { functionName, args } = decodeFunctionData({ abi: MINT_ABIS, data: request.data });
            sent.push({ to: request.to, functionName, args });
            return `0xhash${sent.length}`;
        },
        async sendCalls(request) {
            batches.push(request);
            return { id: '0xbatch' };
        },
        async waitForCallsStatus() {
            return { status: 'success', receipts: [{ status: 'success', transactionHash: '0xbatchtx' }] };
        },
    };
}

test('price — token A in token B, whichever token the pool holds first and whatever their decimals', () => {
    for (const aIsToken0 of [true, false]) {
        for (const decimalsB of [18, 6]) {
            const pool = makePool({ aIsToken0, decimalsB, priceAinB: 120 });
            close(currentPrice(pool), 120, 1e-9, `aIsToken0=${aIsToken0} decimalsB=${decimalsB}`);
        }
    }
});

test('range — a custom range is widened to the pool tick spacing and keeps its prices in token A terms', () => {
    for (const aIsToken0 of [true, false]) {
        const pool = makePool({ aIsToken0, decimalsB: 6, priceAinB: 120 });
        const ticks = rangeToTicks(pool, { minPrice: 100, maxPrice: 150 });
        assert.equal(Math.abs(ticks.tickLower % 60), 0);
        assert.equal(Math.abs(ticks.tickUpper % 60), 0);
        const [low, high] = [tickToPrice(pool, ticks.tickLower), tickToPrice(pool, ticks.tickUpper)].sort((a, b) => a - b);
        // Widened outward, by less than one 60-tick step (about 0.6%)
        assert.ok(low <= 100 && low > 100 / 1.0001 ** 60, `low ${low}`);
        assert.ok(high >= 150 && high < 150 * 1.0001 ** 60, `high ${high}`);
    }
});

test('range — rejects an empty or inverted range', () => {
    const pool = makePool();
    assert.throws(() => rangeToTicks(pool, { minPrice: '', maxPrice: '150' }));
    assert.throws(() => rangeToTicks(pool, { minPrice: 150, maxPrice: 100 }));
});

test('sides — a range above the current price of A takes only A, below it only B', () => {
    for (const aIsToken0 of [true, false]) {
        const pool = makePool({ aIsToken0, priceAinB: 120 });
        assert.deepEqual(depositSides(pool, rangeToTicks(pool, { minPrice: 130, maxPrice: 150 })), { needsA: true, needsB: false });
        assert.deepEqual(depositSides(pool, rangeToTicks(pool, { minPrice: 90, maxPrice: 110 })), { needsA: false, needsB: true });
        assert.deepEqual(depositSides(pool, fullRangeTicks(pool)), { needsA: true, needsB: true });
    }
});

test('amounts — full range takes both tokens at equal value at the current price', () => {
    for (const aIsToken0 of [true, false]) {
        const pool = makePool({ aIsToken0, decimalsB: 6, priceAinB: 120 });
        const ticks = fullRangeTicks(pool);
        const fromA = pairedAmounts(pool, ticks, 'A', 10n ** 18n);
        close(Number(fromA.amountB) / 1e6, 120, 1e-4, `B for 1 A, aIsToken0=${aIsToken0}`);
        const fromB = pairedAmounts(pool, ticks, 'B', 240n * 10n ** 6n);
        close(Number(fromB.amountA) / 1e18, 2, 1e-4, `A for 240 B, aIsToken0=${aIsToken0}`);
    }
});

test('amounts — a two-sided range too narrow for the slippage bound is refused', () => {
    const pool = makePool({ tickSpacing: 1, priceAinB: 120 });
    const ticks = rangeToTicks(pool, { minPrice: 119.99, maxPrice: 120.01 });
    assert.throws(
        () => mintAmounts(pool, ticks, { amountA: 10n ** 18n, amountB: 10n ** 21n }),
        LiquidityRangeTooNarrowError,
    );
});

test('read — Swapr pool by pair with globalState; Uniswap reads the 0.05% pool, and other tiers only for positions', async () => {
    const sqrt = sqrtPriceFor(120);
    const POOL_500 = '0x0000000000000000000000000000000000000500';
    const POOL_3000 = '0x0000000000000000000000000000000000003000';
    const POOL_10000 = '0x0000000000000000000000000000000000010000';
    for (const [chainId, stateRead, manager] of [[100, 'globalState', SWAPR_NFPM], [1, 'slot0', UNISWAP_NFPM]]) {
        for (const fees of [[], [3000]]) {
            const reads = [];
            const publicClient = {
                async readContract({ address, functionName, args }) {
                    reads.push([functionName, args]);
                    if (functionName === 'poolByPair') return POOL;
                    if (functionName === 'getPool') return { 500: POOL_500, 3000: POOL_3000, 10000: POOL_10000 }[args[2]];
                    if (functionName === 'globalState' || functionName === 'slot0') return [sqrt, 47880];
                    if (functionName === 'tickSpacing') return address === POOL_3000 ? 60 : 10;
                    if (functionName === 'symbol') return address === LOW ? 'LOW' : 'HIGH';
                    if (functionName === 'decimals') return 18;
                    if (functionName === 'balanceOf') return 7n;
                    throw new Error(`unexpected read ${functionName}`);
                },
            };
            // Token A is the pool's token1 here
            const pools = await readLiquidityPools({ publicClient, chainId, tokenA: HIGH, tokenB: LOW, account: ACCOUNT, fees });
            const names = reads.map(([name]) => name);
            assert.ok(names.includes(stateRead), names.join(','));
            if (chainId === 1) {
                assert.deepEqual(reads.filter(([name]) => name === 'getPool').map(([, args]) => args[2]), [500, ...fees]);
                assert.deepEqual(pools.map((pool) => [pool.fee, pool.pool, pool.tickSpacing]), [[500, POOL_500, 10], ...(fees.length ? [[3000, POOL_3000, 60]] : [])]);
            } else {
                assert.equal(pools.length, 1);
                assert.equal(pools[0].fee, undefined);
            }
            // Deposits go to the first pool only: Swapr's, or the 0.05% one
            assert.deepEqual(pools.map(isDepositPool), pools.map((_, index) => index === 0));
            for (const pool of pools) {
                assert.equal(pool.aIsToken0, false);
                assert.equal(pool.positionManager, manager);
                assert.equal(pool.tokenA.balance, 7n);
                close(currentPrice(pool), 1 / 120, 1e-9, 'price of the pool token1 in token0');
            }
        }
    }
});

test('read — no pool is an empty list', async () => {
    const noPool = { async readContract() { return '0x0000000000000000000000000000000000000000'; } };
    assert.deepEqual(await readLiquidityPools({ publicClient: noPool, chainId: 100, tokenA: LOW, tokenB: HIGH }), []);
    assert.deepEqual(await readLiquidityPools({ publicClient: noPool, chainId: 1, tokenA: LOW, tokenB: HIGH }), []);
});

test('range — a range the pool cannot represent is refused rather than clamped', () => {
    const pool = makePool({ tickSpacing: 1 });
    assert.throws(() => rangeToTicks(pool, { minPrice: 1e40, maxPrice: 1e41 }), /beyond the prices/);
    assert.throws(() => rangeToTicks(pool, { minPrice: 1e-45, maxPrice: 1 }), /beyond the prices/);
});

test('range — only decimal prices are taken, not other JavaScript number literals', () => {
    const pool = makePool({ tickSpacing: 1 });
    for (const [minPrice, maxPrice] of [['0x1', '0b10'], ['0.01', '0o1'], ['', '0.99'], ['0.01', 'Infinity'], ['1_0', '20']]) {
        assert.throws(() => rangeToTicks(pool, { minPrice, maxPrice }), /greater than 0/, `${minPrice}–${maxPrice}`);
    }
    assert.doesNotThrow(() => rangeToTicks(pool, { minPrice: '.01', maxPrice: '0.99' }));
    assert.doesNotThrow(() => rangeToTicks(pool, { minPrice: '1e-2', maxPrice: '9.9E-1' }));
});

test('sides — at exactly the lower bound of the range only token0 is taken', () => {
    // sqrt price exactly 1 (tick 0), range [0, 1800]
    const pool = { ...makePool({ aIsToken0: true }), sqrtPriceX96: 2n ** 96n };
    assert.deepEqual(depositSides(pool, { tickLower: 0, tickUpper: 1800 }), { needsA: true, needsB: false });
    assert.deepEqual(depositSides(pool, { tickLower: -60, tickUpper: 0 }), { needsA: false, needsB: true });
});

test('add — Swapr: exact approvals to the position manager, then a mint in pool order without a fee', async () => {
    // Token A is the pool's token1, so the mint must swap the amounts back
    const pool = makePool({ chainId: 100, aIsToken0: false, priceAinB: 120 });
    const ticks = fullRangeTicks(pool);
    const { amountA, amountB } = pairedAmounts(pool, ticks, 'A', 10n ** 18n);
    const publicClient = fakePublicClient({ balances: { [HIGH]: amountA, [LOW]: amountB } });
    const walletClient = fakeWalletClient();
    const steps = [];

    await addLiquidity({ publicClient, walletClient, account: ACCOUNT, pool, ticks, amountA, amountB, onStep: (s) => steps.push(s) });

    const [approve0, approve1, mint] = walletClient.sent;
    const expected = mintAmounts(pool, ticks, { amountA, amountB });
    assert.deepEqual([approve0.to, approve0.functionName, approve0.args], [LOW, 'approve', [SWAPR_NFPM, expected.amount0Desired]]);
    assert.deepEqual([approve1.to, approve1.functionName, approve1.args], [HIGH, 'approve', [SWAPR_NFPM, expected.amount1Desired]]);
    assert.equal(mint.to, SWAPR_NFPM);
    const params = mint.args[0];
    assert.equal('fee' in params, false);
    assert.equal(params.token0.toLowerCase(), LOW);
    assert.equal(params.token1.toLowerCase(), HIGH);
    // token0 is B, token1 is A
    assert.ok(params.amount0Desired <= amountB && params.amount0Desired > (amountB * 999n) / 1000n);
    assert.ok(params.amount1Desired <= amountA && params.amount1Desired > (amountA * 999n) / 1000n);
    assert.ok(params.amount0Min < params.amount0Desired && params.amount0Min > 0n);
    assert.equal(params.recipient.toLowerCase(), ACCOUNT);
    assert.deepEqual([params.tickLower, params.tickUpper], [ticks.tickLower, ticks.tickUpper]);
    assert.deepEqual(steps, ['approval', 'approval', 'mint', 'done']);
});

test('add — Uniswap: the mint carries the fee tier of the pool (0.05%)', async () => {
    const pool = makePool({ chainId: 1, tickSpacing: 10, priceAinB: 120 });
    const ticks = fullRangeTicks(pool);
    const { amountA, amountB } = pairedAmounts(pool, ticks, 'A', 10n ** 18n);
    const publicClient = fakePublicClient({
        balances: { [LOW]: amountA, [HIGH]: amountB },
        allowances: { [LOW]: amountA, [HIGH]: amountB },
    });
    const walletClient = fakeWalletClient({ chainId: 1 });

    await addLiquidity({ publicClient, walletClient, account: ACCOUNT, pool, ticks, amountA, amountB });

    // Allowances already cover it: no approvals
    assert.equal(walletClient.sent.length, 1);
    assert.equal(walletClient.sent[0].to, UNISWAP_NFPM);
    assert.equal(walletClient.sent[0].args[0].fee, 500);
});

const CREATE_ABIS = parseAbi([
    'function multicall(bytes[] data)',
    'function createAndInitializePoolIfNecessary(address token0, address token1, uint24 fee, uint160 sqrtPriceX96)',
    'function createAndInitializePoolIfNecessary(address token0, address token1, uint160 sqrtPriceX96)',
]);

// A chain where the pair's deposit pool is at `existing` (zero address: none) with that sqrt price
function createClient({ existing = '0x0000000000000000000000000000000000000000', sqrtPriceX96 = 0n } = {}) {
    return {
        async readContract({ functionName }) {
            if (functionName === 'getPool' || functionName === 'poolByPair') return existing;
            if (functionName === 'slot0' || functionName === 'globalState') return [sqrtPriceX96, 0];
            // Enough balance and allowance: no approvals
            if (functionName === 'balanceOf' || functionName === 'allowance') return 10n ** 30n;
            throw new Error(`unexpected read ${functionName}`);
        },
        async waitForTransactionReceipt({ hash }) { return { status: 'success', transactionHash: hash }; },
    };
}
const rawWallet = (chainId) => {
    const sent = [];
    return {
        sent,
        chain: { id: chainId },
        async getChainId() { return chainId; },
        async sendTransaction(request) { sent.push(request); return `0xhash${sent.length}`; },
    };
};

test('create — a deposit into a missing pool creates it at the starting price, in one multicall with the mint', async () => {
    for (const chainId of [100, 1]) {
        for (const aIsToken0 of [true, false]) {
            // Token B with 6 decimals: the starting price is in whole tokens, not raw units
            const tokens = {
                tokenA: { address: aIsToken0 ? LOW : HIGH, symbol: 'A', decimals: 18, balance: 0n },
                tokenB: { address: aIsToken0 ? HIGH : LOW, symbol: 'B', decimals: 6, balance: 0n },
            };
            const pool = newPool({ chainId, ...tokens }, '0.000003');
            const label = `chain ${chainId}, aIsToken0=${aIsToken0}`;
            const ticks = rangeToTicks(pool, { minPrice: '0.000002', maxPrice: '0.000004' });
            assert.ok(ticks.tickLower % (chainId === 1 ? 10 : 60) === 0, label);
            const { amountA, amountB } = pairedAmounts(pool, ticks, 'A', 10n ** 21n);
            const walletClient = rawWallet(chainId);

            await addLiquidity({ publicClient: createClient(), walletClient, account: ACCOUNT, pool, ticks, amountA, amountB });

            assert.equal(walletClient.sent.length, 1, label);
            const [tx] = walletClient.sent;
            assert.equal(tx.to, chainId === 1 ? UNISWAP_NFPM : SWAPR_NFPM, label);
            const outer = decodeFunctionData({ abi: CREATE_ABIS, data: tx.data });
            assert.equal(outer.functionName, 'multicall', label);
            const [createData, mintData] = outer.args[0];
            const create = decodeFunctionData({ abi: CREATE_ABIS, data: createData });
            const mint = decodeFunctionData({ abi: MINT_ABIS, data: mintData });
            assert.equal(create.functionName, 'createAndInitializePoolIfNecessary', label);
            assert.equal(mint.functionName, 'mint', label);
            const [token0, token1, ...rest] = create.args;
            assert.deepEqual([token0.toLowerCase(), token1.toLowerCase()], [LOW, HIGH], label);
            assert.deepEqual(chainId === 1 ? rest.slice(0, 1) : [], chainId === 1 ? [500] : [], label);
            assert.equal(mint.args[0].fee, chainId === 1 ? 500 : undefined, label);
            // The encoded price, read back from sqrtPriceX96: raw token1 per raw token0
            const sqrt = Number(rest.at(-1)) / 2 ** 96;
            const raw1Per0 = sqrt * sqrt;
            const whole1Per0 = raw1Per0 * 10 ** ((aIsToken0 ? 18 : 6) - (aIsToken0 ? 6 : 18));
            close(aIsToken0 ? whole1Per0 : 1 / whole1Per0, 0.000003, 1e-4, `${label}: starting price`);
        }
    }
    const tokens = { tokenA: { address: LOW, decimals: 18 }, tokenB: { address: HIGH, decimals: 18 } };
    for (const price of ['', '0', '0x1', '-1', 'Infinity']) {
        assert.throws(() => newPool({ chainId: 100, ...tokens }, price), /starting price/, price);
    }
});

test('create — a pool created by someone else meanwhile sends nothing; one without a price is initialized', async () => {
    const tokens = { tokenA: { address: LOW, symbol: 'A', decimals: 18, balance: 0n }, tokenB: { address: HIGH, symbol: 'B', decimals: 18, balance: 0n } };
    const pool = newPool({ chainId: 1, ...tokens }, '120');
    const ticks = rangeToTicks(pool, { minPrice: '100', maxPrice: '150' });
    const { amountA, amountB } = pairedAmounts(pool, ticks, 'A', 10n ** 18n);
    const priced = rawWallet(1);
    await assert.rejects(
        addLiquidity({ publicClient: createClient({ existing: POOL, sqrtPriceX96: sqrtPriceFor(130) }), walletClient: priced, account: ACCOUNT, pool, ticks, amountA, amountB }),
        /created meanwhile/,
    );
    assert.equal(priced.sent.length, 0);
    const unpriced = rawWallet(1);
    await addLiquidity({ publicClient: createClient({ existing: POOL }), walletClient: unpriced, account: ACCOUNT, pool, ticks, amountA, amountB });
    assert.equal(decodeFunctionData({ abi: CREATE_ABIS, data: unpriced.sent[0].data }).functionName, 'multicall');
});

test('add — a short balance sends nothing', async () => {
    const pool = makePool();
    const ticks = fullRangeTicks(pool);
    const { amountA, amountB } = pairedAmounts(pool, ticks, 'A', 10n ** 18n);
    const publicClient = fakePublicClient({ balances: { [LOW]: amountA, [HIGH]: amountB - 10n ** 17n } });
    const walletClient = fakeWalletClient();

    await assert.rejects(
        addLiquidity({ publicClient, walletClient, account: ACCOUNT, pool, ticks, amountA, amountB }),
        /Insufficient B balance/,
    );
    assert.equal(walletClient.sent.length, 0);
});

test('add — one-sided range approves and deposits only the token it takes', async () => {
    const pool = makePool({ priceAinB: 120 });
    const ticks = rangeToTicks(pool, { minPrice: 130, maxPrice: 150 });
    const publicClient = fakePublicClient({ balances: { [LOW]: 10n ** 18n } });
    const walletClient = fakeWalletClient();

    await addLiquidity({ publicClient, walletClient, account: ACCOUNT, pool, ticks, amountA: 10n ** 18n, amountB: 0n });

    assert.deepEqual(walletClient.sent.map((s) => [s.to, s.functionName]), [[LOW, 'approve'], [SWAPR_NFPM, 'mint']]);
    assert.equal(walletClient.sent[1].args[0].amount1Desired, 0n);
});

test('add — with batch, the approvals and the mint are one wallet_sendCalls', async () => {
    const pool = makePool();
    const ticks = fullRangeTicks(pool);
    const { amountA, amountB } = pairedAmounts(pool, ticks, 'A', 10n ** 18n);
    const publicClient = fakePublicClient({ balances: { [LOW]: amountA, [HIGH]: amountB } });
    const walletClient = fakeWalletClient();
    const steps = [];

    const { hash } = await addLiquidity({
        publicClient, walletClient, account: ACCOUNT, pool, ticks, amountA, amountB, batch: true, onStep: (s) => steps.push(s),
    });

    assert.equal(hash, '0xbatchtx');
    assert.equal(walletClient.sent.length, 0);
    const calls = walletClient.batches[0].calls;
    assert.deepEqual(calls.map(({ to, data }) => [to, decodeFunctionData({ abi: [...erc20Abi, ...MINT_ABIS], data }).functionName]), [
        [LOW, 'approve'], [HIGH, 'approve'], [SWAPR_NFPM, 'mint'],
    ]);
    assert.deepEqual(steps, ['batch', 'done']);
});

function safeWalletClient({ batchError } = {}) {
    const walletClient = fakeWalletClient();
    walletClient.sendCalls = async (request) => {
        walletClient.batches.push(request);
        if (batchError) throw batchError;
        return { id: '0xsafebatch' };
    };
    walletClient.sendTransaction = async (request) => {
        const { functionName, args } = decodeFunctionData({ abi: [...erc20Abi, ...MINT_ABIS], data: request.data });
        walletClient.sent.push({ to: request.to, functionName, args });
        return `0xsafe${walletClient.sent.length}`;
    };
    return walletClient;
}

function safeSetup(allowances) {
    const pool = makePool();
    const ticks = fullRangeTicks(pool);
    const { amountA, amountB } = pairedAmounts(pool, ticks, 'A', 10n ** 18n);
    const publicClient = fakePublicClient({ balances: { [LOW]: amountA, [HIGH]: amountB }, allowances: allowances(amountA, amountB) });
    publicClient.waitForTransactionReceipt = async () => { throw new Error('a Safe transaction must not be awaited'); };
    return { pool, ticks, amountA, amountB, publicClient };
}

test('add — a Safe queues the missing approvals and the mint as one Safe transaction, with a long deadline', async () => {
    const { pool, ticks, amountA, amountB, publicClient } = safeSetup((_, b) => ({ [HIGH]: b }));
    const walletClient = safeWalletClient();
    const before = BigInt(Math.floor(Date.now() / 1000));

    const result = await addLiquidity({ publicClient, walletClient, account: ACCOUNT, pool, ticks, amountA, amountB, isSafe: true });

    assert.equal(result.queuedInSafe, true);
    assert.equal(result.batchId, '0xsafebatch');
    assert.equal(walletClient.sent.length, 0);
    const calls = walletClient.batches[0].calls.map(({ to, data }) => {
        const { functionName, args } = decodeFunctionData({ abi: [...erc20Abi, ...MINT_ABIS], data });
        return { to, functionName, args };
    });
    // Only the missing approval, then the mint, all or nothing
    assert.deepEqual(calls.map((c) => [c.to, c.functionName]), [[LOW, 'approve'], [SWAPR_NFPM, 'mint']]);
    assert.equal(walletClient.batches[0].forceAtomic, true);
    assert.equal(calls[1].args[0].deadline, result.deadline);
    assert.ok(result.deadline >= before + 23n * 3600n, `deadline ${result.deadline}`);
});

test('add — a Safe that cannot batch queues only the missing approvals, never a mint ahead of them', async () => {
    // EIP-1193 unsupported method, JSON-RPC method not found, JSON-RPC method not supported
    for (const code of [4200, -32601, -32004]) {
        const { pool, ticks, amountA, amountB, publicClient } = safeSetup((_, b) => ({ [HIGH]: b }));
        const unsupported = Object.assign(new Error('wallet_sendCalls not supported'), { code });
        const walletClient = safeWalletClient({ batchError: unsupported });

        const result = await addLiquidity({ publicClient, walletClient, account: ACCOUNT, pool, ticks, amountA, amountB, isSafe: true });

        assert.deepEqual(result, { queuedInSafe: true, approvalsQueued: ['A'] }, `code ${code}`);
        assert.deepEqual(walletClient.sent.map((s) => [s.to, s.functionName]), [[LOW, 'approve']]);
    }
});

test('add — a Safe that cannot batch queues the mint once the allowances on chain cover it', async () => {
    const { pool, ticks, amountA, amountB, publicClient } = safeSetup((a, b) => ({ [LOW]: a, [HIGH]: b }));
    const unsupported = Object.assign(new Error('wallet_sendCalls not supported'), { code: 4200 });
    const walletClient = safeWalletClient({ batchError: unsupported });

    const result = await addLiquidity({ publicClient, walletClient, account: ACCOUNT, pool, ticks, amountA, amountB, isSafe: true });

    assert.equal(result.queuedInSafe, true);
    assert.equal(result.hash, '0xsafe1');
    assert.deepEqual(walletClient.sent.map((s) => [s.to, s.functionName]), [[SWAPR_NFPM, 'mint']]);
});

test('add — a Safe batch rejected by the user is not retried step by step', async () => {
    const { pool, ticks, amountA, amountB, publicClient } = safeSetup(() => ({}));
    const rejected = Object.assign(new Error('User rejected the request'), { code: 4001 });
    const walletClient = safeWalletClient({ batchError: rejected });

    await assert.rejects(addLiquidity({ publicClient, walletClient, account: ACCOUNT, pool, ticks, amountA, amountB, isSafe: true }), /rejected/);
    assert.equal(walletClient.sent.length, 0);
});

const POSITION_MANAGER_ABI = parseAbi([
    'function multicall(bytes[] data)',
    'function decreaseLiquidity((uint256 tokenId, uint128 liquidity, uint256 amount0Min, uint256 amount1Min, uint256 deadline) params)',
    'function collect((uint256 tokenId, address recipient, uint128 amount0Max, uint128 amount1Max) params)',
    'function burn(uint256 tokenId)',
]);
const MAX_UINT128 = (1n << 128n) - 1n;
const decodeManagerCall = (data) => {
    const { functionName, args } = decodeFunctionData({ abi: POSITION_MANAGER_ABI, data });
    const lower = (arg) => (arg && typeof arg === 'object' && 'recipient' in arg ? { ...arg, recipient: arg.recipient.toLowerCase() } : arg);
    return { functionName, args: args.map(lower) };
};
const decodeMulticall = (data) => decodeManagerCall(data).args[0].map(decodeManagerCall);

// A publicClient whose position manager holds `held` NFTs, each a `positions` tuple.
function fakePositionsClient(held, calls = []) {
    const ids = Object.keys(held).map(BigInt);
    return {
        async getBlockNumber() { return 77n; },
        async readContract({ functionName, args, blockNumber }) {
            assert.equal(functionName, 'balanceOf');
            assert.equal(args[0], ACCOUNT);
            assert.equal(blockNumber, 77n);
            return BigInt(ids.length);
        },
        async multicall({ contracts, blockNumber }) {
            assert.equal(blockNumber, 77n);
            calls.push(contracts.length);
            return contracts.map(({ functionName, args }) => (functionName === 'tokenOfOwnerByIndex'
                ? ids[Number(args[1])]
                : held[args[0].toString()]));
        },
    };
}

test('positions — Swapr layout (no fee); closed positions are kept only while they have tokens to collect', async () => {
    // nonce, operator, token0, token1, tickLower, tickUpper, liquidity, feeGrowth0, feeGrowth1, owed0, owed1
    const publicClient = fakePositionsClient({
        7: [0n, ACCOUNT, LOW, HIGH, -120, 240, 500n, 0n, 0n, 0n, 0n],
        8: [0n, ACCOUNT, LOW, HIGH, -60, 60, 0n, 0n, 0n, 0n, 0n],
        9: [0n, ACCOUNT, LOW, HIGH, -60, 60, 0n, 0n, 0n, 3n, 4n],
    });
    const positions = await readPositions({ publicClient, chainId: 100, account: ACCOUNT });
    assert.deepEqual(positions, [
        { tokenId: 7n, token0: LOW, token1: HIGH, fee: undefined, tickLower: -120, tickUpper: 240, liquidity: 500n, tokensOwed0: 0n, tokensOwed1: 0n },
        { tokenId: 9n, token0: LOW, token1: HIGH, fee: undefined, tickLower: -60, tickUpper: 60, liquidity: 0n, tokensOwed0: 3n, tokensOwed1: 4n },
    ]);
});

test('positions — Uniswap layout keeps every fee tier with its fee', async () => {
    // nonce, operator, token0, token1, fee, tickLower, tickUpper, liquidity, ...
    const publicClient = fakePositionsClient({
        1: [0n, ACCOUNT, LOW, HIGH, 10000, -200, 400, 9n, 0n, 0n, 0n, 0n],
        2: [0n, ACCOUNT, LOW, HIGH, 500, -10, 10, 9n, 0n, 0n, 0n, 0n],
    });
    const positions = await readPositions({ publicClient, chainId: 1, account: ACCOUNT });
    assert.deepEqual(positions.map((p) => [p.tokenId, p.fee, p.tickLower, p.tickUpper]), [[1n, 10000, -200, 400], [2n, 500, -10, 10]]);
});

test('positions — many NFTs are read a bounded page at a time', async () => {
    const held = Object.fromEntries(Array.from({ length: 250 }, (_, i) => [i + 1, [0n, ACCOUNT, LOW, HIGH, -60, 60, 1n, 0n, 0n, 0n, 0n]]));
    const calls = [];
    const positions = await readPositions({ publicClient: fakePositionsClient(held, calls), chainId: 100, account: ACCOUNT });
    assert.equal(positions.length, 250);
    assert.ok(calls.every((size) => size <= 100), calls.join(','));
});

test('positions — the positions of a pool match whichever token is named first', () => {
    const positions = [
        { tokenId: 1n, token0: LOW, token1: HIGH },
        { tokenId: 2n, token0: LOW, token1: '0x5000000000000000000000000000000000000005' },
    ];
    assert.deepEqual(positionsInPool(positions, HIGH, LOW).map((p) => p.tokenId), [1n]);
    assert.deepEqual(positionsInPool(positions, LOW.toUpperCase().replace('0X', '0x'), HIGH).map((p) => p.tokenId), [1n]);
});

test('positions — held amounts are in token A terms and match what the mint took', () => {
    for (const aIsToken0 of [true, false]) {
        const pool = makePool({ aIsToken0, decimalsB: 6, priceAinB: 120 });
        const ticks = fullRangeTicks(pool);
        const { amountA, amountB } = pairedAmounts(pool, ticks, 'A', 10n ** 18n);
        // The position that deposit would mint: the most liquidity whose amounts fit it
        const position = { ...ticks, liquidity: 0n };
        let low = 0n;
        let high = 10n ** 30n;
        while (low < high) {
            const mid = (low + high + 1n) / 2n;
            const held = positionAmounts(pool, { ...position, liquidity: mid });
            if (held.amountA <= amountA && held.amountB <= amountB) low = mid; else high = mid - 1n;
        }
        const held = positionAmounts(pool, { ...position, liquidity: low });
        close(Number(held.amountA), Number(amountA), 1e-6, `A held, aIsToken0=${aIsToken0}`);
        close(Number(held.amountB), Number(amountB), 1e-6, `B held, aIsToken0=${aIsToken0}`);
        assert.equal(isInRange(pool, position), true);
    }
});

test('remove — a share decreases that share, collects every fee to the owner, and keeps the NFT', () => {
    const pool = makePool({ chainId: 100, priceAinB: 120 });
    const position = { tokenId: 42n, ...fullRangeTicks(pool), liquidity: 10n ** 20n };
    const call = removeCall(pool, position, 2_500, ACCOUNT, 1234n);

    assert.equal(call.to, SWAPR_NFPM);
    const calls = decodeMulticall(call.data);
    assert.deepEqual(calls.map((c) => c.functionName), ['decreaseLiquidity', 'collect']);
    const decrease = calls[0].args[0];
    assert.equal(decrease.tokenId, 42n);
    assert.equal(decrease.liquidity, 25n * 10n ** 18n);
    assert.equal(decrease.deadline, 1234n);
    // Minimums below a quarter of what the position holds, but not zero
    const held = positionAmounts(pool, position);
    const [held0, held1] = pool.aIsToken0 ? [held.amountA, held.amountB] : [held.amountB, held.amountA];
    assert.ok(decrease.amount0Min > 0n && decrease.amount0Min < held0 / 4n);
    assert.ok(decrease.amount1Min > 0n && decrease.amount1Min < held1 / 4n);
    assert.deepEqual(calls[1].args[0], { tokenId: 42n, recipient: ACCOUNT, amount0Max: MAX_UINT128, amount1Max: MAX_UINT128 });
});

test('remove — a narrow two-sided withdrawal without minimums is refused unless accepted', () => {
    // tick 0, a 20-tick range: a 0.5% move leaves the range, so one minimum is 0
    const pool = { ...makePool({ tickSpacing: 10 }), sqrtPriceX96: 2n ** 96n };
    const position = { tokenId: 3n, tickLower: -10, tickUpper: 10, liquidity: 10n ** 20n };
    assert.throws(() => removeCall(pool, position, 10_000, ACCOUNT, 1n), UnprotectedRemovalError);
    const calls = decodeMulticall(removeCall(pool, position, 10_000, ACCOUNT, 1n, { acceptUnprotected: true }).data);
    assert.equal(calls[0].functionName, 'decreaseLiquidity');
});

test('remove — the materiality check is exact at the 1% boundary', () => {
    // A token1 side right at 1% of the withdrawal, whose minimum is 0
    const pool = { ...makePool({ tickSpacing: 1 }), sqrtPriceX96: 79236047017174821165932393135n };
    const position = { tokenId: 4n, tickLower: 0, tickUpper: 200, liquidity: 10n ** 20n };
    assert.throws(() => removeCall(pool, position, 10_000, ACCOUNT, 1n), UnprotectedRemovalError);
});

test('remove — a share that rounds to no liquidity is refused', () => {
    const pool = makePool();
    const position = { tokenId: 3n, ...fullRangeTicks(pool), liquidity: 3n };
    assert.throws(() => removeCall(pool, position, 2_500, ACCOUNT, 1n), /too small/);
});

test('remove — everything burns the NFT after collecting, and an invalid share is refused', () => {
    const pool = makePool({ chainId: 1, fee: 10000, tickSpacing: 200 });
    const position = { tokenId: 9n, ...fullRangeTicks(pool), liquidity: 777n * 10n ** 18n };
    const calls = decodeMulticall(removeCall(pool, position, 10_000, ACCOUNT, 1n).data);
    assert.deepEqual(calls.map((c) => c.functionName), ['decreaseLiquidity', 'collect', 'burn']);
    assert.equal(calls[0].args[0].liquidity, position.liquidity);
    assert.equal(calls[2].args[0], 9n);
    assert.throws(() => removeCall(pool, position, 0, ACCOUNT, 1n));
    assert.throws(() => removeCall(pool, position, 10_001, ACCOUNT, 1n));
});

test('collect — sends one collect of every fee to the position manager', async () => {
    const pool = makePool({ chainId: 1, fee: 10000, tickSpacing: 200 });
    const position = { tokenId: 5n, ...fullRangeTicks(pool), liquidity: 1n };
    const sent = [];
    const walletClient = {
        chain: { id: 1 },
        async sendTransaction(request) { sent.push(request); return '0xcollect'; },
    };
    const publicClient = fakePublicClient();

    const { hash } = await managePosition({ publicClient, walletClient, account: ACCOUNT, pool, position });

    assert.equal(hash, '0xcollect');
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, UNISWAP_NFPM);
    const { functionName, args } = decodeManagerCall(sent[0].data);
    assert.equal(functionName, 'collect');
    assert.deepEqual(args[0], { tokenId: 5n, recipient: ACCOUNT, amount0Max: MAX_UINT128, amount1Max: MAX_UINT128 });
});
