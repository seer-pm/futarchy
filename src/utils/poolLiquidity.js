/**
 * Concentrated liquidity in a market's pool: adding it with tokens the wallet
 * already holds, reading the wallet's positions, removing them and collecting
 * their fees. Swapr (Algebra) on Gnosis, one pool per pair; Uniswap V3 on
 * Ethereum, where deposits go to the pair's 0.05% pool (AMM_BY_CHAIN[1].fee),
 * the tier the markets' pools are created in. Positions in other tiers are
 * still shown and can be removed. Splitting collateral into outcome tokens is
 * a separate step, done before.
 *
 * A deposit into a pool that does not exist yet, or has no price, creates it
 * at a starting price the user sets (newPool): the position manager's
 * createAndInitializePoolIfNecessary and the mint go out in one multicall, as
 * in Seer's app on Swapr.
 *
 * Positions are the position manager's NFTs in the wallet. Swapr positions
 * deposited in its FarmingCenter are not read; Seer's app handles those by
 * leaving the farm first.
 *
 * The same approach as seer-pm/demo (packages/seer-pm-order-book swapr.ts):
 * Algebra positions follow the Uniswap V3 liquidity math, so the amounts come
 * from @uniswap/v3-sdk at the pool's current price, the mint's minimums allow
 * LIQUIDITY_SLIPPAGE_BPS of price movement, and the position manager is
 * approved for the exact amounts the mint can pull. The SDK only needs a fee
 * tier to know which ticks are usable: the 1-tick tier accepts every tick,
 * and the fee plays no part in the amounts. Ticks are snapped to the pool's
 * own spacing, which the pool enforces on mint.
 *
 * Prices here are always the price of token A in token B, in whole tokens,
 * whichever of the two the pool holds as token0.
 */

import { Percent, Token } from '@uniswap/sdk-core';
import { FeeAmount, Pool, Position, TickMath, nearestUsableTick } from '@uniswap/v3-sdk';
import JSBI from 'jsbi';
import { encodeFunctionData, erc20Abi, parseAbi, zeroAddress } from 'viem';
import { isBatchUnavailable, sendBatch, shouldBatch } from './batchCalls.js';
import { approvalCalls, approveIfNeeded, confirm } from './collateralActions.js';
import { AMM_BY_CHAIN } from './proposalOutcomes.js';
import { describeTxError, isUserRejection } from './txErrors.js';

export const LIQUIDITY_SLIPPAGE_BPS = 50;
// A transaction is signed within seconds; a Safe's owners may take hours to
// execute one, so its deadline is longer. Both are set just before sending.
const DEADLINE_SECONDS = 20 * 60;
const SAFE_DEADLINE_SECONDS = 24 * 60 * 60;
// Position NFTs are read this many per eth_call, one call at a time.
const POSITIONS_PAGE_SIZE = 100;

const deadlineFor = (isSafe) => BigInt(Math.floor(Date.now() / 1000) + (isSafe ? SAFE_DEADLINE_SECONDS : DEADLINE_SECONDS));

const POOL_ABI = parseAbi([
    'function poolByPair(address, address) view returns (address)',
    'function getPool(address, address, uint24) view returns (address)',
    'function tickSpacing() view returns (int24)',
    'function globalState() view returns (uint160 price, int24 tick, uint16 fee, uint16 timepointIndex, uint16 communityFeeToken0, uint16 communityFeeToken1, bool unlocked)',
    'function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)',
]);

const UNISWAP_MINT_ABI = parseAbi([
    'function mint((address token0, address token1, uint24 fee, int24 tickLower, int24 tickUpper, uint256 amount0Desired, uint256 amount1Desired, uint256 amount0Min, uint256 amount1Min, address recipient, uint256 deadline) params) payable returns (uint256 tokenId, uint128 liquidity, uint256 amount0, uint256 amount1)',
]);
const ALGEBRA_MINT_ABI = parseAbi([
    'function mint((address token0, address token1, int24 tickLower, int24 tickUpper, uint256 amount0Desired, uint256 amount1Desired, uint256 amount0Min, uint256 amount1Min, address recipient, uint256 deadline) params) payable returns (uint256 tokenId, uint128 liquidity, uint256 amount0, uint256 amount1)',
]);
const UNISWAP_CREATE_ABI = parseAbi([
    'function createAndInitializePoolIfNecessary(address token0, address token1, uint24 fee, uint160 sqrtPriceX96) payable returns (address pool)',
]);
const ALGEBRA_CREATE_ABI = parseAbi([
    'function createAndInitializePoolIfNecessary(address token0, address token1, uint160 sqrtPriceX96) payable returns (address pool)',
]);

