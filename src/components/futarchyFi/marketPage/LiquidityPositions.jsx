import React, { useState } from 'react';
import { formatUnits, zeroAddress } from 'viem';
import { useAccount, usePublicClient } from 'wagmi';
import { Badge, Button, Icon, Notice, cn } from '@seer-pm/ui-kit';
import {
    UnprotectedRemovalError,
    feeLabel,
    isFullRange,
    isInRange,
    managePosition,
    owedAmounts,
    positionAmounts,
    removeCall,
    removedLiquidity,
    tickToPrice,
} from '../../../utils/poolLiquidity';
import { describeTxError } from '../../../utils/txErrors';
import { getExplorerTxUrl } from '../../debug/constants/chainConfig';
import { useWalletOnChain } from './showcase/useWalletOnChain';

const REMOVE_OPTIONS_BPS = [2_500, 5_000, 7_500, 10_000];

const formatPrice = (value) => {
    if (!Number.isFinite(value)) return '∞';
    return Number(value.toPrecision(6)).toLocaleString('en-US', { maximumFractionDigits: 12 });
};
// Dust that rounds to zero says so instead of reading like an empty side.
const formatAmount = (raw, decimals) => {
    const [whole, fraction = ''] = formatUnits(raw, decimals).split('.');
    const trimmed = fraction.slice(0, 6).replace(/0+$/, '');
    const text = trimmed ? `${whole}.${trimmed}` : whole;
    return text === '0' && raw > 0n ? '<0.000001' : text;
};
// The position's page in the DEX's own interface, as Seer links Swapr positions
const positionUrl = (chainId, tokenId) => (chainId === 1
    ? `https://app.uniswap.org/positions/v3/ethereum/${tokenId}`
    : `https://v3.swapr.eth.limo/#/pool/${tokenId}`);

export const formatDeadline = (deadline) => new Date(Number(deadline) * 1000).toLocaleString();

/**
 * A transaction's progress or result, with its explorer link. Errors are
 * alerts (the kit's negative Notice); progress and results are read out by a
 * live region that stays mounted, so each new message is announced.
 * @param {{type: 'pending'|'success'|'error', message: string, hash?: string}|null} props.status
 */
export function TxStatus({ status, chainId }) {
    return (
        <>
            <p role="status" className="sr-only">{status && status.type !== 'error' ? status.message : ''}</p>
            {status && (
                <Notice tone={{ pending: 'info', success: 'pos', error: 'neg' }[status.type]}>
                    <span className="flex items-center gap-2">
                        {status.type === 'pending' && <span aria-hidden className="size-3.5 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent motion-reduce:animate-none" />}
                        {status.message}
                    </span>
                    {status.hash && (
                        <a
                            href={getExplorerTxUrl(chainId, status.hash)}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label={`View transaction on ${chainId === 1 ? 'Etherscan' : 'Gnosisscan'}`}
                            className="mt-2 inline-flex items-center gap-1 font-mono text-xs text-link no-underline hover:underline"
                        >
                            {status.hash.slice(0, 10)}…{status.hash.slice(-8)}
                            <Icon name="external-link" size={12} />
                        </a>
                    )}
                </Notice>
            )}
        </>
    );
}

// Whether removing this share would leave a material side without a minimum.
const isUnprotected = (pool, position, bps) => {
    try {
        removeCall(pool, position, bps, zeroAddress, 0n);
        return false;
    } catch (error) {
        return error instanceof UnprotectedRemovalError;
    }
};

