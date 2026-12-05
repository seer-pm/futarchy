import React, { useState, useEffect } from 'react';
import { Notice, Sheet } from '@seer-pm/ui-kit';
import PoolLinks from './PoolLinks';
import { useAccount, usePublicClient } from 'wagmi';
import { ethers } from 'ethers';
import { getUserPositions } from '../../../utils/uniswapV3Helper';
import { getEthersProvider } from '../../../utils/ethersAdapters';
import { categoricalPoolList } from '../../../utils/proposalOutcomes';

const AddLiquidityModal = ({ isOpen, onClose, config, categorical }) => {
    const { address, isConnected } = useAccount();
    // Positions are read on the market's chain. Without the chainId this was
    // the wallet's chain, so a wallet on another network scanned the wrong
    // chain and every lookup failed.
    const publicClient = usePublicClient({ chainId: config?.chainId });
    const [positions, setPositions] = useState([]);
    const [isLoadingPositions, setIsLoadingPositions] = useState(false);
    const [fetchError, setFetchError] = useState(null);

    // Fetch positions when modal opens
    useEffect(() => {
        const fetchPositions = async () => {
            if (!isOpen || !isConnected || !config || !publicClient || config.chainId !== 1) {
                setPositions([]);
                return;
            }

            setIsLoadingPositions(true);
            try {
                const provider = getEthersProvider(publicClient);

                // Check ALL pools (Conditional, Prediction, Company)
                const allPoolsToCheck = [
                    ...conditionalPools,
                    ...predictionPools,
                    ...tokenPools
                ];

                // Swapr NFPM on Gnosis Chain
                const SWAPR_NFPM_ADDRESS_GNOSIS = '0x91fD594c46D8B01E62dBDeBed2401dde01817834';

                const positionsPromises = allPoolsToCheck.map(pool =>
                    getUserPositions({
                        provider,
                        userAddress: address,
                        token0: pool.tokenA,
                        token1: pool.tokenB,
                        fee: 500,
                        // Use Swapr contract if on Gnosis (100), otherwise default to Uniswap (Mainnet)
                        managerAddress: config?.chainId == 100 ? SWAPR_NFPM_ADDRESS_GNOSIS : undefined
                    })
                );

                const results = await Promise.all(positionsPromises);

                // Flatten and deduplicate
                const uniquePositions = [];
                const seenIds = new Set();

                results.flat().forEach(pos => {
                    if (!seenIds.has(pos.tokenId)) {
                        seenIds.add(pos.tokenId);
                        uniquePositions.push(pos);
                    }
                });

                setPositions(uniquePositions);
                setFetchError(null);

            } catch (error) {
                console.error("Failed to fetch positions", error);
                if (error.message === "TOO_MANY_POSITIONS" || error.message?.includes("TOO_MANY_POSITIONS")) {
                    setFetchError("TOO_MANY_POSITIONS");
                } else {
                    setFetchError("GENERIC_ERROR");
                }
            } finally {
                setIsLoadingPositions(false);
            }
        };

        fetchPositions();
    }, [isOpen, isConnected, config, publicClient, address, config?.chainId]);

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

    const createLiquidityUrl = (tokenA, tokenB) => {
        // Use Uniswap V3 for Ethereum mainnet (chain 1), Swapr for other chains
        if (config?.chainId === 1) {
            // Uniswap V3 add liquidity URL format with proper fee structure
            const feeParam = encodeURIComponent(JSON.stringify({ feeAmount: 500, tickSpacing: 10, isDynamic: false }));
            const priceRangeParam = encodeURIComponent(JSON.stringify({ priceInverted: false, fullRange: true, minPrice: "", maxPrice: "", initialPrice: "" }));
            const depositParam = encodeURIComponent(JSON.stringify({ exactField: "TOKEN0", exactAmounts: {} }));
            return `https://app.uniswap.org/positions/create/v3?currencyA=${tokenA}&currencyB=${tokenB}&chain=ethereum&fee=${feeParam}&hook=undefined&priceRangeState=${priceRangeParam}&depositState=${depositParam}`;
        }
        return `https://v3.swapr.eth.limo/#/add/${tokenA}/${tokenB}/select-pair`;
    };

    const getPositionsForSection = (sectionPools) => {
        if (!positions || positions.length === 0) return [];
        return positions.filter(pos =>
            sectionPools.some(pool =>
                (pool.tokenA.toLowerCase() === pos.token0.toLowerCase() && pool.tokenB.toLowerCase() === pos.token1.toLowerCase()) ||
                (pool.tokenA.toLowerCase() === pos.token1.toLowerCase() && pool.tokenB.toLowerCase() === pos.token0.toLowerCase())
            )
        );
    };

    const renderPoolSection = (title, pools) => {
        const sectionPositions = getPositionsForSection(pools);
        if (pools.length === 0 && sectionPositions.length === 0) return null;

        return (
            <section className="grid gap-2">
                <h3 className="text-caption font-medium text-fg-2">{title}</h3>
                {pools.length > 0 && (
                    <PoolLinks
                        items={pools.map((pool, i) => ({
                            key: `${pool.tokenA}-${pool.tokenB}-${i}`,
                            label: pool.name,
                            // A missing pool is created from Create pool, not here
                            href: pool.exists === false ? null : createLiquidityUrl(pool.tokenA, pool.tokenB),
                            status: 'Not created',
                        }))}
                    />
                )}
                {sectionPositions.length > 0 && (
                    <>
                        <p className="mt-1 text-xs text-fg-2">Your positions ({sectionPositions.length})</p>
                        <PoolLinks
                            items={sectionPositions.map((pos) => ({
                                key: pos.tokenId,
                                label: `Position #${pos.tokenId}`,
                                note: `Liquidity ${pos.liquidityFormatted || parseFloat(ethers.utils.formatUnits(pos.liquidity, 18)).toFixed(4)}`,
                                href: pos.link,
                            }))}
                        />
                    </>
                )}
            </section>
        );
    };

    const dex = config?.chainId === 1 ? 'Uniswap' : 'Swapr';
    const noPools = !isLoadingCategoricalPools && conditionalPools.length === 0 && predictionPools.length === 0 && tokenPools.length === 0;

    return (
        <Sheet
            open
            onClose={onClose}
            title="Add liquidity"
            description={`Earn fees on the trades in a pool. Each pool opens on ${dex} in a new tab.`}
        >
            <div className="grid gap-5">
                {isLoadingCategoricalPools && <p className="animate-pulse text-caption text-fg-2">Loading the pools of each answer…</p>}
                {config?.chainId === 1 && isLoadingPositions && <p className="animate-pulse text-caption text-fg-2">Looking for your positions…</p>}

                {renderPoolSection('Conditional pools', conditionalPools)}
                {renderPoolSection('Prediction pools', predictionPools)}
                {renderPoolSection('Company token pools', tokenPools)}

                {fetchError === 'TOO_MANY_POSITIONS' ? (
                    <Notice tone="warn" title="More than 50 positions">
                        Looking for your positions is off so the page does not time out. Check that the right wallet is connected.
                    </Notice>
                ) : noPools ? (
                    <p className="py-6 text-center text-ui text-fg-2">This market has no liquidity pools.</p>
                ) : null}
            </div>
        </Sheet>
    );
};

export default AddLiquidityModal;