// The same on both position managers; only `positions` differs (Uniswap has a fee tier).
const POSITION_MANAGER_ABI = parseAbi([
    'function balanceOf(address owner) view returns (uint256)',
    'function tokenOfOwnerByIndex(address owner, uint256 index) view returns (uint256)',
    'function multicall(bytes[] data) payable returns (bytes[] results)',
    'function decreaseLiquidity((uint256 tokenId, uint128 liquidity, uint256 amount0Min, uint256 amount1Min, uint256 deadline) params) payable returns (uint256 amount0, uint256 amount1)',
    'function collect((uint256 tokenId, address recipient, uint128 amount0Max, uint128 amount1Max) params) payable returns (uint256 amount0, uint256 amount1)',
    'function burn(uint256 tokenId) payable',
]);
const UNISWAP_POSITIONS_ABI = parseAbi([
    'function positions(uint256 tokenId) view returns (uint96 nonce, address operator, address token0, address token1, uint24 fee, int24 tickLower, int24 tickUpper, uint128 liquidity, uint256 feeGrowthInside0LastX128, uint256 feeGrowthInside1LastX128, uint128 tokensOwed0, uint128 tokensOwed1)',
]);
const ALGEBRA_POSITIONS_ABI = parseAbi([
    'function positions(uint256 tokenId) view returns (uint96 nonce, address operator, address token0, address token1, int24 tickLower, int24 tickUpper, uint128 liquidity, uint256 feeGrowthInside0LastX128, uint256 feeGrowthInside1LastX128, uint128 tokensOwed0, uint128 tokensOwed1)',
]);
const MAX_UINT128 = (1n << 128n) - 1n;

/**
 * A withdrawal whose minimums do not protect a side it takes a material part
 * of: the range is too narrow for the slippage bound. Sent only once the user
 * accepts it (removeCall's acceptUnprotected).
 */
export class UnprotectedRemovalError extends Error {
    constructor() {
        super('The range of this position is too narrow for minimum amounts to protect the withdrawal against price moves.');
        this.name = 'UnprotectedRemovalError';
    }
}

/** A two-sided deposit whose range is too narrow for the minimums to protect it. */
export class LiquidityRangeTooNarrowError extends Error {
    constructor() {
        super('This price range is too narrow to protect the deposit against price moves. Widen the range.');
        this.name = 'LiquidityRangeTooNarrowError';
    }
}

/**
 * The pools of tokenA and tokenB on `chainId` with what a deposit or a
 * position needs: the pool deposits go to (the only one on Gnosis, the
 * AMM_BY_CHAIN[1].fee tier on Ethereum) first, then the pools of the other
 * tiers in `fees`, for positions held there. Pools without a price yet are
 * left out.
 * @param {string} [account] reads its balances of both tokens when given
 * @param {number[]} [fees] other Uniswap tiers to read, such as those of the wallet's positions
 */
export async function readLiquidityPools({ publicClient, chainId, tokenA, tokenB, account, fees = [] }) {
    const amm = AMM_BY_CHAIN[chainId];
    if (!amm) throw new Error(`Adding liquidity is not supported on chain ${chainId}`);
    const isUniswap = chainId === 1;
    const read = (address, abi, functionName, args = []) =>
        publicClient.readContract({ address, abi, functionName, args });

    const tiers = isUniswap ? [...new Set([amm.fee, ...fees])] : [undefined];
    const addresses = await Promise.all(tiers.map((fee) => (isUniswap
        ? read(amm.factory, POOL_ABI, 'getPool', [tokenA, tokenB, fee])
        : read(amm.factory, POOL_ABI, 'poolByPair', [tokenA, tokenB]))));
    const found = tiers
        .map((fee, index) => ({ fee, address: addresses[index] }))
        .filter(({ address }) => address && address !== zeroAddress);
    if (found.length === 0) return [];

    const [{ tokenA: infoA, tokenB: infoB }, states] = await Promise.all([
        readPairTokens({ publicClient, tokenA, tokenB, account }),
        Promise.all(found.map(({ address }) => Promise.all([
            read(address, POOL_ABI, isUniswap ? 'slot0' : 'globalState'),
            read(address, POOL_ABI, 'tickSpacing'),
        ]))),
    ]);

    const aIsToken0 = tokenA.toLowerCase() < tokenB.toLowerCase();
    return found
        .map(({ fee, address }, index) => {
            const [state, tickSpacing] = states[index];
            return {
                chainId,
                pool: address,
                fee,
                positionManager: amm.positionManager,
                sqrtPriceX96: state[0],
                tick: Number(state[1]),
                tickSpacing: Number(tickSpacing),
                aIsToken0,
                tokenA: infoA,
                tokenB: infoB,
            };
        })
        .filter((pool) => pool.sqrtPriceX96 !== 0n);
}

