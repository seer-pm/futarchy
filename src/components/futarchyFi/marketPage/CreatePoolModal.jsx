/**
 * CreatePoolModal
 * 
 * Modal for creating missing Futarchy pools.
 * Styled to match AddLiquidityModal (light/dark theme).
 */

import { useState, useEffect, useMemo, useRef } from 'react';
import { Badge, Button, ChainDot, DetailList, Icon, Notice, Sheet, cn } from '@seer-pm/ui-kit';
import { useCreatePool } from '../../../hooks/useCreatePool';
import { CHAIN_CONFIG, getExplorerTxUrl } from '../../debug/constants/chainConfig';
import { useSubgraphRefresh } from '../../../contexts/SubgraphRefreshContext';
import { categoricalPoolList } from '../../../utils/proposalOutcomes';

// Pool type configurations - with clear labels
const POOL_TYPES = {
    CONDITIONAL_YES: {
        label: 'YES Conditional Pool',
        description: 'YES_COMPANY / YES_CURRENCY',
        getTokens: (config) => {
            const companySymbol = config?.BASE_TOKENS_CONFIG?.company?.symbol || config?.metadata?.companyTokens?.base?.tokenSymbol || 'Company';
            const currencySymbol = config?.BASE_TOKENS_CONFIG?.currency?.symbol || config?.metadata?.currencyTokens?.base?.tokenSymbol || 'Currency';
            return {
                token0: config?.metadata?.companyTokens?.yes?.wrappedCollateralTokenAddress,
                token1: config?.metadata?.currencyTokens?.yes?.wrappedCollateralTokenAddress,
                token0Symbol: `YES_${companySymbol}`,
                token1Symbol: `YES_${currencySymbol}`
            };
        }
    },
    CONDITIONAL_NO: {
        label: 'NO Conditional Pool',
        description: 'NO_COMPANY / NO_CURRENCY',
        getTokens: (config) => {
            const companySymbol = config?.BASE_TOKENS_CONFIG?.company?.symbol || config?.metadata?.companyTokens?.base?.tokenSymbol || 'Company';
            const currencySymbol = config?.BASE_TOKENS_CONFIG?.currency?.symbol || config?.metadata?.currencyTokens?.base?.tokenSymbol || 'Currency';
            return {
                token0: config?.metadata?.companyTokens?.no?.wrappedCollateralTokenAddress,
                token1: config?.metadata?.currencyTokens?.no?.wrappedCollateralTokenAddress,
                token0Symbol: `NO_${companySymbol}`,
                token1Symbol: `NO_${currencySymbol}`
            };
        }
    },
    PREDICTION_YES: {
        label: 'YES Prediction Pool',
        description: 'YES_CURRENCY / BASE_CURRENCY',
        getTokens: (config) => {
            const currencySymbol = config?.BASE_TOKENS_CONFIG?.currency?.symbol || config?.metadata?.currencyTokens?.base?.tokenSymbol || 'Currency';
            return {
                token0: config?.metadata?.currencyTokens?.yes?.wrappedCollateralTokenAddress,
                token1: config?.metadata?.currencyTokens?.base?.wrappedCollateralTokenAddress || config?.BASE_TOKENS_CONFIG?.currency?.address,
                token0Symbol: `YES_${currencySymbol}`,
                token1Symbol: currencySymbol
            };
        }
    },
    PREDICTION_NO: {
        label: 'NO Prediction Pool',
        description: 'NO_CURRENCY / BASE_CURRENCY',
        getTokens: (config) => {
            const currencySymbol = config?.BASE_TOKENS_CONFIG?.currency?.symbol || config?.metadata?.currencyTokens?.base?.tokenSymbol || 'Currency';
            return {
                token0: config?.metadata?.currencyTokens?.no?.wrappedCollateralTokenAddress,
                token1: config?.metadata?.currencyTokens?.base?.wrappedCollateralTokenAddress || config?.BASE_TOKENS_CONFIG?.currency?.address,
                token0Symbol: `NO_${currencySymbol}`,
                token1Symbol: currencySymbol
            };
        }
    },
    EXPECTED_VALUE_YES: {
        label: 'YES Expected Value Pool',
        description: 'YES_COMPANY / BASE_CURRENCY',
        getTokens: (config) => {
            const companySymbol = config?.BASE_TOKENS_CONFIG?.company?.symbol || config?.metadata?.companyTokens?.base?.tokenSymbol || 'Company';
            const currencySymbol = config?.BASE_TOKENS_CONFIG?.currency?.symbol || config?.metadata?.currencyTokens?.base?.tokenSymbol || 'Currency';
            return {
                token0: config?.metadata?.companyTokens?.yes?.wrappedCollateralTokenAddress,
                token1: config?.metadata?.currencyTokens?.base?.wrappedCollateralTokenAddress || config?.BASE_TOKENS_CONFIG?.currency?.address,
                token0Symbol: `YES_${companySymbol}`,
                token1Symbol: currencySymbol
            };
        }
    },
    EXPECTED_VALUE_NO: {
        label: 'NO Expected Value Pool',
        description: 'NO_COMPANY / BASE_CURRENCY',
        getTokens: (config) => {
            const companySymbol = config?.BASE_TOKENS_CONFIG?.company?.symbol || config?.metadata?.companyTokens?.base?.tokenSymbol || 'Company';
            const currencySymbol = config?.BASE_TOKENS_CONFIG?.currency?.symbol || config?.metadata?.currencyTokens?.base?.tokenSymbol || 'Currency';
            return {
                token0: config?.metadata?.companyTokens?.no?.wrappedCollateralTokenAddress,
                token1: config?.metadata?.currencyTokens?.base?.wrappedCollateralTokenAddress || config?.BASE_TOKENS_CONFIG?.currency?.address,
                token0Symbol: `NO_${companySymbol}`,
                token1Symbol: currencySymbol
            };
        }
    }
};