function PositionRow({ pool, position, disabled, pendingKind, onAction }) {
    const [removeBps, setRemoveBps] = useState(null);
    const [isRemoveOpen, setIsRemoveOpen] = useState(false);
    const { tokenA, tokenB } = pool;
    const hasLiquidity = position.liquidity > 0n;
    const held = positionAmounts(pool, position);
    const owed = owedAmounts(pool, position);
    const inRange = isInRange(pool, position);
    const tier = feeLabel(pool);
    const range = isFullRange(pool, position)
        ? 'Full range'
        : `${[tickToPrice(pool, position.tickLower), tickToPrice(pool, position.tickUpper)]
            .sort((a, b) => a - b).map(formatPrice).join(' – ')} ${tokenB.symbol} per ${tokenA.symbol}`;
    const describe = (amountA, amountB) => [
        amountA > 0n && `${formatAmount(amountA, tokenA.decimals)} ${tokenA.symbol}`,
        amountB > 0n && `${formatAmount(amountB, tokenB.decimals)} ${tokenB.symbol}`,
    ].filter(Boolean);
    const heldParts = hasLiquidity ? describe(held.amountA, held.amountB) : describe(owed.amountA, owed.amountB);
    const removing = removeBps ? positionAmounts(pool, position, removedLiquidity(position, removeBps)) : null;
    const previewParts = removing ? describe(removing.amountA, removing.amountB) : [];
    const unprotected = removeBps ? isUnprotected(pool, position, removeBps) : false;

    const closeRemove = () => {
        setIsRemoveOpen(false);
        setRemoveBps(null);
    };

    return (
        <li className="grid gap-3 rounded-row bg-surface-2 p-4 text-ui">
            <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                        <a
                            href={positionUrl(pool.chainId, position.tokenId)}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label={`Position #${position.tokenId} on ${pool.chainId === 1 ? 'Uniswap' : 'Swapr'}`}
                            className="inline-flex items-center gap-1 font-medium text-fg no-underline hover:text-link hover:underline"
                        >
                            Position #{position.tokenId.toString()}
                            <Icon name="external-link" size={12} className="text-fg-2" />
                        </a>
                        {hasLiquidity
                            ? <Badge tone={inRange ? 'pos' : 'warn'}>{inRange ? 'In range' : 'Out of range'}</Badge>
                            : <Badge tone="neutral">Closed</Badge>}
                    </div>
                    <div className="mt-1 text-caption text-fg-2">{tier ? `${tier} pool · ` : ''}{range}</div>
                </div>
                <div className="shrink-0 text-right font-mono tabular-nums">
                    <div className="font-sans text-caption text-fg-2">{hasLiquidity ? 'Holding' : 'To collect'}</div>
                    {(heldParts.length ? heldParts : ['0']).map((part) => <div key={part}>{part}</div>)}
                </div>
            </div>

            {hasLiquidity && !inRange && (
                <p className="text-caption text-fg-2">The price is outside this range, so the position is not earning fees.</p>
            )}
            {!hasLiquidity && (
                <p className="text-caption text-fg-2">Its liquidity was removed, but these tokens were not collected yet.</p>
            )}

            {!isRemoveOpen ? (
                <div className="flex gap-2">
                    <Button variant="secondary" small disabled={disabled} onClick={() => onAction(position)}>
                        {pendingKind === 'collect' ? 'Collecting…' : hasLiquidity ? 'Collect fees' : 'Collect'}
                    </Button>
                    {hasLiquidity && (
                        <Button variant="secondary" small disabled={disabled} onClick={() => setIsRemoveOpen(true)}>
                            Remove
                        </Button>
                    )}
                </div>
            ) : (
                <div className="grid gap-2">
                    <div className="text-caption text-fg-2">How much to remove?</div>
                    {/* Styled as the kit's Segmented, which cannot disable one option */}
                    <div role="group" aria-label="Share to remove" className="flex gap-[3px] rounded-full bg-surface-3 p-[3px]">
                        {REMOVE_OPTIONS_BPS.map((bps) => (
                            <button
                                key={bps}
                                type="button"
                                aria-pressed={removeBps === bps}
                                disabled={disabled || removedLiquidity(position, bps) === 0n}
                                onClick={() => setRemoveBps(bps)}
                                className={cn(
                                    'h-[34px] flex-1 cursor-pointer rounded-full px-3 text-caption font-medium transition-colors disabled:cursor-default disabled:opacity-50',
                                    removeBps === bps ? 'bg-surface text-fg shadow-elev-1' : 'text-fg-2 hover:text-fg',
                                )}
                            >
                                {bps === 10_000 ? 'All' : `${bps / 100}%`}
                            </button>
                        ))}
                    </div>
                    {removeBps && (
                        <p className="text-caption text-fg-2">
                            You receive about {previewParts.join(' and ') || '0'}, plus the fees the position earned.
                            {removeBps === 10_000 ? ' The position is closed.' : ''}
                        </p>
                    )}
                    {unprotected && (
                        <Notice tone="warn">
                            This range is too narrow for minimum amounts to protect the withdrawal: if the price moves before it
                            is mined, you may receive only one of the tokens. Remove anyway only if you accept that.
                        </Notice>
                    )}
                    <div className="grid grid-cols-2 gap-2">
                        <Button variant="secondary" small disabled={pendingKind === 'remove'} onClick={closeRemove}>
                            Cancel
                        </Button>
                        <Button
                            variant="primary"
                            small
                            disabled={disabled || !removeBps}
                            onClick={() => onAction(position, removeBps, closeRemove, unprotected)}
                        >
                            {pendingKind === 'remove'
                                ? 'Removing…'
                                : unprotected ? 'Remove anyway'
                                    : removeBps === 10_000 ? 'Remove all' : removeBps ? `Remove ${removeBps / 100}%` : 'Remove'}
                        </Button>
                    </div>
                </div>
            )}
        </li>
    );
}