/**
 * Symbol, decimals and, with `account`, its balance of both tokens of a pair.
 * @returns {Promise<{tokenA: object, tokenB: object}>}
 */
export async function readPairTokens({ publicClient, tokenA, tokenB, account }) {
    const read = (address, functionName, args = []) => publicClient.readContract({ address, abi: erc20Abi, functionName, args });
    const info = (address) => Promise.all([
        read(address, 'symbol').catch(() => 'TOKEN'),
        read(address, 'decimals'),
        account ? read(address, 'balanceOf', [account]) : 0n,
    ]).then(([symbol, decimals, balance]) => ({ address, symbol, decimals: Number(decimals), balance }));
    const [infoA, infoB] = await Promise.all([info(tokenA), info(tokenB)]);
    return { tokenA: infoA, tokenB: infoB };
}

/**
 * The pool a deposit creates when the pair has none to deposit into (or its
 * pool has no price): the chain's deposit pool at `price` of token A in token
 * B, on the nearest tick, marked `create` so that the mint creates and
 * initializes it first. Throws on a price that is not a positive decimal or
 * that the pool cannot represent.
 * @param {{tokenA: object, tokenB: object}} tokens as readPairTokens returns them
 */
export function newPool({ chainId, tokenA, tokenB }, price) {
    const amm = AMM_BY_CHAIN[chainId];
    if (!amm) throw new Error(`Adding liquidity is not supported on chain ${chainId}`);
    if (!DECIMAL.test(String(price ?? '').trim()) || !(Number(price) > 0) || !Number.isFinite(Number(price))) {
        throw new Error('Enter a starting price greater than 0.');
    }
    const pool = {
        chainId,
        pool: null,
        create: true,
        fee: amm.fee,
        positionManager: amm.positionManager,
        tickSpacing: amm.tickSpacing,
        aIsToken0: tokenA.address.toLowerCase() < tokenB.address.toLowerCase(),
        tokenA,
        tokenB,
    };
    const tick = Math.round(tickAt(pool, Number(price)));
    if (!(tick > TickMath.MIN_TICK && tick < TickMath.MAX_TICK)) {
        throw new Error('This starting price is beyond the prices the pool supports.');
    }
    return { ...pool, tick, sqrtPriceX96: BigInt(TickMath.getSqrtRatioAtTick(tick).toString()) };
}

/** Whether the chain's deposit pool of the pool's pair exists and has a price. */
async function depositPoolHasPrice(publicClient, pool) {
    const amm = AMM_BY_CHAIN[pool.chainId];
    const [token0, token1] = [token0Of(pool).address, token1Of(pool).address];
    const address = await publicClient.readContract(pool.fee !== undefined
        ? { address: amm.factory, abi: POOL_ABI, functionName: 'getPool', args: [token0, token1, pool.fee] }
        : { address: amm.factory, abi: POOL_ABI, functionName: 'poolByPair', args: [token0, token1] });
    if (!address || address === zeroAddress) return false;
    const state = await publicClient.readContract({
        address, abi: POOL_ABI, functionName: pool.fee !== undefined ? 'slot0' : 'globalState',
    });
    return state[0] !== 0n;
}

/** Whether deposits go to this pool: Swapr's, or the AMM_BY_CHAIN[1].fee tier on Ethereum. */
export const isDepositPool = (pool) => pool.fee === AMM_BY_CHAIN[pool.chainId]?.fee;

/** The pool's fee tier as people read it, such as "0.05%"; null on Swapr, whose fee is dynamic. */
export const feeLabel = (pool) => (pool.fee === undefined ? null : `${pool.fee / 10_000}%`);

const token0Of = (pool) => (pool.aIsToken0 ? pool.tokenA : pool.tokenB);
const token1Of = (pool) => (pool.aIsToken0 ? pool.tokenB : pool.tokenA);

