import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { formatUnits, parseUnits } from 'viem';
import { useAccount, usePublicClient } from 'wagmi';
import { Button, DetailList, Icon, Notice } from '@seer-pm/ui-kit';
import { useAtomicBatch } from '../../../hooks/useAtomicBatch';
import {
    LIQUIDITY_SLIPPAGE_BPS,
    addLiquidity,
    currentPrice,
    depositSides,
    feeLabel,
    isDepositPool,
    mintAmounts,
    newPool,
    pairedAmounts,
    rangeToTicks,
    readLiquidityPools,
    readPairTokens,
    tickToPrice,
} from '../../../utils/poolLiquidity';
import { AMM_BY_CHAIN } from '../../../utils/proposalOutcomes';
import { describeTxError } from '../../../utils/txErrors';
import LiquidityPositions, { TxStatus, formatDeadline } from './LiquidityPositions';
import { useWalletOnChain } from './showcase/useWalletOnChain';

// The field style of the kit's dialogs (CollateralModal)
const fieldClass = 'h-12 w-full rounded-card bg-surface-2 px-4 font-mono text-ui text-fg shadow-[inset_0_0_0_1px_var(--input-border)] outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--focus)] disabled:opacity-60';

const formatPrice = (value) => {
    if (!Number.isFinite(value)) return '∞';
    if (value === 0) return '0';
    return Number(value.toPrecision(6)).toLocaleString('en-US', { maximumFractionDigits: 12 });
};
// Six decimals, unless that would show a positive amount as 0
const formatAmount = (raw, decimals) => {
    const full = formatUnits(raw, decimals);
    const [whole, fraction = ''] = full.split('.');
    const trimmed = fraction.slice(0, 6).replace(/0+$/, '');
    const text = trimmed ? `${whole}.${trimmed}` : whole;
    return text === '0' && raw > 0n ? full : text;
};
// A non-negative decimal the token can represent exactly; null otherwise.
const parseAmount = (value, decimals) => {
    if (!value) return 0n;
    if (!/^(\d+\.?\d*|\.\d+)$/.test(value)) return null;
    if ((value.split('.')[1] ?? '').length > decimals) return null;
    return parseUnits(value, decimals);
};

const STEP_MESSAGES = {
    batch: 'Confirm the approvals and the deposit in your wallet...',
    approval: 'Approving token...',
    mint: 'Adding liquidity...',
};
const CREATE_STEP_MESSAGES = {
    ...STEP_MESSAGES,
    batch: 'Confirm the approvals, the new pool and the deposit in your wallet...',
    mint: 'Creating the pool and adding liquidity...',
};

/**
 * One pair of the market: the wallet's positions in its pools, and a form
 * that deposits tokens the wallet already holds (utils/poolLiquidity.js).
 * When the pair has no pool to deposit into, the form asks for a starting
 * price and the deposit creates the pool. Outcome tokens come from splitting
 * collateral first, in the collateral dialog. While a transaction is in
 * flight it reports busy, and the modal stays open so it cannot be started twice.
 *
 * @param {{name: string, tokenA: string, tokenB: string}} props.pool
 * @param {number} props.chainId the market's chain
 * @param {object[]|undefined} props.positions the wallet's positions in this pair, undefined while they load
 * @param {boolean} props.positionsRefreshing the positions are being reread
 * @param {() => void} props.onPositionsChanged rereads the positions
 * @param {(pool: object) => string} props.externalUrlFor the pool in the DEX's own interface
 * @param {(busy: boolean) => void} props.onBusyChange
 * @param {() => void} [props.onPoolCreated] a deposit created the pool
 */