/**
 * The wallet's positions in one pair's pools, with Collect and Remove
 * (utils/poolLiquidity.js). Each position is valued and removed at the price
 * of the pool of its own fee tier. Renders nothing without a wallet or
 * positions.
 *
 * @param {object[]} props.pools the pair's pools from readLiquidityPools
 * @param {object[]|undefined} props.positions undefined while they load
 * @param {boolean} props.refreshing the positions or pools are being reread: actions wait
 * @param {boolean} props.depositPending a deposit is in flight: actions wait
 * @param {{tokenId: bigint, kind: 'collect'|'remove'}|null} props.pending the position action in
 *   flight; owned by the parent, so the lock outlives this list when it is unmounted
 * @param {(pending: object|null) => void} props.setPending
 * @param {() => void} props.onChanged called after a transaction, failed or not
 */
export default function LiquidityPositions({
    pools, positions, loadError, refreshing, depositPending, pending, setPending, onChanged, onRetry,
}) {
    const { address } = useAccount();
    const chainId = pools[0].chainId;
    const publicClient = usePublicClient({ chainId });
    const walletOnChain = useWalletOnChain(chainId);
    const [status, setStatus] = useState(null);

    if (!address) return null;

    const handleAction = async (pool, position, percentageBps, onDone, acceptUnprotected = false) => {
        const kind = percentageBps === undefined ? 'collect' : 'remove';
        setPending({ tokenId: position.tokenId, kind });
        setStatus({ type: 'pending', message: kind === 'collect' ? 'Collecting...' : 'Removing liquidity...' });
        try {
            const { walletClient, isSafe } = await walletOnChain();
            const result = await managePosition({
                publicClient, walletClient, account: address, pool, position, percentageBps, isSafe, acceptUnprotected,
            });
            if (result.queuedInSafe) {
                setStatus({
                    type: 'success',
                    message: `Queued in your Safe.${result.deadline ? ` Execute it before ${formatDeadline(result.deadline)}; after that, or if the price moved past the minimums, it fails and you can try again here.` : ''} Refresh once it is executed.`,
                });
            } else {
                setStatus({
                    type: 'success',
                    message: kind === 'collect' ? 'Collected.' : percentageBps === 10_000 ? 'Liquidity removed.' : 'Liquidity partially removed.',
                    hash: result.hash,
                });
            }
            onDone?.();
        } catch (error) {
            console.error('[LiquidityPositions] Position action failed', error);
            setStatus({ type: 'error', message: describeTxError(error) });
        }
        setPending(null);
        onChanged();
    };

    if (loadError) {
        return (
            <Notice tone="neg">
                {loadError}{' '}
                <button type="button" className="cursor-pointer text-link underline" onClick={onRetry}>Retry</button>
            </Notice>
        );
    }
    const loading = <p className="animate-pulse text-caption text-fg-2">Loading your positions…</p>;
    if (positions === undefined) return loading;
    // Each position with the pool of its tier
    const rows = positions.flatMap((position) => {
        const pool = pools.find((candidate) => candidate.fee === position.fee);
        return pool ? [{ pool, position }] : [];
    });
    if (rows.length === 0 && !status) {
        // Positions whose tier's pool is still being read
        return refreshing && positions.length > 0 ? loading : null;
    }

    return (
        <section className="grid gap-2">
            <div className="flex items-center justify-between gap-3">
                <h3 className="text-caption font-medium text-fg-2">Your positions</h3>
                {refreshing && <span className="animate-pulse text-caption text-fg-2">Refreshing…</span>}
            </div>
            <TxStatus status={status} chainId={chainId} />
            <ul className="grid gap-2">
                {rows.map(({ pool, position }) => (
                    <PositionRow
                        key={position.tokenId.toString()}
                        pool={pool}
                        position={position}
                        disabled={pending !== null || refreshing || depositPending}
                        pendingKind={pending?.tokenId === position.tokenId ? pending.kind : null}
                        onAction={(...args) => handleAction(pool, ...args)}
                    />
                ))}
            </ul>
        </section>
    );
}