// Whole token1 per whole token0 <-> raw token1 per raw token0 (the pool's price).
const decimalsShift = (pool) => 10 ** (token1Of(pool).decimals - token0Of(pool).decimals);
const toPriceOfA = (pool, rawPrice) => {
    const price1Per0 = rawPrice / decimalsShift(pool);
    return pool.aIsToken0 ? price1Per0 : 1 / price1Per0;
};

/** The pool's current price of token A in token B. */
export function currentPrice(pool) {
    const sqrt = Number(pool.sqrtPriceX96) / 2 ** 96;
    return toPriceOfA(pool, sqrt * sqrt);
}

/** The price of token A in token B at `tick`. */
export const tickToPrice = (pool, tick) => toPriceOfA(pool, 1.0001 ** tick);

export const currentTick = (pool) => TickMath.getTickAtSqrtRatio(JSBI.BigInt(pool.sqrtPriceX96.toString()));

const usableBounds = (spacing) => [nearestUsableTick(TickMath.MIN_TICK, spacing), nearestUsableTick(TickMath.MAX_TICK, spacing)];

// Decimal prices only: Number() would also take 0x1, 0b10 or 1_0
const DECIMAL = /^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;

// The tick, not rounded, at a price of token A in token B.
const tickAt = (pool, price) => {
    const price1Per0 = pool.aIsToken0 ? price : 1 / price;
    return Math.log(price1Per0 * decimalsShift(pool)) / Math.log(1.0001);
};

/**
 * The position's ticks: the range between two prices of token A in token B,
 * widened to the pool's tick spacing. Deposits always take a range the user
 * typed; there is no full-range shortcut.
 * @returns {{tickLower: number, tickUpper: number}}
 */
export function rangeToTicks(pool, { minPrice, maxPrice }) {
    const spacing = pool.tickSpacing;
    const [minUsable, maxUsable] = usableBounds(spacing);

    if (![minPrice, maxPrice].every((price) => DECIMAL.test(String(price ?? '').trim()))) {
        throw new Error('Enter a min and max price greater than 0.');
    }
    const min = Number(minPrice);
    const max = Number(maxPrice);
    if (!(min > 0) || !(max > 0) || !Number.isFinite(min) || !Number.isFinite(max)) {
        throw new Error('Enter a min and max price greater than 0.');
    }
    if (min >= max) throw new Error('Max price must be greater than min price.');

    const [low, high] = [tickAt(pool, min), tickAt(pool, max)].sort((a, b) => a - b);
    const tickLower = Math.floor(low / spacing) * spacing;
    const tickUpper = Math.ceil(high / spacing) * spacing;
    // Clamping would make it a different range than the one asked for
    if (!Number.isFinite(low) || !Number.isFinite(high) || tickLower < minUsable || tickUpper > maxUsable) {
        throw new Error('This range goes beyond the prices the pool supports. Use a narrower range.');
    }
    return { tickLower, tickUpper };
}

/**
 * Which tokens a deposit in this range takes at the current price. Compared on
 * the sqrt price, as the pool does: at exactly the lower bound the deposit
 * takes only token0 though the pool's tick is the lower tick.
 */
export function depositSides(pool, { tickLower, tickUpper }) {
    const sqrtPrice = JSBI.BigInt(pool.sqrtPriceX96.toString());
    const needs0 = JSBI.lessThan(sqrtPrice, TickMath.getSqrtRatioAtTick(tickUpper));
    const needs1 = JSBI.greaterThan(sqrtPrice, TickMath.getSqrtRatioAtTick(tickLower));
    return pool.aIsToken0 ? { needsA: needs0, needsB: needs1 } : { needsA: needs1, needsB: needs0 };
}

function sdkPool(pool) {
    const token = ({ address, decimals }) => new Token(pool.chainId, address, decimals);
    return new Pool(
        token(token0Of(pool)),
        token(token1Of(pool)),
        FeeAmount.LOWEST,
        pool.sqrtPriceX96.toString(),
        '0',
        currentTick(pool),
    );
}

const toA = (pool, amount0, amount1) => (pool.aIsToken0
    ? { amountA: amount0, amountB: amount1 }
    : { amountA: amount1, amountB: amount0 });

/**
 * The amounts of both tokens a deposit of `amount` of token A (field 'A') or
 * token B (field 'B') takes at the current price.
 * @returns {{amountA: bigint, amountB: bigint}}
 */
