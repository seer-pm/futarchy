/**
 * SubgraphTradesDataLayer.jsx
 * 
 * Alternative to RecentTradesDataLayer that fetches trades from The Graph subgraph.
 * Activated via ?tradeSource=subgraph URL parameter.
 * 
 * Features:
 * - Fetches swaps from subgraph using pool addresses
 * - Shows "Subgraph" badge
 * - 30s auto-refresh with countdown
 * - Resync button
 * - Last update timestamp
 * - No Supabase connection (completely isolated)
 */

import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { useAccount } from 'wagmi';
import { fetchFormattedTrades, fetchPoolsForProposal } from '../../../utils/subgraphTradesClient';
import { useSubgraphRefresh } from '../../../contexts/SubgraphRefreshContext';
import { SHOW_DATA_DEBUG } from '../../../config/featureFlags';
import { answerColor } from './answerColor';
import WalletName from './WalletName';

const REFRESH_INTERVAL = 45000; // 45 seconds

// The wallet that signed the swap (the indexer's origin), tagged when a
// contract other than a known DEX router called the pool (dexRouters.js):
// bots rotate many signing wallets.
const TraderName = ({ trade, chainId, className }) => (
    <WalletName
        address={trade.userAddress}
        chainId={chainId}
        className={className}
        tag={trade.botContract ? { label: 'likely bot', title: `Traded through contract ${trade.botContract}, which is not a known DEX router. Usually an arbitrage bot, whose trades are signed by many wallets.` } : null}
    />
);

// The trade's answer, or its YES/NO side, as a short colored label.
const OutcomeLabel = ({ trade, answer }) => {
    const side = (trade.outcome.eventSide || '').toLowerCase();
    const label = answer ? answer.label : side.toUpperCase();
    return (
        <span
            title={label}
            style={answer ? { color: answerColor(answer.index) } : undefined}
            className={`block max-w-[160px] truncate text-xs font-semibold ${answer ? '' : side === 'yes' ? 'text-pass' : side === 'no' ? 'text-fail' : 'text-fg-2'}`}
        >
            {label}
        </span>
    );
};

// As in a DEX screener's trade list (defined.fi): a buy shows its
// numbers in green, a sell in red.
const sideColor = (trade) => (trade.outcome.operationSide === 'buy' ? 'text-pos' : 'text-neg');

// The outcome token the trader bought or sold, and the collateral paid or
// received for it. tokenIN is what the trader gave, tokenOUT what they got.
const legsOf = (trade) => (trade.outcome.operationSide === 'buy'
    ? { amount: trade.amount.tokenOUT, total: trade.amount.tokenIN }
    : { amount: trade.amount.tokenIN, total: trade.amount.tokenOUT });