export default function CreatePoolModal({ isOpen, onClose, config, categorical, missingPools = [], onPoolCreated }) {
    const [selectedPoolType, setSelectedPoolType] = useState(null);
    const [initialPrice, setInitialPrice] = useState('');
    const chainId = config?.chainId || 100;
    const chainConfig = CHAIN_CONFIG[chainId];

    const {
        createPool,
        reset,
        status,
        txHash,
        poolAddress,
        isCreating,
        isConnected
    } = useCreatePool();

    // Get subgraph refresh function to trigger after pool creation
    const { refreshChart } = useSubgraphRefresh();

    // Trigger chart refresh and config refetch after successful pool creation
    useEffect(() => {
        if (status.type === 'success' && poolAddress) {
            const timer = setTimeout(() => {
                refreshChart();
                // Refetch config to update pool addresses
                if (onPoolCreated) {
                    onPoolCreated();
                }
                // A categorical market reads its pools from the AMM
                categorical?.refetch?.();
            }, 3000);
            return () => clearTimeout(timer);
        }
    }, [status.type, poolAddress, refreshChart, onPoolCreated, categorical]);

    // A categorical market has two pools per answer instead of YES/NO, read
    // from the AMM by useCategoricalMarket; null while they load.
    const categoricalPools = useMemo(() => {
        if (!categorical?.isCategorical || !categorical.allPools) return null;
        return categoricalPoolList(categorical.allPools, {
            address: categorical.proposal.currencyToken,
            name: config?.BASE_TOKENS_CONFIG?.currency?.symbol || 'Currency',
        });
    }, [categorical, config]);
    const isCategorical = !!categorical?.isCategorical;
    // Nothing to create until a categorical market's pools are read, or once all exist
    const offersCreation = !isCategorical || !!categoricalPools?.some((pool) => !pool.address);

    // Get tokens for selected pool type
    const selectedTokens = useMemo(() => {
        if (!selectedPoolType || !config) return null;
        if (isCategorical) {
            const pool = categoricalPools?.find((p) => p.key === selectedPoolType && !p.address);
            return pool ? {
                token0: pool.token0.address,
                token1: pool.token1.address,
                token0Symbol: pool.token0.name,
                token1Symbol: pool.token1.name,
                kind: pool.kind
            } : null;
        }
        return POOL_TYPES[selectedPoolType]?.getTokens(config);
    }, [selectedPoolType, config, isCategorical, categoricalPools]);

    // Track previous isOpen to only reset on actual open
    const prevIsOpenRef = useRef(false);

    // Reset state ONLY when modal transitions from closed to open
    useEffect(() => {
        if (isOpen && !prevIsOpenRef.current) {
            // Modal just opened - reset everything
            reset();
            setSelectedPoolType(null);
            setInitialPrice('');
        }
        prevIsOpenRef.current = isOpen;
    }, [isOpen, reset]);

    // Handle pool creation
    const handleCreatePool = async () => {
        if (!selectedTokens?.token0 || !selectedTokens?.token1) {
            console.error('Missing token addresses');
            return;
        }

        const price = parseFloat(initialPrice);
        if (isNaN(price) || price <= 0) {
            console.error('Invalid price');
            return;
        }

        await createPool({
            token0: selectedTokens.token0,
            token1: selectedTokens.token1,
            initialPrice: price,
            targetChainId: chainId
        });
    };

    // Configure which pool types are enabled - easy to change in future
    // Set to true to enable each pool type category
    const ENABLED_POOL_CATEGORIES = {
        conditional: true,   // YES/NO Conditional pools
        prediction: false,   // YES/NO Prediction pools (currency vs base)
        expectedValue: false // YES/NO Expected Value pools (company vs base)
    };

    // Determine which pools are missing based on enabled categories
    const availablePoolTypes = useMemo(() => {
        if (missingPools.length > 0) return missingPools;

        // Auto-detect from config based on enabled categories
        const missing = [];

        if (ENABLED_POOL_CATEGORIES.conditional) {
            if (!config?.POOL_CONFIG_YES?.address) missing.push('CONDITIONAL_YES');
            if (!config?.POOL_CONFIG_NO?.address) missing.push('CONDITIONAL_NO');
        }

        if (ENABLED_POOL_CATEGORIES.prediction) {
            if (!config?.PREDICTION_POOLS?.yes?.address) missing.push('PREDICTION_YES');
            if (!config?.PREDICTION_POOLS?.no?.address) missing.push('PREDICTION_NO');
        }

        if (ENABLED_POOL_CATEGORIES.expectedValue) {
            // Add detection for expected value pools if needed
            missing.push('EXPECTED_VALUE_YES');
            missing.push('EXPECTED_VALUE_NO');
        }

        return missing;
    }, [config, missingPools]);

    if (!isOpen) return null;

    const ammName = chainConfig?.amm === 'uniswap' ? 'Uniswap V3' : 'Swapr (Algebra)';
    const canCreate = isConnected && selectedPoolType && initialPrice && !isCreating && status.type !== 'success';
    const fieldClass = 'h-12 w-full rounded-card bg-surface-2 px-4 text-ui text-fg shadow-[inset_0_0_0_1px_var(--input-border)] outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--focus)] disabled:opacity-60';
    const statusTone = { pending: 'info', success: 'pos', error: 'neg' }[status.type] || 'neutral';

    return (
        <Sheet
            open
            onClose={onClose}
            // A pool the wallet is creating finishes before the sheet closes
            dismissible={!isCreating}
            title="Create pool"
            description={`Create the pools this proposal is missing, on ${ammName}.`}
        >
            <div className="grid gap-4">
                <ChainDot chainId={chainId} className="text-caption text-fg-2" />

                {/* Categorical: every answer's pools, created or not */}
                {isCategorical && (
                    <section className="grid gap-2">
                        <h3 className="text-caption font-medium text-fg-2">Pools of each answer</h3>
                        {!categoricalPools ? (
                            <p className="animate-pulse text-caption text-fg-2">Loading the pools of each answer…</p>
                        ) : (
                            <ul className="grid gap-1">
                                {categoricalPools.map((pool) => (
                                    <li key={pool.key} className="flex items-center justify-between gap-3 rounded-row bg-surface-2 px-4 py-2 text-caption">
                                        <span className="min-w-0 font-mono [overflow-wrap:anywhere]">{pool.token0.name} / {pool.token1.name}</span>
                                        {pool.address
                                            ? <Badge tone="pos" className="shrink-0"><span title={pool.address}>Created</span></Badge>
                                            : <Badge tone="warn" className="shrink-0">Missing</Badge>}
                                    </li>
                                ))}
                            </ul>
                        )}
                        {categoricalPools && categoricalPools.every((pool) => pool.address) && (
                            <p className="text-caption text-fg-2">Every pool of this market exists. Invalid has no pools.</p>
                        )}
                    </section>
                )}

                {offersCreation && (
                    <>
                        <div className="grid gap-2">
                            <label htmlFor="create-pool-type" className="text-caption text-fg-2">Pool to create</label>
                            <div className="relative">
                                <select
                                    id="create-pool-type"
                                    value={selectedPoolType || ''}
                                    onChange={(e) => setSelectedPoolType(e.target.value)}
                                    disabled={isCreating}
                                    className={cn(fieldClass, 'cursor-pointer appearance-none pr-10')}
                                >
                                    <option value="">Choose a pool</option>
                                    {isCategorical
                                        ? categoricalPools.filter((pool) => !pool.address).map((pool) => (
                                            <option key={pool.key} value={pool.key}>
                                                {pool.answer}: {pool.kind === 'conditional' ? 'conditional' : 'prediction'} pool
                                            </option>
                                        ))
                                        : availablePoolTypes.map((poolType) => (
                                            <option key={poolType} value={poolType}>
                                                {POOL_TYPES[poolType]?.label || poolType}
                                            </option>
                                        ))}
                                </select>
                                <Icon name="chevron-down" size={16} className="pointer-events-none absolute top-1/2 right-4 -translate-y-1/2 text-fg-2" />
                            </div>
                        </div>

                        {selectedTokens && (
                            <DetailList
                                className="rounded-row bg-surface-2 p-4"
                                rows={[
                                    { key: 'pair', label: 'Pair', value: <span className="font-mono">{selectedTokens.token0Symbol || 'Token0'} / {selectedTokens.token1Symbol || 'Token1'}</span> },
                                    { key: 'token0', label: selectedTokens.token0Symbol || 'Token0', value: <span className="font-mono text-caption" title={selectedTokens.token0}>{selectedTokens.token0?.slice(0, 10)}…{selectedTokens.token0?.slice(-6)}</span> },
                                ]}
                            />
                        )}

                        <div className="grid gap-2">
                            <label htmlFor="create-pool-price" className="text-caption text-fg-2">
                                Initial price{selectedTokens ? `, ${selectedTokens.token1Symbol} per ${selectedTokens.token0Symbol}` : ''}
                            </label>
                            <input
                                id="create-pool-price"
                                type="text"
                                inputMode="decimal"
                                autoComplete="off"
                                value={initialPrice}
                                onChange={(e) => setInitialPrice(e.target.value)}
                                placeholder={selectedTokens?.kind === 'prediction' ? '0.25' : '120'}
                                className={cn(fieldClass, 'font-mono')}
                                disabled={isCreating}
                            />
                            <p className="text-xs text-fg-2">
                                {selectedTokens?.kind === 'prediction'
                                    ? "For a prediction pool, the answer's chance, between 0 and 1."
                                    : 'For a conditional pool, usually the spot price of the company token.'}
                            </p>
                        </div>
                    </>
                )}

                {status.type !== 'idle' && (
                    <Notice tone={statusTone}>
                        <span className="flex items-center gap-2">
                            {status.type === 'pending' && <span aria-hidden className="size-3.5 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent motion-reduce:animate-none" />}
                            {status.message}
                        </span>
                        {txHash && (
                            <a href={getExplorerTxUrl(chainId, txHash)} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex items-center gap-1 font-mono text-xs text-link no-underline hover:underline">
                                {txHash.slice(0, 10)}…{txHash.slice(-8)}
                                <Icon name="external-link" size={12} />
                            </a>
                        )}
                    </Notice>
                )}

                {poolAddress && (
                    <Notice tone="pos" title="Pool created">
                        <span className="block font-mono text-xs [overflow-wrap:anywhere]">{poolAddress}</span>
                        <span className="mt-1 block text-fg-2">It can take a few minutes to show up on the page.</span>
                    </Notice>
                )}

                {!isConnected && offersCreation && (
                    <Notice tone="warn">Connect your wallet to create pools.</Notice>
                )}
            </div>

            <div className={cn('mt-6 grid gap-3', offersCreation && 'grid-cols-2')}>
                <Button variant="secondary" block onClick={onClose} disabled={isCreating}>
                    {status.type === 'success' ? 'Close' : 'Cancel'}
                </Button>
                {offersCreation && (
                    <Button variant="primary" block onClick={handleCreatePool} disabled={!canCreate}>
                        {isCreating && <span aria-hidden className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent motion-reduce:animate-none" />}
                        {isCreating ? 'Creating…' : status.type === 'success' ? 'Pool created' : 'Create pool'}
                    </Button>
                )}
            </div>
        </Sheet>
    );
}