export function pairedAmounts(pool, { tickLower, tickUpper }, field, amount) {
    const isToken0 = (field === 'A') === pool.aIsToken0;
    const params = { pool: sdkPool(pool), tickLower, tickUpper };
    const position = isToken0
        ? Position.fromAmount0({ ...params, amount0: amount.toString(), useFullPrecision: true })
        : Position.fromAmount1({ ...params, amount1: amount.toString() });
    const { amount0, amount1 } = position.mintAmounts;
    return toA(pool, BigInt(amount0.toString()), BigInt(amount1.toString()));
}

/**
 * The mint's amounts in pool order: at most the desired amounts are pulled,
 * so those are what to approve; the minimums bound the price move.
 */
export function mintAmounts(pool, { tickLower, tickUpper }, { amountA, amountB }, slippageBps = LIQUIDITY_SLIPPAGE_BPS) {
    const [amount0, amount1] = pool.aIsToken0 ? [amountA, amountB] : [amountB, amountA];
    const position = Position.fromAmounts({
        pool: sdkPool(pool),
        tickLower,
        tickUpper,
        amount0: amount0.toString(),
        amount1: amount1.toString(),
        useFullPrecision: true,
    });
    const desired = position.mintAmounts;
    const min = position.mintAmountsWithSlippage(new Percent(slippageBps, 10_000));
    const amounts = {
        amount0Desired: BigInt(desired.amount0.toString()),
        amount1Desired: BigInt(desired.amount1.toString()),
        amount0Min: BigInt(min.amount0.toString()),
        amount1Min: BigInt(min.amount1.toString()),
    };
    if (amounts.amount0Desired === 0n && amounts.amount1Desired === 0n) {
        throw new Error('Enter an amount to deposit.');
    }
    // For a two-sided deposit the minimums are the only price protection.
    // When a slippage-sized move would carry a narrow range off the current
    // price, one minimum is 0 and the deposit would go out unprotected.
    // One-sided, a price move into the range leaves the liquidity at 0 and
    // the mint reverts.
    if (amounts.amount0Desired > 0n && amounts.amount1Desired > 0n
        && (amounts.amount0Min === 0n || amounts.amount1Min === 0n)) {
        throw new LiquidityRangeTooNarrowError();
    }
    return amounts;
}

/**
 * The position manager's mint call. For a pool newPool made, one multicall
 * that creates and initializes the pool at its starting price, then mints.
 */
export function mintCall(pool, { tickLower, tickUpper }, amounts, recipient, deadline) {
    const base = { token0: token0Of(pool).address, token1: token1Of(pool).address };
    const rest = { tickLower, tickUpper, ...amounts, recipient, deadline };
    const isUniswap = pool.fee !== undefined;
    const data = isUniswap
        ? encodeFunctionData({ abi: UNISWAP_MINT_ABI, functionName: 'mint', args: [{ ...base, fee: pool.fee, ...rest }] })
        : encodeFunctionData({ abi: ALGEBRA_MINT_ABI, functionName: 'mint', args: [{ ...base, ...rest }] });
    if (!pool.create) return { to: pool.positionManager, data };
    const create = isUniswap
        ? encodeFunctionData({ abi: UNISWAP_CREATE_ABI, functionName: 'createAndInitializePoolIfNecessary', args: [base.token0, base.token1, pool.fee, pool.sqrtPriceX96] })
        : encodeFunctionData({ abi: ALGEBRA_CREATE_ABI, functionName: 'createAndInitializePoolIfNecessary', args: [base.token0, base.token1, pool.sqrtPriceX96] });
    return {
        to: pool.positionManager,
        data: encodeFunctionData({ abi: POSITION_MANAGER_ABI, functionName: 'multicall', args: [[create, data]] }),
    };
}

/**
 * Mints a position of `amountA` and `amountB` (the most it takes of each) in
 * the range. With `batch` the approvals and the mint are one transaction;
 * otherwise each approval is confirmed before the mint is sent, and the mint's
 * deadline starts when it is sent.
 *
 * A Safe queues rather than sends, so nothing here waits for it:
 *   - The approvals it lacks and the mint go out as one Safe transaction
 *     (wallet_sendCalls), which executes all of them or none.
 *   - When the connection cannot batch, only the missing approvals are
 *     queued, and the result names them. The mint is queued by a later call,
 *     once the approvals are executed and the allowances read on chain cover
 *     it, so it never runs ahead of them.
 * A queued mint's deadline is SAFE_DEADLINE_SECONDS away and is returned.
 *
 * @param {(step: 'batch'|'approval'|'mint'|'done') => void} [p.onStep]
 * @returns {Promise<{hash: string, receipt: object}
 *   | {queuedInSafe: true, deadline: bigint, hash?: string, batchId?: string}
 *   | {queuedInSafe: true, approvalsQueued: string[]}>}
 *   approvalsQueued: the symbols of the tokens whose approvals were queued; nothing else was
 */