// Time since the trade, short: 12s, 4m, 3h, 2d
const formatAge = (timestamp, now) => {
    const seconds = Math.max(0, Math.floor((now - timestamp) / 1000));
    if (seconds < 60) return `${seconds}s`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h`;
    return `${Math.floor(hours / 24)}d`;
};

// Thousands separators on a plain decimal ("163230.82" → "163,230.82");
// a value already shortened (subscript zeros, K/M) stays as it is
const withSeparators = (value) => (/^\d+(\.\d+)?$/.test(value)
    ? value.replace(/^\d+/, (whole) => Number(whole).toLocaleString('en-US'))
    : value);

const SideArrow = ({ trade }) => (
    <svg className="h-3 w-3 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d={trade.outcome.operationSide === 'buy' ? 'M7 17L17 7M9 7h8v8' : 'M7 7l10 10m0-8v8H9'} />
    </svg>
);

const FilterIcon = ({ className }) => (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 4h18l-7 8.5V19l-4 2v-8.5L3 4z" />
    </svg>
);

const ExternalIcon = ({ className }) => (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
    </svg>
);

const SubgraphTradesDataLayer = ({
    config,
    tokenImages = { company: null, currency: null },
    showMyTrades = false,
    limit = 30,
    // Categorical proposals: answer of each outcome token (answerByToken);
    // trades then show their answer instead of YES/NO
    answers = null,
    // Every proposal whose pools the trades come from, when the market is a
    // family of chained proposals (utils/proposalFamily.js); default the page's
    proposalIds = null
}) => {
    const [trades, setTrades] = useState([]);
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState(null);
    const [lastUpdate, setLastUpdate] = useState(null);
    const [countdown, setCountdown] = useState(REFRESH_INTERVAL / 1000);
    const [isSyncing, setIsSyncing] = useState(false);

    const { address } = useAccount();
    // Recent trades narrowed to one trader, picked from a row's filter button
    // (defined.fi's makerAddress); My trades are always the connected wallet's
    const [maker, setMaker] = useState(null);
    const trader = showMyTrades ? address : maker;
    const filterByTrader = (wallet) => {
        setIsLoading(true);
        setMaker(wallet);
    };
    // My trades without a wallet: nothing to read, or the query would return everyone's trades
    const needsWallet = showMyTrades && !address;
    const intervalRef = useRef(null);
    const countdownRef = useRef(null);
    // The proposal's pool addresses once read (null until then). A ref, not
    // state: as state, every read of an empty list made a new array, which
    // recreated fetchTrades and ran it again at once, in a loop.
    const poolsRef = useRef(null);
    // The latest read: a slower earlier one, such as an all-traders refresh
    // landing after a trader was picked, must not overwrite its results
    const requestRef = useRef(0);
    // A read is in flight: the timed refresh waits for it instead of
    // superseding it, or reads slower than the interval would never land
    const pendingRef = useRef(false);

    // Get proposalId from config
    const proposalId = config?.proposalId || config?.MARKET_ADDRESS;
    const proposalIdsKey = proposalIds?.join(',') ?? '';
    const chainId = config?.chainId || 100;
    // Column headers, as defined.fi names its amount columns by token
    const currencySymbol = config?.BASE_TOKENS_CONFIG?.currency?.symbol || 'Amount';
    const companySymbol = config?.BASE_TOKENS_CONFIG?.company?.symbol || 'Tokens';

    // Fetch pools from subgraph first, then fetch swaps
    const fetchTrades = useCallback(async (showSyncIndicator = true) => {
        // Every call, even one that returns early, makes reads already in
        // flight stale: a read started before the wallet disconnected must
        // not replace "Connect wallet" with its result or error
        const request = ++requestRef.current;
        const isStale = () => request !== requestRef.current;
        pendingRef.current = false;

        if (!proposalId) {
            // Config not ready yet - keep loading state, don't set error
            console.log('[SubgraphTradesDataLayer] Waiting for proposalId...');
            return;
        }

        if (needsWallet) {
            setTrades([]);
            setError(null);
            setIsLoading(false);
            setIsSyncing(false);
            return;
        }

        pendingRef.current = true;

        if (showSyncIndicator) {
            setIsSyncing(true);
        }

        console.log('[SubgraphTradesDataLayer] Fetching trades:', {
            chainId,
            proposalId,
            showMyTrades,
            userAddress: trader || null,
            limit
        });

        try {
            // Step 1: Get pools for this proposal from subgraph (if not already cached)
            // Read the pools again while there are none, so pools created
            // later show up on the next refresh.
            let pools = poolsRef.current;
            if (!pools?.length) {
                const ids = proposalIdsKey ? proposalIdsKey.split(',') : [proposalId];
                console.log('[SubgraphTradesDataLayer] Fetching pools for proposals:', ids);
                const poolsResults = await Promise.all(ids.map((id) => fetchPoolsForProposal(chainId, id)));
                if (isStale()) return;
                const failed = poolsResults.find((result) => result.error);

                if (failed) {
                    setError(failed.error);
                    setIsLoading(false);
                    setIsSyncing(false);
                    return;
                }

                pools = poolsResults.flatMap((result) => result.pools.map(p => p.id));
                poolsRef.current = pools;
                console.log('[SubgraphTradesDataLayer] Found pools:', pools);
            }

            if (pools.length === 0) {
                console.warn('[SubgraphTradesDataLayer] No pools found for proposal');
                setError('No pools found for this proposal');
                setIsLoading(false);
                setIsSyncing(false);
                return;
            }

            // Step 2: Fetch swaps for these pools
            const result = await fetchFormattedTrades(
                chainId,
                pools,
                trader || null,
                limit
            );
            if (isStale()) return;

            if (result.error) {
                setError(result.error);
            } else {
                // SIMPLE: Just use the trades directly from subgraph
                // The subgraph GraphQL query already orders by timestamp desc
                console.log('[SubgraphTradesDataLayer] Received', result.trades.length, 'trades from subgraph');
                setTrades(result.trades);
                setError(null);
            }

            setLastUpdate(result.timestamp);
            setCountdown(REFRESH_INTERVAL / 1000);

        } catch (err) {
            console.error('[SubgraphTradesDataLayer] Fetch error:', err);
            if (!isStale()) setError(err.message);
        } finally {
            if (!isStale()) {
                pendingRef.current = false;
                setIsLoading(false);
                setIsSyncing(false);
            }
        }
    }, [chainId, proposalId, proposalIdsKey, showMyTrades, trader, needsWallet, limit]);

    // Another proposal, or a family's proposals arriving after the page's
    // own: read their pools again.
    useEffect(() => {
        poolsRef.current = null;
    }, [chainId, proposalId, proposalIdsKey]);

    // Initial fetch
    useEffect(() => {
        fetchTrades();
    }, [fetchTrades]);

    // Subscribe to context refresh triggers
    const { tradesRefreshKey } = useSubgraphRefresh();

    // React to external refresh triggers from context, only when the key
    // changes: a new fetchTrades (another trader picked) has its own fetch
    const lastRefreshKeyRef = useRef(tradesRefreshKey);
    useEffect(() => {
        if (tradesRefreshKey !== lastRefreshKeyRef.current) {
            lastRefreshKeyRef.current = tradesRefreshKey;
            console.log('[SubgraphTradesDataLayer] External refresh triggered');
            fetchTrades(false); // silent refresh
        }
    }, [tradesRefreshKey, fetchTrades]);

    // Auto-refresh every 30 seconds
    useEffect(() => {
        intervalRef.current = setInterval(() => {
            if (!pendingRef.current) fetchTrades(false); // Silent refresh
        }, REFRESH_INTERVAL);

        return () => {
            if (intervalRef.current) {
                clearInterval(intervalRef.current);
            }
        };
    }, [fetchTrades]);

    // Countdown timer
    useEffect(() => {
        countdownRef.current = setInterval(() => {
            setCountdown(prev => {
                if (prev <= 1) {
                    return REFRESH_INTERVAL / 1000;
                }
                return prev - 1;
            });
        }, 1000);

        return () => {
            if (countdownRef.current) {
                clearInterval(countdownRef.current);
            }
        };
    }, []);

    // Manual resync
    const handleResync = () => {
        fetchTrades(true);
    };

    // The full date, for the tooltip of a trade's age
    const formatDate = (timestamp) => new Date(timestamp).toLocaleString();
    // The countdown re-renders every second, which keeps the ages current
    const now = Date.now();

    // The trader the list is narrowed to, with the button that clears it
    const traderFilter = maker && !showMyTrades && (
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2 text-xs text-fg-2">
            <FilterIcon className="h-3.5 w-3.5" />
            <span>Trades by</span>
            <WalletName address={maker} chainId={chainId} className="text-fg" />
            <button
                type="button"
                onClick={() => filterByTrader(null)}
                className="ml-auto rounded-full bg-surface-2 px-3 py-1 text-fg hover:bg-surface-3"
            >
                Show all traders
            </button>
        </div>
    );

    // Format "time ago"
    const formatTimeAgo = (timestamp) => {
        if (!timestamp) return 'never';
        const seconds = Math.floor((Date.now() - timestamp) / 1000);
        if (seconds < 5) return 'just now';
        if (seconds < 60) return `${seconds}s ago`;
        const minutes = Math.floor(seconds / 60);
        return `${minutes}m ago`;
    };

    // The answer a trade's pool belongs to, from either of its tokens. Token
    // IDs may carry a chain prefix ("100-0x…").
    const answerOf = (trade) => {
        if (!answers) return null;
        const key = (token) => token?.address?.replace(/^\d+-/, '').toLowerCase();
        return answers.get(key(trade.amount.tokenIN)) ?? answers.get(key(trade.amount.tokenOUT)) ?? null;
    };

    // ALWAYS sort trades by date descending (newest first) before rendering
    // This ensures correct order regardless of how the API returns them
    const sortedTrades = useMemo(() => {
        // A read started before the wallet disconnected may still land
        return needsWallet ? [] : [...trades].sort((a, b) => b.date - a.date);
    }, [trades, needsWallet]);
    const maxTotal = useMemo(() => Math.max(0, ...sortedTrades.map((trade) => legsOf(trade).total.raw || 0)), [sortedTrades]);

    // Loading state
    if (isLoading) {
        return (
            <div>
            {traderFilter}
            <div className="flex items-center justify-center py-12">
                <div className="text-center">
                    <div className="inline-block animate-spin rounded-full h-8 w-8 border-b-2 border-violet mb-4"></div>
                    <p className="text-fg-2">{SHOW_DATA_DEBUG ? 'Loading from Subgraph...' : 'Loading trades...'}</p>
                </div>
            </div>
            </div>
        );
    }

    // Error state
    if (error) {
        return (
            <div>
            {traderFilter}
            <div className="flex items-center justify-center py-12">
                <div className="text-center">
                    <p className="text-neg mb-2">Error loading trades</p>
                    <p className="text-sm text-fg-2">{error}</p>
                    <button
                        onClick={handleResync}
                        className="mt-4 px-4 py-2 bg-violet text-on-violet rounded-row hover:bg-violet-hover"
                    >
                        Retry
                    </button>
                </div>
            </div>
            </div>
        );
    }

    // No trades
    if (sortedTrades.length === 0 && !isLoading) {
        return (
            <div className="relative">
                {/* Subgraph Status Bar */}
                {SHOW_DATA_DEBUG && <div className="flex items-center justify-between px-4 py-2 mb-2 bg-futarchyGray3 dark:bg-futarchyDarkGray3 rounded-lg border border-futarchyGray62 dark:border-futarchyDarkGray42">
                    <div className="flex items-center gap-3">
                        <span className="px-2 py-0.5 text-xs font-medium bg-futarchyTeal4 text-futarchyTeal11 dark:bg-futarchyTeal4/20 dark:text-futarchyTeal7 rounded-full border border-futarchyTeal6 dark:border-futarchyTeal7">
                            Subgraph
                        </span>
                        <span className="text-xs text-fg-2">
                            Updated {formatTimeAgo(lastUpdate)}
                        </span>
                    </div>
                    <div className="flex items-center gap-2">
                        <span className="text-xs text-fg-2 tabular-nums">
                            {countdown}s
                        </span>
                        <button
                            onClick={handleResync}
                            disabled={isSyncing}
                            className="flex items-center gap-1 px-2 py-1 text-xs text-fg-2 hover:text-futarchyViolet9 dark:hover:text-futarchyViolet7 transition-colors"
                        >
                            <svg className={`w-3 h-3 ${isSyncing ? 'animate-spin' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                            </svg>
                            Resync
                        </button>
                    </div>
                </div>}
                {traderFilter}
                <div className="flex items-center justify-center py-12 text-fg-2">
                    {needsWallet
                        ? 'Connect wallet to view your trades'
                        : showMyTrades
                            ? 'You have no trades for this proposal'
                            : maker
                                ? 'This trader has no trades for this proposal'
                                : 'No trades found for this proposal'}
                </div>
            </div>
        );
    }

    // Render trades table
    return (
        <div className="@container relative">
            {/* Subgraph Status Bar */}
            {SHOW_DATA_DEBUG && <div className="flex items-center justify-between px-4 py-2 mb-2 bg-futarchyGray3 dark:bg-futarchyDarkGray3 rounded-lg border border-futarchyGray62 dark:border-futarchyDarkGray42">
                <div className="flex items-center gap-3">
                    <span className="px-2 py-0.5 text-xs font-medium bg-futarchyTeal4 text-futarchyTeal11 dark:bg-futarchyTeal4/20 dark:text-futarchyTeal7 rounded-full border border-futarchyTeal6 dark:border-futarchyTeal7">
                        Subgraph
                    </span>
                    <span className="text-xs text-fg-2">
                        Updated {formatTimeAgo(lastUpdate)}
                    </span>
                </div>
                <div className="flex items-center gap-2">
                    <span className="text-xs text-fg-2 tabular-nums">
                        {countdown}s
                    </span>
                    <button
                        onClick={handleResync}
                        disabled={isSyncing}
                        className="flex items-center gap-1 px-2 py-1 text-xs text-fg-2 hover:text-futarchyViolet9 dark:hover:text-futarchyViolet7 transition-colors"
                    >
                        <svg className={`w-3 h-3 ${isSyncing ? 'animate-spin' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                        </svg>
                        Resync
                    </button>
                </div>
            </div>}

            {traderFilter}

            {/* Table where the section is wide enough for its columns, cards otherwise */}
            <div className="hidden @2xl:block">
                <div className="overflow-y-auto overscroll-contain" style={{ maxHeight: '480px', scrollbarWidth: 'thin' }}>
                    <table className="w-full text-xs">
                        <thead className="sticky top-0 z-10 bg-surface">
                            <tr className="h-9 border-b border-line text-[11px] uppercase tracking-wide text-fg-2">
                                <th className="px-4 text-left font-medium">Age</th>
                                <th className="px-3 text-left font-medium">Outcome</th>
                                {SHOW_DATA_DEBUG && <th className="px-3 text-left font-medium">Pool</th>}
                                <th className="w-[160px] px-3 text-left font-medium">{currencySymbol}</th>
                                <th className="px-3 text-left font-medium">{companySymbol}</th>
                                <th className="px-3 text-left font-medium">Price</th>
                                {!showMyTrades && (
                                    <th className="px-3 text-right font-medium">
                                        <span className={`inline-flex items-center gap-1 ${maker ? 'text-fg' : ''}`}>
                                            Trader
                                            {maker && <FilterIcon className="h-3 w-3" />}
                                        </span>
                                    </th>
                                )}
                                <th className="px-4 text-right font-medium">Actions</th>
                            </tr>
                        </thead>
                        <tbody>
                            {sortedTrades.map((trade, index) => {
                                const answer = answerOf(trade);
                                const color = sideColor(trade);
                                const { amount, total } = legsOf(trade);
                                const isMaker = maker && trade.userAddress?.toLowerCase() === maker.toLowerCase();
                                const isBuy = trade.outcome.operationSide === 'buy';
                                // The trade's size against the largest one listed, on a
                                // square-root scale so one large trade leaves the rest visible
                                const bar = maxTotal > 0 ? Math.max(4, Math.sqrt((total.raw || 0) / maxTotal) * 100) : 0;

                                return (
                                    <tr
                                        key={trade.id || index}
                                        className={`h-11 border-b border-line/60 transition-colors hover:bg-surface-2 ${color}`}
                                    >
                                        <td className="px-4 whitespace-nowrap tabular-nums" title={`${isBuy ? 'Buy' : 'Sell'} · ${formatDate(trade.date)}`}>
                                            <span className="inline-flex items-center gap-2">
                                                <SideArrow trade={trade} />
                                                {formatAge(trade.date, now)}
                                                <span className="sr-only">{isBuy ? 'buy' : 'sell'}</span>
                                            </span>
                                        </td>
                                        <td className="px-3">
                                            <OutcomeLabel trade={trade} answer={answer} />
                                        </td>
                                        {SHOW_DATA_DEBUG && <td className="px-3 text-[10px] text-fg-2">{trade.poolType || 'UNKNOWN'}</td>}
                                        <td className="relative w-[160px] px-3 whitespace-nowrap font-semibold tabular-nums">
                                            <span
                                                aria-hidden="true"
                                                className="absolute inset-y-0 left-0"
                                                style={{
                                                    width: `${bar}%`,
                                                    background: `linear-gradient(to right, transparent, ${isBuy ? 'rgb(34 197 94 / 0.16)' : 'rgb(239 68 68 / 0.16)'})`
                                                }}
                                            />
                                            <span className="relative" title={`${total.value} ${total.symbol}`}>{withSeparators(total.value)}</span>
                                        </td>
                                        <td className="px-3 whitespace-nowrap tabular-nums" title={`${amount.value} ${amount.symbol}`}>
                                            {withSeparators(amount.value)}
                                        </td>
                                        <td title={trade.priceExact} className="px-3 whitespace-nowrap tabular-nums">
                                            {trade.price}
                                        </td>
                                        {!showMyTrades && <td className="px-3">
                                            <span className="flex justify-end">
                                                <TraderName trade={trade} chainId={chainId} className="max-w-[220px] justify-end text-fg" />
                                            </span>
                                        </td>}
                                        <td className="px-4">
                                            <span className="flex items-center justify-end gap-1 text-fg-2">
                                                {!showMyTrades && (
                                                    <button
                                                        type="button"
                                                        onClick={() => filterByTrader(isMaker ? null : trade.userAddress)}
                                                        title={isMaker ? 'Show all traders' : "Show only this trader's trades"}
                                                        aria-label={isMaker ? 'Show all traders' : "Show only this trader's trades"}
                                                        className={`rounded p-1 hover:bg-surface-3 ${isMaker ? 'text-neg' : 'hover:text-fg'}`}
                                                    >
                                                        <FilterIcon className="h-3.5 w-3.5" />
                                                    </button>
                                                )}
                                                {trade.transactionLink && (
                                                    <a
                                                        href={trade.transactionLink}
                                                        target="_blank"
                                                        rel="noopener noreferrer"
                                                        title="View transaction"
                                                        aria-label="View transaction"
                                                        className="rounded p-1 hover:bg-surface-3 hover:text-fg"
                                                    >
                                                        <ExternalIcon className="h-3.5 w-3.5" />
                                                    </a>
                                                )}
                                            </span>
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            </div>

            {/* Narrow section: one compact row per trade */}
            <div className="@2xl:hidden divide-y divide-line/60">
                {sortedTrades.map((trade, index) => {
                    const answer = answerOf(trade);
                    const color = sideColor(trade);
                    const { amount, total } = legsOf(trade);
                    const isMaker = maker && trade.userAddress?.toLowerCase() === maker.toLowerCase();

                    return (
                        <div key={trade.id || index} className="px-4 py-2.5 text-xs">
                            <div className="flex items-center gap-2">
                                <span className={`inline-flex items-center gap-1 font-semibold capitalize ${color}`}><SideArrow trade={trade} />{trade.outcome.operationSide}</span>
                                <OutcomeLabel trade={trade} answer={answer} />
                                <span title={trade.priceExact} className={`ml-auto font-mono tabular-nums ${color}`}>{trade.price}</span>
                                <span className="w-8 text-right tabular-nums text-fg-2" title={formatDate(trade.date)}>{formatAge(trade.date, now)}</span>
                            </div>
                            <div className={`mt-1 flex flex-wrap items-center gap-x-1 font-mono tabular-nums ${color}`}>
                                <span>{withSeparators(amount.value)} <span className="font-sans text-fg-2">{amount.symbol}</span></span>
                                <span className="font-sans text-fg-2">for</span>
                                <span>{withSeparators(total.value)} <span className="font-sans text-fg-2">{total.symbol}</span></span>
                            </div>
                            {!showMyTrades && (
                                <div className="mt-1.5 flex items-center gap-1.5">
                                    <TraderName trade={trade} chainId={chainId} className="min-w-0" />
                                    {!isMaker && (
                                        <button
                                            type="button"
                                            onClick={() => filterByTrader(trade.userAddress)}
                                            aria-label="Show only this trader's trades"
                                            className="shrink-0 rounded p-1 text-fg-2 hover:bg-surface-3 hover:text-fg"
                                        >
                                            <FilterIcon className="h-3.5 w-3.5" />
                                        </button>
                                    )}
                                </div>
                            )}
                        </div>
                    );
                })}
            </div>
        </div>
    );
};

export default SubgraphTradesDataLayer;
