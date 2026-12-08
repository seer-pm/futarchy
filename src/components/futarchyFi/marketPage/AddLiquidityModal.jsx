import React, { useCallback, useState, useEffect } from 'react';
import { Badge, Icon, Notice, Sheet } from '@seer-pm/ui-kit';
import { useAccount, usePublicClient } from 'wagmi';
import { positionsInPool, readPositions } from '../../../utils/poolLiquidity';
import { AMM_BY_CHAIN, categoricalPoolList } from '../../../utils/proposalOutcomes';
import AddLiquidityForm from './AddLiquidityForm';

const AddLiquidityModal = ({ isOpen, onClose, config, categorical }) => {
    const { address, isConnected } = useAccount();
    // Positions are read on the market's chain, whatever network the wallet is on.
    const publicClient = usePublicClient({ chainId: config?.chainId });
    const chainId = config?.chainId;
    // The wallet's positions as last read, with the wallet and chain they were
    // read for and the reload they answer: another wallet hides them, a reread
    // after a transaction keeps them on screen with their actions disabled.
    const [loadedPositions, setLoadedPositions] = useState(null);
    const [positionsReloadKey, setPositionsReloadKey] = useState(0);
    const walletKey = `${address}|${chainId}`;
    // The pool whose deposit form is open, or null for the list of pools.
    const [selectedPool, setSelectedPool] = useState(null);
    // A transaction is in flight: the modal stays open on its form.
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        // Each opening reads the positions again (the read effect below runs
        // on isOpen); the last read is dropped so its actions cannot be used
        if (!isOpen) {
            setSelectedPool(null);
            setLoadedPositions(null);
        }
    }, [isOpen]);

    useEffect(() => {
        if (!isOpen || !isConnected || !address || !publicClient || !AMM_BY_CHAIN[chainId]) return undefined;
        let cancelled = false;
        const answer = { walletKey, reloadKey: positionsReloadKey };
        readPositions({ publicClient, chainId, account: address })
            .then((list) => { if (!cancelled) setLoadedPositions({ ...answer, list }); })
            .catch((error) => {
                console.error('[AddLiquidityModal] Failed to read positions', error);
                if (!cancelled) setLoadedPositions({ ...answer, error: 'Could not load your positions.' });
            });
        return () => { cancelled = true; };
    }, [isOpen, isConnected, address, publicClient, chainId, walletKey, positionsReloadKey]);

    const forThisWallet = loadedPositions?.walletKey === walletKey;
    const positionsRefreshing = !forThisWallet || loadedPositions.reloadKey !== positionsReloadKey;
    const positions = forThisWallet ? loadedPositions.list : undefined;
    const positionsError = forThisWallet && !positionsRefreshing ? loadedPositions.error ?? null : null;

    const reloadPositions = useCallback(() => setPositionsReloadKey((key) => key + 1), []);
    const close = () => {
        if (!busy) onClose();
    };

    if (!isOpen || !config) return null;

    // A categorical market has two pools per answer instead of YES/NO, read
    // from the AMM by useCategoricalMarket; null while they load.
    const isCategorical = !!categorical?.isCategorical;
    const categoricalPools = isCategorical && categorical.allPools
        ? categoricalPoolList(categorical.allPools, {
            address: categorical.proposal.currencyToken,
            name: config.BASE_TOKENS_CONFIG?.currency?.symbol || 'Currency',
        }).map((pool) => ({
            kind: pool.kind,
            name: `${pool.token0.name} / ${pool.token1.name}`,
            tokenA: pool.token0.address,
            tokenB: pool.token1.address,
            exists: pool.address !== null,
        }))
        : null;
    const isLoadingCategoricalPools = isCategorical && !categoricalPools;

    const conditionalPools = isCategorical ? (categoricalPools ?? []).filter((pool) => pool.kind === 'conditional') : [
        {
            name: `YES ${config.BASE_TOKENS_CONFIG?.company?.symbol || 'Company'} / YES ${config.BASE_TOKENS_CONFIG?.currency?.symbol || 'Currency'}`,
            tokenA: config.MERGE_CONFIG?.companyPositions?.yes?.wrap?.wrappedCollateralTokenAddress,
            tokenB: config.MERGE_CONFIG?.currencyPositions?.yes?.wrap?.wrappedCollateralTokenAddress,
        },
        {
            name: `NO ${config.BASE_TOKENS_CONFIG?.company?.symbol || 'Company'} / NO ${config.BASE_TOKENS_CONFIG?.currency?.symbol || 'Currency'}`,
            tokenA: config.MERGE_CONFIG?.companyPositions?.no?.wrap?.wrappedCollateralTokenAddress,
            tokenB: config.MERGE_CONFIG?.currencyPositions?.no?.wrap?.wrappedCollateralTokenAddress,
        }
    ].filter(p => p.tokenA && p.tokenB);

    const predictionPools = isCategorical ? (categoricalPools ?? []).filter((pool) => pool.kind === 'prediction') : [
        {
            name: `YES ${config.BASE_TOKENS_CONFIG?.currency?.symbol || 'Currency'} / ${config.BASE_TOKENS_CONFIG?.currency?.symbol || 'Currency'}`,
            tokenA: config.MERGE_CONFIG?.currencyPositions?.yes?.wrap?.wrappedCollateralTokenAddress,
            tokenB: config.BASE_TOKENS_CONFIG?.currency?.address,
        },
        {
            name: `NO ${config.BASE_TOKENS_CONFIG?.currency?.symbol || 'Currency'} / ${config.BASE_TOKENS_CONFIG?.currency?.symbol || 'Currency'}`,
            tokenA: config.MERGE_CONFIG?.currencyPositions?.no?.wrap?.wrappedCollateralTokenAddress,
            tokenB: config.BASE_TOKENS_CONFIG?.currency?.address,
        }
    ].filter(p => p.tokenA && p.tokenB);

    const tokenPools = isCategorical ? [] : [
        {
            name: `YES ${config.BASE_TOKENS_CONFIG?.company?.symbol || 'Company'} / ${config.BASE_TOKENS_CONFIG?.currency?.symbol || 'Currency'}`,
            tokenA: config.MERGE_CONFIG?.companyPositions?.yes?.wrap?.wrappedCollateralTokenAddress,
            tokenB: config.BASE_TOKENS_CONFIG?.currency?.address,
        },
        {
            name: `NO ${config.BASE_TOKENS_CONFIG?.company?.symbol || 'Company'} / ${config.BASE_TOKENS_CONFIG?.currency?.symbol || 'Currency'}`,
            tokenA: config.MERGE_CONFIG?.companyPositions?.no?.wrap?.wrappedCollateralTokenAddress,
            tokenB: config.BASE_TOKENS_CONFIG?.currency?.address,
        }
    ].filter(p => p.tokenA && p.tokenB);

    // The pool in the DEX's own interface: Uniswap V3 in the pool's fee tier on
    // Ethereum (chain 1), Swapr on other chains
    const createLiquidityUrl = ({ tokenA, tokenB, fee, tickSpacing }) => {
        if (config?.chainId === 1) {
            const feeParam = encodeURIComponent(JSON.stringify({ feeAmount: fee, tickSpacing, isDynamic: false }));
            const priceRangeParam = encodeURIComponent(JSON.stringify({ priceInverted: false, fullRange: true, minPrice: "", maxPrice: "", initialPrice: "" }));
            const depositParam = encodeURIComponent(JSON.stringify({ exactField: "TOKEN0", exactAmounts: {} }));
            return `https://app.uniswap.org/positions/create/v3?currencyA=${tokenA}&currencyB=${tokenB}&chain=ethereum&fee=${feeParam}&hook=undefined&priceRangeState=${priceRangeParam}&depositState=${depositParam}`;
        }
        return `https://v3.swapr.eth.limo/#/add/${tokenA}/${tokenB}/select-pair`;
    };

    const yours = (pool) => (positions ? positionsInPool(positions, pool.tokenA, pool.tokenB).length : 0);

    const renderPoolSection = (title, pools) => {
        if (pools.length === 0) return null;
        return (
            <section className="grid gap-2">
                <h3 className="text-caption font-medium text-fg-2">{title}</h3>
                <ul className="grid gap-1">
                    {pools.map((pool, index) => (
                        <li key={`${pool.tokenA}-${pool.tokenB}-${index}`}>
                            {pool.exists === false && yours(pool) === 0 ? (
                                // Liquidity goes into an existing pool: it is created from Create pool.
                                // A wallet position in another tier keeps the pair open to manage it.
                                <div className="flex min-h-12 items-center justify-between gap-3 rounded-row border border-dashed border-line px-4 py-2 text-ui text-fg-2">
                                    <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{pool.name}</span>
                                    <span className="shrink-0 text-caption">Not created</span>
                                </div>
                            ) : (
                                <button
                                    type="button"
                                    onClick={() => setSelectedPool(pool)}
                                    className="flex min-h-12 w-full cursor-pointer items-center justify-between gap-3 rounded-row bg-surface-2 px-4 py-2 text-left text-ui text-fg transition-colors hover:bg-surface-3"
                                >
                                    <span className="min-w-0 flex-1 font-medium [overflow-wrap:anywhere]">{pool.name}</span>
                                    {yours(pool) > 0 && <Badge tone="info" className="shrink-0">{yours(pool)} yours</Badge>}
                                    <Icon name="chevron-right" size={16} className="shrink-0 text-fg-2" />
                                </button>
                            )}
                        </li>
                    ))}
                </ul>
            </section>
        );
    };

    const dex = config.chainId === 1 ? 'Uniswap V3' : 'Swapr';
    const noPools = !isLoadingCategoricalPools && conditionalPools.length === 0 && predictionPools.length === 0 && tokenPools.length === 0;

    return (
        <Sheet
            open
            onClose={close}
            // A transaction in flight finishes before the sheet closes
            dismissible={!busy}
            title={selectedPool ? selectedPool.name : 'Add liquidity'}
            description={selectedPool
                ? undefined
                : `Earn fees on the trades in a pool. Choose one to deposit tokens you hold on ${dex}, or to manage your positions in it.`}
        >
            {selectedPool ? (
                <AddLiquidityForm
                    pool={selectedPool}
                    chainId={config.chainId}
                    positions={positions && positionsInPool(positions, selectedPool.tokenA, selectedPool.tokenB)}
                    positionsError={positionsError}
                    positionsRefreshing={positionsRefreshing}
                    onPositionsChanged={reloadPositions}
                    externalUrlFor={(pool) => createLiquidityUrl({
                        tokenA: pool.tokenA.address, tokenB: pool.tokenB.address, fee: pool.fee, tickSpacing: pool.tickSpacing,
                    })}
                    onBack={() => setSelectedPool(null)}
                    onBusyChange={setBusy}
                />
            ) : (
                <div className="grid gap-5">
                    <p className="text-caption text-fg-2">To get outcome tokens, split collateral first.</p>
                    {isLoadingCategoricalPools && <p className="animate-pulse text-caption text-fg-2">Loading the pools of each answer…</p>}
                    {isConnected && positions === undefined && !positionsError && (
                        <p className="animate-pulse text-caption text-fg-2">Loading your positions…</p>
                    )}
                    {positionsError && (
                        // Without them, a pair's "yours" count and its positions in other tiers are unknown
                        <Notice tone="neg">
                            {positionsError}{' '}
                            <button type="button" className="cursor-pointer text-link underline" onClick={reloadPositions}>Retry</button>
                        </Notice>
                    )}

                    {renderPoolSection('Conditional pools', conditionalPools)}
                    {renderPoolSection('Prediction pools', predictionPools)}
                    {renderPoolSection('Company token pools', tokenPools)}

                    {noPools && <p className="py-6 text-center text-ui text-fg-2">This market has no liquidity pools.</p>}
                </div>
            )}
        </Sheet>
    );
};

export default AddLiquidityModal;