export async function addLiquidity({
    publicClient, walletClient, account, pool, ticks, amountA, amountB,
    isSafe = false, batch = false, onStep,
}) {
    const amounts = mintAmounts(pool, ticks, { amountA, amountB });
    // Created by someone else since the form was filled: initializing would do
    // nothing, and the deposit would go in at that pool's price instead
    if (pool.create && await depositPoolHasPrice(publicClient, pool)) {
        throw new Error('This pool was created meanwhile. Refresh to deposit at its price.');
    }
    const pulls = [
        { token: token0Of(pool), amount: amounts.amount0Desired },
        { token: token1Of(pool), amount: amounts.amount1Desired },
    ].filter(({ amount }) => amount > 0n);

    const balances = await Promise.all(pulls.map(({ token }) => publicClient.readContract({
        address: token.address, abi: erc20Abi, functionName: 'balanceOf', args: [account],
    })));
    const short = pulls.find(({ amount }, index) => balances[index] < amount);
    if (short) throw new Error(`Insufficient ${short.token.symbol} balance`);

    const spender = pool.positionManager;
    const approvals = async () => (await Promise.all(pulls.map(({ token, amount }) => approvalCalls({
        publicClient, account, token: token.address, spender, amount,
    })))).flat();
    const send = ({ to, data }) => walletClient.sendTransaction({ account, chain: walletClient.chain, to, data });

    if (isSafe) {
        const missing = await approvals();
        const deadline = deadlineFor(true);
        const mint = mintCall(pool, ticks, amounts, account, deadline);
        try {
            onStep?.('batch');
            const { id } = await walletClient.sendCalls({
                account,
                chain: walletClient.chain,
                calls: [...missing, mint].map(({ to, data }) => ({ to, data, value: 0n })),
                forceAtomic: true,
            });
            return { queuedInSafe: true, batchId: id, deadline };
        } catch (error) {
            if (!isBatchUnavailable(error)) throw error;
        }
        if (missing.length === 0) {
            onStep?.('mint');
            return { queuedInSafe: true, hash: await send(mint), deadline };
        }
        const symbolOf = ({ to }) => pulls.find(({ token }) => token.address.toLowerCase() === to.toLowerCase()).token.symbol;
        const queued = [];
        for (const approval of missing) {
            onStep?.('approval');
            try {
                await send(approval);
            } catch (error) {
                if (queued.length === 0) throw error;
                const done = `The ${queued.join(' and ')} approval was queued in your Safe`;
                // Only a rejection says for sure that nothing was sent
                throw new Error(isUserRejection(error)
                    ? `${done}, but the ${symbolOf(approval)} approval was not: ${describeTxError(error)}`
                    : `${done}, but the ${symbolOf(approval)} approval could not be confirmed (${describeTxError(error)}). Check the Safe queue before trying again.`);
            }
            queued.push(symbolOf(approval));
        }
        return { queuedInSafe: true, approvalsQueued: queued };
    }

    if (shouldBatch({ batch, isSafe, account, walletClient })) {
        const calls = await approvals();
        onStep?.('batch');
        const receipt = await sendBatch({ walletClient, account, calls: [...calls, mintCall(pool, ticks, amounts, account, deadlineFor(false))] });
        if (receipt) {
            onStep?.('done');
            return { hash: receipt.transactionHash, receipt };
        }
    }

    for (const { token, amount } of pulls) {
        onStep?.('approval');
        await approveIfNeeded({ publicClient, walletClient, account, token: token.address, spender, amount });
    }

    onStep?.('mint');
    const hash = await send(mintCall(pool, ticks, amounts, account, deadlineFor(false)));
    const receipt = await confirm({ hash, publicClient, walletClient, isSafe: false });
    onStep?.('done');
    return { hash, receipt };
}