export default function AddLiquidityForm({
    pool: pair, chainId, positions, positionsError, positionsRefreshing, onPositionsChanged, externalUrlFor, onBack, onBusyChange, onPoolCreated,
}) {
    const { address, isConnected } = useAccount();
    const publicClient = usePublicClient({ chainId });
    const walletOnChain = useWalletOnChain(chainId);
    const batch = useAtomicBatch(chainId);

    // The pools as last read, with the wallet and pair they were read for, the
    // reload they answer and the position tiers they include. Another wallet
    // or pair hides them; a reread after a transaction, or for a new position
    // tier, keeps them on screen but stale until it lands.
    const [reloadKey, setReloadKey] = useState(0);
    const pairKey = `${address}|${chainId}|${pair.tokenA}|${pair.tokenB}`;
    const [loaded, setLoaded] = useState(null); // { pairKey, reloadKey, positionFees, pools, tokens } | { ..., error }
    // The price a deposit creates the pool at, when it has none to deposit into
    const [startPrice, setStartPrice] = useState('');
    const [minPrice, setMinPrice] = useState('');
    const [maxPrice, setMaxPrice] = useState('');
    const [input, setInput] = useState({ field: 'A', value: '' });
    const [status, setStatus] = useState(null);
    // The position action in flight, held here so it outlives the positions list
    const [positionAction, setPositionAction] = useState(null);
    const isSubmitting = status?.type === 'pending';
    const busy = isSubmitting || positionAction !== null;

    useEffect(() => {
        onBusyChange(busy);
    }, [busy, onBusyChange]);
    // Released if the form goes away
    useEffect(() => () => onBusyChange(false), [onBusyChange]);

    // The Uniswap tiers other than the deposit one that the wallet has
    // positions in, whose pools those positions are valued and removed at;
    // '' when there are none (always on Swapr)
    const positionFees = [...new Set((positions ?? []).map((position) => position.fee)
        .filter((fee) => fee !== AMM_BY_CHAIN[chainId]?.fee))]
        .sort((a, b) => a - b).join(',');

    useEffect(() => {
        if (!publicClient) return undefined;
        let cancelled = false;
        const fees = positionFees ? positionFees.split(',').map(Number) : [];
        readLiquidityPools({ publicClient, chainId, tokenA: pair.tokenA, tokenB: pair.tokenB, account: address, fees })
            // Without a pool to deposit into, the tokens a new one would hold
            .then(async (pools) => ({
                pools,
                tokens: pools.some(isDepositPool) ? null : await readPairTokens({ publicClient, tokenA: pair.tokenA, tokenB: pair.tokenB, account: address }),
            }))
            .then(({ pools, tokens }) => { if (!cancelled) setLoaded({ pairKey, reloadKey, positionFees, pools, tokens }); })
            .catch((error) => {
                console.error('[AddLiquidityForm] Failed to read pool', error);
                if (!cancelled) setLoaded({ pairKey, reloadKey, positionFees, error: 'Could not read the pool. Try again in a moment.' });
            });
        return () => { cancelled = true; };
    }, [publicClient, chainId, pair.tokenA, pair.tokenB, address, pairKey, reloadKey, positionFees]);

    const forThisPair = loaded?.pairKey === pairKey;
    const refreshing = !forThisPair || loaded.reloadKey !== reloadKey || loaded.positionFees !== positionFees;
    const pools = forThisPair ? loaded.pools : undefined;
    const loadError = forThisPair && !refreshing ? loaded.error : null;
    // Deposits go to the pair's Swapr pool, or its 0.05% Uniswap pool; without
    // one, to the pool the deposit creates at the starting price
    const depositPool = pools?.find(isDepositPool);
    const tokens = forThisPair ? loaded.tokens ?? null : null;
    const creation = useMemo(() => {
        if (depositPool || !tokens) return null;
        try {
            return { pool: newPool({ chainId, ...tokens }, startPrice) };
        } catch (error) {
            return { error: error.message };
        }
    }, [depositPool, tokens, chainId, startPrice]);
    const pool = depositPool ?? creation?.pool;
    // The pair's tokens, with or without a pool
    const pairTokens = depositPool ?? tokens;

    const refresh = useCallback(() => {
        setReloadKey((current) => current + 1);
        onPositionsChanged();
    }, [onPositionsChanged]);

    const price = pool ? currentPrice(pool) : null;

    const range = useMemo(() => {
        if (!pool) return {};
        try {
            const ticks = rangeToTicks(pool, { minPrice, maxPrice });
            return { ticks, sides: depositSides(pool, ticks) };
        } catch (error) {
            return { error: error.message };
        }
    }, [pool, minPrice, maxPrice]);

    // The typed amount and the other token's amount it takes at the current
    // price; a token the range does not take stays at 0.
    const amounts = useMemo(() => {
        if (!pool || !range.ticks) return null;
        const { needsA, needsB } = range.sides;
        const token = input.field === 'A' ? pool.tokenA : pool.tokenB;
        const typed = parseAmount(input.value, token.decimals);
        if (typed === null) return { error: `Enter a valid amount, with at most ${token.decimals} decimals.` };
        const typedSideNeeded = input.field === 'A' ? needsA : needsB;
        if (!typedSideNeeded || typed === 0n) return { amountA: 0n, amountB: 0n };
        if (!(needsA && needsB)) {
            return input.field === 'A' ? { amountA: typed, amountB: 0n } : { amountA: 0n, amountB: typed };
        }
        const paired = pairedAmounts(pool, range.ticks, input.field, typed);
        return input.field === 'A' ? { amountA: typed, amountB: paired.amountB } : { amountA: paired.amountA, amountB: typed };
    }, [pool, range, input]);

    const validation = useMemo(() => {
        if (!amounts || amounts.error) return amounts?.error ?? null;
        if (amounts.amountA === 0n && amounts.amountB === 0n) return '';
        if (amounts.amountA > pool.tokenA.balance) return `Insufficient ${pool.tokenA.symbol} balance`;
        if (amounts.amountB > pool.tokenB.balance) return `Insufficient ${pool.tokenB.symbol} balance`;
        try {
            mintAmounts(pool, range.ticks, amounts);
            return null;
        } catch (error) {
            return error.message;
        }
    }, [amounts, pool, range.ticks]);

    const handleSubmit = async () => {
        setStatus({ type: 'pending', message: 'Preparing transaction...' });
        try {
            const { walletClient, isSafe } = await walletOnChain();
            const result = await addLiquidity({
                publicClient,
                walletClient,
                account: address,
                pool,
                ticks: range.ticks,
                amountA: amounts.amountA,
                amountB: amounts.amountB,
                isSafe,
                batch,
                onStep: (step) => {
                    const message = (pool.create ? CREATE_STEP_MESSAGES : STEP_MESSAGES)[step];
                    if (message) setStatus({ type: 'pending', message });
                },
            });
            if (result.approvalsQueued) {
                // Nothing else was queued: the deposit is sent once the approvals are executed
                setStatus({
                    type: 'success',
                    message: `Queued the ${result.approvalsQueued.join(' and ')} approval in your Safe. Once your Safe executes it, refresh and add liquidity again to queue the deposit.`,
                });
            } else if (result.queuedInSafe) {
                setStatus({
                    type: 'success',
                    message: `Queued in your Safe${result.batchId ? ', with the approvals it needs, as one transaction' : ''}. Execute it before ${formatDeadline(result.deadline)}; after that, or if the price moved past the minimums, it fails and you can try again here. Refresh once it is executed.`,
                });
                setInput({ field: input.field, value: '' });
            } else {
                setStatus({ type: 'success', message: pool.create ? 'Pool created and liquidity added.' : 'Liquidity added.', hash: result.hash });
                setInput({ field: input.field, value: '' });
            }
            // The market reads its pools again, once the deposit that creates one is sent
            if (pool.create && !result.approvalsQueued) onPoolCreated?.();
        } catch (error) {
            console.error('[AddLiquidityForm] Add liquidity failed', error);
            setStatus({ type: 'error', message: describeTxError(error) });
        }
        // New balances and price: a failed mint is most often a price move.
        refresh();
    };

    const amountField = (field) => {
        const token = field === 'A' ? pairTokens.tokenA : pairTokens.tokenB;
        const needed = range.sides ? (field === 'A' ? range.sides.needsA : range.sides.needsB) : true;
        const derived = amounts && !amounts.error ? (field === 'A' ? amounts.amountA : amounts.amountB) : null;
        const value = !needed
            ? ''
            : input.field === field
                ? input.value
                : derived ? formatAmount(derived, token.decimals) : '';
        const id = `liquidity-amount-${field}`;
        return (
            <div className="grid gap-2">
                <label htmlFor={id} className="text-caption text-fg-2">{token.symbol}</label>
                <div className="flex h-12 items-center gap-2 rounded-card bg-surface-2 pr-2 pl-4 shadow-[inset_0_0_0_1px_var(--input-border)] focus-within:shadow-[inset_0_0_0_2px_var(--focus)]">
                    <input
                        id={id}
                        type="text"
                        inputMode="decimal"
                        autoComplete="off"
                        placeholder={needed ? '0.00' : 'Not needed for this range'}
                        value={value}
                        disabled={!needed}
                        onChange={(e) => {
                            setStatus(null);
                            setInput({ field, value: e.target.value.replace(',', '.').trim() });
                        }}
                        className="h-full w-0 min-w-0 flex-1 bg-transparent font-mono text-body outline-none disabled:opacity-60"
                    />
                    <span className="text-caption text-fg-2">{token.symbol}</span>
                    <button
                        type="button"
                        disabled={!needed}
                        onClick={() => setInput({ field, value: formatUnits(token.balance, token.decimals) })}
                        aria-label={`Max ${token.symbol}`}
                        className="h-8 cursor-pointer rounded-full bg-surface px-3 text-caption hover:bg-surface-3 disabled:cursor-default disabled:opacity-60"
                    >
                        Max
                    </button>
                </div>
                <span className="text-caption text-fg-2">
                    In wallet <b className="font-mono font-normal text-fg tabular-nums">{formatAmount(token.balance, token.decimals)}</b>
                </span>
            </div>
        );
    };

    const canSubmit = isConnected && pool && !refreshing && range.ticks && amounts && validation === null && !busy;
    const tier = feeLabel(pool ?? { fee: AMM_BY_CHAIN[chainId]?.fee });
    const priceWord = pool?.create ? 'starting' : 'current';
    const outsideRangeToken = range.sides && !(range.sides.needsA && range.sides.needsB)
        ? (range.sides.needsA ? pool.tokenA.symbol : pool.tokenB.symbol)
        : null;

    return (
        <div className="grid gap-4">
            <div className="flex items-center justify-between gap-3">
                <Button variant="ghost" small onClick={onBack} disabled={busy}>
                    <Icon name="chevron-right" size={16} className="rotate-180" />
                    All pools
                </Button>
                <Button variant="ghost" small onClick={refresh} disabled={busy || refreshing}>
                    {refreshing && pools ? 'Refreshing…' : 'Refresh'}
                </Button>
            </div>
            <p className="text-caption text-fg-2">
                {chainId === 1 ? `Uniswap V3 pool${tier ? `, ${tier} fee` : ''}` : 'Swapr pool'}. Deposit tokens you hold; to get outcome tokens, split collateral first.
            </p>

            {pools === undefined && !loadError && (
                <p className="animate-pulse py-4 text-center text-caption text-fg-2">Loading the pool…</p>
            )}
            {loadError && <Notice tone="neg">{loadError}</Notice>}
            {tokens && !depositPool && (
                <Notice tone="info">
                    {chainId === 1 ? 'This pair has no 0.05% pool' : 'This pool does not exist'} or it has no price yet. Set its starting price: your deposit creates the pool at that price, in the same transaction.
                </Notice>
            )}

            {pools?.length > 0 && (
                <LiquidityPositions
                    pools={pools}
                    positions={positions}
                    loadError={positionsError}
                    refreshing={refreshing || positionsRefreshing}
                    depositPending={isSubmitting}
                    pending={positionAction}
                    setPending={setPositionAction}
                    onChanged={refresh}
                    onRetry={onPositionsChanged}
                />
            )}

            {pairTokens && (
                // Disabled as a whole while a transaction is in flight
                <fieldset disabled={busy} className="grid min-w-0 gap-4">
                    {depositPool ? (
                        <DetailList
                            className="rounded-row bg-surface-2 p-4"
                            rows={[{
                                key: 'price',
                                label: 'Current price',
                                value: <span className="font-mono">1 {pool.tokenA.symbol} = {formatPrice(price)} {pool.tokenB.symbol}</span>,
                            }]}
                        />
                    ) : (
                        <div className="grid gap-1">
                            <label htmlFor="liquidity-start-price" className="text-caption text-fg-2">
                                Starting price, {pairTokens.tokenB.symbol} per {pairTokens.tokenA.symbol}
                            </label>
                            <input
                                id="liquidity-start-price"
                                type="text"
                                inputMode="decimal"
                                autoComplete="off"
                                placeholder="0.00"
                                value={startPrice}
                                onChange={(e) => {
                                    setStatus(null);
                                    setStartPrice(e.target.value.replace(',', '.').trim());
                                }}
                                className={fieldClass}
                            />
                            {pool && (
                                <span className="text-caption text-fg-2">
                                    On the price grid of the pool: 1 {pool.tokenA.symbol} = {formatPrice(price)} {pool.tokenB.symbol}
                                </span>
                            )}
                            {/* Nothing typed yet is not an error */}
                            {creation?.error && startPrice && <Notice tone="neg">{creation.error}</Notice>}
                        </div>
                    )}

                    <div className="grid gap-2">
                        <h3 className="text-caption font-medium text-fg-2">Price range, {pairTokens.tokenB.symbol} per {pairTokens.tokenA.symbol}</h3>
                        <div className="grid grid-cols-2 gap-2">
                            {[['min', 'Min price', minPrice, setMinPrice], ['max', 'Max price', maxPrice, setMaxPrice]].map(([key, label, value, setValue]) => (
                                <div key={key} className="grid gap-1">
                                    <label htmlFor={`liquidity-${key}-price`} className="text-caption text-fg-2">{label}</label>
                                    <input
                                        id={`liquidity-${key}-price`}
                                        type="text"
                                        inputMode="decimal"
                                        autoComplete="off"
                                        placeholder="0.00"
                                        value={value}
                                        onChange={(e) => setValue(e.target.value.replace(',', '.'))}
                                        className={fieldClass}
                                    />
                                </div>
                            ))}
                        </div>
                        {range.ticks && (
                            <p className="text-caption text-fg-2">
                                Position range, on the price grid of the pool: {
                                    [tickToPrice(pool, range.ticks.tickLower), tickToPrice(pool, range.ticks.tickUpper)]
                                        .sort((a, b) => a - b).map(formatPrice).join(' – ')
                                } {pool.tokenB.symbol}.
                                {outsideRangeToken && ` The ${priceWord} price is outside this range, so it takes only ${outsideRangeToken}.`}
                            </p>
                        )}
                        {/* Nothing typed yet is not an error */}
                        {range.error && (minPrice || maxPrice) && <Notice tone="neg">{range.error}</Notice>}
                    </div>

                    {amountField('A')}
                    {amountField('B')}

                    {validation && <Notice tone="neg">{validation}</Notice>}

                    <p className="text-caption text-fg-2">
                        Approvals are for the exact amounts. The deposit carries minimum amounts set for about {LIQUIDITY_SLIPPAGE_BPS / 100}% of
                        price movement; it fails if the pool would take less than those.
                    </p>

                    <TxStatus status={status} chainId={chainId} />

                    <Button variant="primary" block onClick={handleSubmit} disabled={!canSubmit}>
                        {isSubmitting && <span aria-hidden className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent motion-reduce:animate-none" />}
                        {!isConnected
                            ? 'Connect a wallet'
                            : depositPool
                                ? (isSubmitting ? 'Adding liquidity…' : 'Add liquidity')
                                : (isSubmitting ? 'Creating pool…' : 'Create pool and add liquidity')}
                    </Button>
                </fieldset>
            )}

            {depositPool && (
                <a
                    href={externalUrlFor(pool)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center justify-center gap-1 text-caption text-link no-underline hover:underline"
                >
                    Open this pool in {chainId === 1 ? 'Uniswap' : 'Swapr'}
                    <Icon name="external-link" size={12} />
                </a>
            )}
        </div>
    );
}