/**
 * The account's positions at the chain's position manager, in every pool and
 * fee tier: the ones with liquidity, and the ones whose liquidity was removed
 * but whose tokens were not collected yet. Read a page at a time, all at one
 * block, so a position moved or burned meanwhile cannot shift the others.
 * @returns {Promise<{tokenId: bigint, token0: string, token1: string, fee: number|undefined, tickLower: number, tickUpper: number, liquidity: bigint, tokensOwed0: bigint, tokensOwed1: bigint}[]>}
 */
export async function readPositions({ publicClient, chainId, account }) {
    const amm = AMM_BY_CHAIN[chainId];
    if (!amm) throw new Error(`Liquidity positions are not supported on chain ${chainId}`);
    const isUniswap = chainId === 1;
    const manager = amm.positionManager;
    const blockNumber = await publicClient.getBlockNumber({ cacheTime: 0 });
    // One eth_call per page (batchSize 0: viem does not split it into parallel chunks)
    const multicall = (contracts) => publicClient.multicall({ allowFailure: false, blockNumber, batchSize: 0, contracts });

    const count = await publicClient.readContract({
        address: manager, abi: POSITION_MANAGER_ABI, functionName: 'balanceOf', args: [account], blockNumber,
    });
    const positions = [];
    for (let start = 0; start < Number(count); start += POSITIONS_PAGE_SIZE) {
        const indexes = Array.from({ length: Math.min(POSITIONS_PAGE_SIZE, Number(count) - start) }, (_, i) => BigInt(start + i));
        const tokenIds = await multicall(indexes.map((index) => ({
            address: manager, abi: POSITION_MANAGER_ABI, functionName: 'tokenOfOwnerByIndex', args: [account, index],
        })));
        const details = await multicall(tokenIds.map((tokenId) => ({
            address: manager, abi: isUniswap ? UNISWAP_POSITIONS_ABI : ALGEBRA_POSITIONS_ABI, functionName: 'positions', args: [tokenId],
        })));
        tokenIds.forEach((tokenId, index) => {
            const detail = details[index];
            const [fee, tickLower, tickUpper, liquidity, tokensOwed0, tokensOwed1] = isUniswap
                ? [Number(detail[4]), detail[5], detail[6], detail[7], detail[10], detail[11]]
                : [undefined, detail[4], detail[5], detail[6], detail[9], detail[10]];
            if (liquidity === 0n && tokensOwed0 === 0n && tokensOwed1 === 0n) return;
            positions.push({
                tokenId,
                token0: detail[2].toLowerCase(),
                token1: detail[3].toLowerCase(),
                fee,
                tickLower: Number(tickLower),
                tickUpper: Number(tickUpper),
                liquidity,
                tokensOwed0,
                tokensOwed1,
            });
        });
    }
    return positions;
}

/** The positions in the pools of tokenA and tokenB, in any fee tier. */
export function positionsInPool(positions, tokenA, tokenB) {
    const pair = [tokenA.toLowerCase(), tokenB.toLowerCase()].sort();
    return positions.filter((position) => position.token0 === pair[0] && position.token1 === pair[1]);
}

/** Whether the position covers every price the pool allows. */
export function isFullRange(pool, position) {
    const [minUsable, maxUsable] = usableBounds(pool.tickSpacing);
    return position.tickLower <= minUsable && position.tickUpper >= maxUsable;
}

/** Whether the pool's tick is inside the position's range, where it earns fees. */
export function isInRange(pool, position) {
    const tick = pool.tick ?? currentTick(pool);
    return tick >= position.tickLower && tick < position.tickUpper;
}

const sdkPosition = (pool, position, liquidity = position.liquidity) => new Position({
    pool: sdkPool(pool),
    liquidity: liquidity.toString(),
    tickLower: position.tickLower,
    tickUpper: position.tickUpper,
});

/**
 * The tokens backing `liquidity` of the position (all of it by default) at the
 * current price, fees excluded.
 * @returns {{amountA: bigint, amountB: bigint}}
 */
export function positionAmounts(pool, position, liquidity = position.liquidity) {
    const held = sdkPosition(pool, position, liquidity);
    return toA(pool, BigInt(held.amount0.quotient.toString()), BigInt(held.amount1.quotient.toString()));
}

/** The tokens removed from the position and not collected yet, fees included. */
export const owedAmounts = (pool, position) => toA(pool, position.tokensOwed0 ?? 0n, position.tokensOwed1 ?? 0n);

/** The liquidity a removal of `percentageBps / 10_000` of the position takes; 0n when it rounds to nothing. */
export const removedLiquidity = (position, percentageBps) => (percentageBps === 10_000
    ? position.liquidity
    : (position.liquidity * BigInt(percentageBps)) / 10_000n);

// A side is material when it is at least this share of the withdrawal's value.
const MATERIAL_SIDE_BPS = 100;

const collectData = (tokenId, recipient) => encodeFunctionData({
    abi: POSITION_MANAGER_ABI,
    functionName: 'collect',
    args: [{ tokenId, recipient, amount0Max: MAX_UINT128, amount1Max: MAX_UINT128 }],
});

/**
 * The position manager call that removes `percentageBps / 10_000` of the
 * position's liquidity and sends it to `recipient` with every uncollected fee,
 * burning the NFT when removing everything. The minimums allow
 * LIQUIDITY_SLIPPAGE_BPS of price movement from the current price.
 *
 * In a range narrower than that movement a side's minimum can be 0. When that
 * side is material, this throws UnprotectedRemovalError unless
 * `acceptUnprotected`.
 */
export function removeCall(pool, position, percentageBps, recipient, deadline, {
    slippageBps = LIQUIDITY_SLIPPAGE_BPS, acceptUnprotected = false,
} = {}) {
    if (!(percentageBps > 0 && percentageBps <= 10_000)) throw new Error('percentageBps must be in (0, 10000]');
    const full = percentageBps === 10_000;
    const liquidity = removedLiquidity(position, percentageBps);
    if (liquidity === 0n) throw new Error('This share of the position is too small to remove.');
    const sdk = sdkPosition(pool, position, liquidity);
    const min = sdk.burnAmountsWithSlippage(new Percent(slippageBps, 10_000));
    const [min0, min1] = [BigInt(min.amount0.toString()), BigInt(min.amount1.toString())];
    if (!acceptUnprotected) {
        // Both sides valued in token1 at the current price, times 2^192:
        // amount0 * sqrtPriceX96^2 and amount1 * 2^192, exact
        const value0 = BigInt(sdk.amount0.quotient.toString()) * pool.sqrtPriceX96 * pool.sqrtPriceX96;
        const value1 = BigInt(sdk.amount1.quotient.toString()) << 192n;
        const total = value0 + value1;
        const material = (value) => total > 0n && value * 10_000n >= total * BigInt(MATERIAL_SIDE_BPS);
        if ((min0 === 0n && material(value0)) || (min1 === 0n && material(value1))) throw new UnprotectedRemovalError();
    }
    const { tokenId } = position;
    const calls = [
        encodeFunctionData({
            abi: POSITION_MANAGER_ABI,
            functionName: 'decreaseLiquidity',
            args: [{
                tokenId,
                liquidity,
                amount0Min: min0,
                amount1Min: min1,
                deadline,
            }],
        }),
        collectData(tokenId, recipient),
        ...(full ? [encodeFunctionData({ abi: POSITION_MANAGER_ABI, functionName: 'burn', args: [tokenId] })] : []),
    ];
    return {
        to: pool.positionManager,
        data: encodeFunctionData({ abi: POSITION_MANAGER_ABI, functionName: 'multicall', args: [calls] }),
    };
}

/** The position manager call that sends every uncollected fee of the position to `recipient`. */
export const collectFeesCall = (pool, position, recipient) => ({
    to: pool.positionManager,
    data: collectData(position.tokenId, recipient),
});

/**
 * Removes a share of a position, or collects its fees (`percentageBps`
 * omitted), in one transaction from the position's owner. A Safe queues it;
 * a removal's deadline is then SAFE_DEADLINE_SECONDS away and is returned.
 * @returns {Promise<{hash: string, receipt: object} | {queuedInSafe: true, hash: string, deadline: bigint|null}>}
 */
export async function managePosition({
    publicClient, walletClient, account, pool, position, percentageBps, isSafe = false, acceptUnprotected = false,
}) {
    const deadline = percentageBps === undefined ? null : deadlineFor(isSafe);
    const call = percentageBps === undefined
        ? collectFeesCall(pool, position, account)
        : removeCall(pool, position, percentageBps, account, deadline, { acceptUnprotected });
    const hash = await walletClient.sendTransaction({ account, chain: walletClient.chain, to: call.to, data: call.data });
    if (isSafe) return { queuedInSafe: true, hash, deadline };
    const receipt = await confirm({ hash, publicClient, walletClient, isSafe: false });
    return { hash, receipt };
}
