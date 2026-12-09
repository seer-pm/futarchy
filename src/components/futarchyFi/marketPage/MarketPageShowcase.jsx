import { useEffect, useState, useCallback, useMemo } from 'react';
import { ENABLE_SUBGRAPH_FOR_ALL_PROPOSALS } from '../../../config/featureFlags';
import ShowcaseSwapComponent from './ShowcaseSwapComponent';
import { useAccount } from 'wagmi';
import { useConnectModal } from '@rainbow-me/rainbowkit';
import { useSnapshotData } from '../../../hooks/useSnapshotData';
import CategoricalSplitMergePanel from './CategoricalSplitMergePanel';
import CategoricalStatusCard from './CategoricalStatusCard';
import CategoricalTradePanel from './CategoricalTradePanel';
import { useYesNoPoolData } from '../../../hooks/usePoolData';
import { FUTARCHY_ROUTER_ADDRESS as DEFAULT_FUTARCHY_ROUTER_ADDRESS } from './constants/contracts';
import { BASE_TOKENS_CONFIG as DEFAULT_BASE_TOKENS_CONFIG } from '../../../constants/addresses';
import { useContractConfig } from '../../../hooks/useContractConfig';
import { useChainValidation } from '../../../hooks/useChainValidation';
import WrongNetworkModal from '../../common/WrongNetworkModal';
import useLatestPrices from '../../../hooks/useLatestPrices';
import { useCurrency, useUpdateCurrencyFromConfig } from '../../../contexts/CurrencyContext';
import { useSdaiRate } from '../../../hooks/useSdaiRate';
import { ProcessingToast, SafeTransactionToast } from './showcase/toasts';
import { PROPOSALS_USING_SUBGRAPH_TRADES, useMarketPageParams } from './showcase/useMarketPageParams';
import { useMarketTabs } from './showcase/useMarketTabs';
import { useTokenImages } from './showcase/useTokenImages';
import { useLivePoolPrices } from './showcase/useLivePoolPrices';
import { useMarketBalances } from './showcase/useMarketBalances';
import { useCategoricalMarket } from './showcase/useCategoricalMarket';
import MarketReliabilityBanner from './showcase/MarketReliabilityBanner';
import { useCollateralFlow } from './showcase/useCollateralFlow';
import { useMarketData } from './showcase/useMarketData';
import { useConfirmSwapState } from './showcase/useConfirmSwapState';
import { useMarketTiming } from './showcase/useMarketTiming';
import { MarketTabsSection } from './showcase/MarketTabsSection';
import { MarketModals } from './showcase/MarketModals';
import { MarketDebugPanels } from './showcase/MarketDebugPanels';
import { useLiquiditySummary } from './showcase/useLiquiditySummary';
import { useProposalStatus } from './showcase/useProposalStatus';
import MarketStats from './proposal/MarketStats';
import { useProposalSummary } from './showcase/useProposalSummary';
import BinaryRead from './proposal/BinaryRead';
import CategoricalRead from './proposal/CategoricalRead';
import { DecisionNote, NearbyProposals, ProposalHeader } from './proposal/ProposalParts';
import Link from 'next/link';
import { AppShell, Breadcrumbs, Button, DisclosureButton, buttonClass, cn } from '@seer-pm/ui-kit';
import QuietLinks from '../../site/QuietLinks';
import { useSiteHeader } from '../../site/siteHeader';
import { LoadError, proposalLabel } from '../home/parts';

const MarketPageShowcase = ({ hidden = false, debugMode = false, proposal = null }) => {
  const [safeToastVisible, setSafeToastVisible] = useState(false);

  const {
    proposalIdForDefaults,
    tradeSourceParam,
    isDebugMode,
    debugAddress
  } = useMarketPageParams({ proposal, debugMode });

  const handleSafeTransaction = useCallback(() => {
    setSafeToastVisible(true);
    // Auto-hide after 10 seconds
    setTimeout(() => setSafeToastVisible(false), 10000);
  }, []);
  const [isPredictionMarketModalOpen, setIsPredictionMarketModalOpen] = useState(false);
  const [isAddLiquidityModalOpen, setIsAddLiquidityModalOpen] = useState(false);
  const [isCreatePoolModalOpen, setIsCreatePoolModalOpen] = useState(false);
  const [isEditProposalModalOpen, setIsEditProposalModalOpen] = useState(false);


  const { address: connectedAddress, isConnected: walletConnected } = useAccount();
  const { selectedCurrency } = useCurrency(); // Get selected currency from context
  const { rate: sdaiRate, isLoading: isLoadingRate, error: rateError } = useSdaiRate(); // Get sDAI rate
  const address = useMemo(() => debugAddress || connectedAddress, [debugAddress, connectedAddress]);
  const isConnected = useMemo(() => debugAddress ? true : walletConnected, [debugAddress, walletConnected]);

  // Add flag to force test pools - set to true to test with specific pool addresses
  const FORCE_TEST_POOLS = false; // Change to true to enable test pools

  // Use the new contract config hook - pass proposal prop if available, otherwise gets from URL parameters or path
  console.log('[MarketPageShowcase] DEBUG inputs:', { proposal, proposalIdForDefaults });
  const { config, loading: configLoading, error: configError, refetch: refetchConfig } = useContractConfig(proposal || proposalIdForDefaults, FORCE_TEST_POOLS);
  console.log('[MarketPageShowcase] DEBUG hook result:', { config, configLoading, configError });

  // DETERMINE TRADE SOURCE (Hybrid Default)
  // 1. If global toggle is enabled, always use subgraph.
  // 2. If param is explicit ('subgraph' or 'supabase'), respect it.
  // 3. If no param, check whitelist.
  const marketAddressForWhitelist = config?.MARKET_ADDRESS || config?.proposalId;
  const isWhitelisted = marketAddressForWhitelist && PROPOSALS_USING_SUBGRAPH_TRADES.some(addr => addr.toLowerCase() === marketAddressForWhitelist.toLowerCase());

  const useSubgraphTrades = ENABLE_SUBGRAPH_FOR_ALL_PROPOSALS
    ? true  // Force subgraph trades when global toggle is enabled
    : (tradeSourceParam === 'subgraph' || (tradeSourceParam !== 'supabase' && isWhitelisted));

  // Update currency context based on this market's config
  useUpdateCurrencyFromConfig(config);

  // Validate user is on correct chain for this market (pass configLoading to wait for config)
  const chainValidation = useChainValidation(config, configLoading);

  // Get currency symbol from config (used for display throughout component)
  const currencySymbol = config?.BASE_TOKENS_CONFIG?.currency?.symbol ||
    config?.metadata?.currencyTokens?.base?.tokenSymbol ||
    (Number(config?.chainId || proposal?.chainId) === 1 ? 'USDS' : 'sDAI');
  const companySymbol = config?.BASE_TOKENS_CONFIG?.company?.symbol || DEFAULT_BASE_TOKENS_CONFIG?.company?.symbol || 'GNO';

  // Check if connected user is the proposal owner (for edit permissions)
  const isProposalOwner = useMemo(() => {
    if (!connectedAddress || !config?.owner) return false;
    return connectedAddress.toLowerCase() === config.owner.toLowerCase();
  }, [connectedAddress, config?.owner]);

  // Get pool data for volume and liquidity
  const { data: poolData, loading: poolDataLoading, error: poolDataError } = useYesNoPoolData(config);

  const latestPrices = useLatestPrices(30000, config);

  // Extract proposalId from config for passing to child components
  const proposalId = config?.proposalId;

  const tabs = useMarketTabs(config);
  const { marketHasClosed } = tabs;
  const tokenImages = useTokenImages(config);

  // Extract config values from useContractConfig (with fallbacks only for essential router addresses)
  const MARKET_ADDRESS = config?.MARKET_ADDRESS; // This comes from the extracted proposal ID
  const FUTARCHY_ROUTER_ADDRESS = config?.FUTARCHY_ROUTER_ADDRESS || DEFAULT_FUTARCHY_ROUTER_ADDRESS;
  const MERGE_CONFIG = config?.MERGE_CONFIG; // This comes from Supabase metadata
  const POOL_CONFIG_YES = config?.POOL_CONFIG_YES; // This comes from Supabase metadata
  const POOL_CONFIG_NO = config?.POOL_CONFIG_NO; // This comes from Supabase metadata
  const POOL_CONFIG_THIRD = config?.POOL_CONFIG_THIRD; // This comes from Supabase metadata
  // Check if spot pool is explicitly disabled in metadata (via spotPool: "0x00")
  // otherwise fallback to checking if a base pool config exists (which might come from defaults)
  const hasSpot = !!config?.BASE_POOL_CONFIG?.address && config?.BASE_POOL_CONFIG?.address !== "0x00";

  // Snapshot integration - fetch Snapshot proposal ID from Supabase using MARKET_ADDRESS
  const useMockSnapshot = process.env.NEXT_PUBLIC_USE_MOCK_SNAPSHOT === 'true';

  const snapshot = useSnapshotData(config?._registryMetadata?.snapshot_id || null, {
    useMock: useMockSnapshot,
    autoFetch: true,
    refreshInterval: 60000, // Refresh every 60 seconds
  });

  // Process the market title with regex to extract components
  const rawMarketTitle = config?.marketInfo?.title || "";
  // Updated regex to match everything after "if" regardless of what comes before it
  const titleMatch = rawMarketTitle.match(/.*if\s+(.*)/i);

  // Extract title components for display
  const marketTitlePrefix = titleMatch ? rawMarketTitle.slice(0, rawMarketTitle.length - titleMatch[1].length).trim() : rawMarketTitle;
  const marketEvent = titleMatch ? titleMatch[1] : "";

  // Get the full description for the smaller text
  const marketDescription = config?.marketInfo?.description || "";
  const marketOutcomes = config?.marketInfo?.outcomes || ["Yes", "No"];

  // Log the loaded configuration
  useEffect(() => {
    if (config) {
      console.log('🌐 Contract config loaded from API:', {
        marketAddress: MARKET_ADDRESS,
        routerAddress: FUTARCHY_ROUTER_ADDRESS,
        mergeConfigLoaded: !!MERGE_CONFIG,
        marketInfo: config.marketInfo,
        parsedTitle: { prefix: marketTitlePrefix, event: marketEvent }
      });
    }
  }, [config]);

  const prices = useLivePoolPrices({ config, configLoading, poolData, poolDataLoading, poolDataError });
  const { newYesPrice, newNoPrice, newBasePrice, livePriceError, pricesUnavailable } = prices;
  const liquiditySummary = useLiquiditySummary({ config, poolData, newYesPrice, newNoPrice, latestPrices });

  const balances = useMarketBalances(config, address, isConnected);
  // N answers plus INVALID: its own positions panel replaces the YES/NO trade,
  // view and balance panels, which read YES/NO tokens.
  const categorical = useCategoricalMarket(config, address);
  // The answer the outcomes card and the trade panel show.
  const [selectedOutcome, setSelectedOutcome] = useState('0');
  const { rawBalances, positions, isLoadingPositions, balanceError, refetchBalances } = balances;
  const collateral = useCollateralFlow(refetchBalances);
  const {
    isCollateralModalOpen,
    showProcessingToast,
    processingStep,
    handleOpenCollateralModal,
    handleToastClick
  } = collateral;

  const [showEventDetails, setShowEventDetails] = useState(false);

  const { marketData } = useMarketData({ config, configLoading, configError });

  const [selectedToken, setSelectedToken] = useState('currency');

  // Open the RainbowKit wallet picker; the chain guard switches networks once
  // connected. (This used to call window.ethereum directly, which reaches
  // whichever extension won the injection race, and set an undefined state.)
  const { openConnectModal } = useConnectModal();
  const handleConnectWallet = () => openConnectModal?.();

  // Listen for account changes
  useEffect(() => {
    if (window.ethereum) {
      window.ethereum.on('chainChanged', () => {
        window.location.reload();
      });
    }

    return () => {
      if (window.ethereum) {
        window.ethereum.removeListener('chainChanged', () => { });
      }
    };
  }, []);

  const confirmSwap = useConfirmSwapState(refetchBalances);

  // Add debugging for latestPrices
  useEffect(() => {
    console.log('[SPOT] latestPrices updated:', {
      loading: latestPrices.loading,
      error: latestPrices.error,
      spotPriceSDAI: latestPrices.spotPriceSDAI,
      yes: latestPrices.yes,
      no: latestPrices.no,
      base: latestPrices.base,
      source: latestPrices.source,
      timestamp: latestPrices.timestamp
    });
  }, [latestPrices]);

  const timing = useMarketTiming(config);

  const rate = { sdaiRate, isLoadingRate, rateError };
  const badgeModals = {
    isPredictionMarketModalOpen,
    setIsPredictionMarketModalOpen,
    isAddLiquidityModalOpen,
    setIsAddLiquidityModalOpen,
    isCreatePoolModalOpen,
    setIsCreatePoolModalOpen,
    isEditProposalModalOpen,
    setIsEditProposalModalOpen
  };

  const status = useProposalStatus(config, timing, categorical);
  const summary = useProposalSummary(config, status);
  const p = summary.proposal;
  const header = useSiteHeader();

  const loading = configLoading || !p;
  const code = p?.code || null;
  const crumbs = [
    { label: 'Organizations', href: '/' },
    ...(summary.org ? [{ label: summary.org.name, href: summary.org.href }] : [{ label: 'Proposals', href: '/proposals' }]),
    { label: p ? proposalLabel(p, 32) : '…' },
  ];
  const isResolved = status.state === 'resolved';
  const snapshotId = snapshot.snapshotProposalId || config?._registryMetadata?.snapshot_id;
  const followUps = categorical?.followUpQuestionLinks ?? [];
  const links = [
    snapshotId && { label: status.state === 'resolved' || snapshot.data?.state === 'closed' ? 'Decided on Snapshot' : 'Vote on Snapshot', href: `https://snapshot.box/#/s:${snapshot.data?.spaceId || 'gnosis.eth'}/proposal/${snapshotId}`, external: true },
    marketData.question_link && { label: followUps.length ? 'Question 1' : 'Reality question', href: marketData.question_link, external: true },
    ...followUps.map((q, i) => ({ label: `Question ${i + 2}`, href: q.link, external: true })),
    config?.marketInfo?.trackProgressLink && { label: 'Market summary', href: config.marketInfo.trackProgressLink, external: true },
    config?.marketInfo?.arbitrageContractAddress && { label: 'Arbitrage contract', href: `https://${Number(config.chainId) === 1 ? 'etherscan.io' : 'gnosisscan.io'}/address/${config.marketInfo.arbitrageContractAddress}`, external: true },
  ].filter(Boolean);

  // Neither pool action until a categorical market's answers are read: its pools are per answer
  const poolsKnown = !categorical.isCategoricalPending && !!config;
  const poolsMissing = poolsKnown && (categorical.isCategorical
    ? (categorical.allPools ?? []).some((row) => !row.chained && !row.residual && (!row.conditional || !row.prediction))
    : !config?.POOL_CONFIG_YES?.address || !config?.POOL_CONFIG_NO?.address);
  const showPredictionMarket = config?.marketInfo?.showPredictionMarket === true && !!config?.BASE_TOKENS_CONFIG?.currency?.address && !!(
    config?.MERGE_CONFIG?.currencyPositions?.yes?.wrap?.wrappedCollateralTokenAddress ||
    config?.MERGE_CONFIG?.currencyPositions?.no?.wrap?.wrappedCollateralTokenAddress);

  const binary = !categorical.isCategorical && !categorical.isCategoricalPending;
  const [buySide, setBuySide] = useState(null);
  // Split, merge and liquidity sit under "More actions" in the side panel; redeeming a
  // resolved categorical market stays in view
  const [moreOpen, setMoreOpen] = useState(false);
  const categoricalRedeem = !!(categorical.resolution?.resolved || categorical.resolution?.pending);
  const chooseSide = (side) => {
    setBuySide({ side, at: Date.now() });
    document.getElementById('pp-trade')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };

  // Phones stack the trade panel last: a bar at the bottom brings it up, until it is in view
  const [tradeInView, setTradeInView] = useState(false);
  useEffect(() => {
    const el = document.getElementById('pp-trade');
    if (!el || !window.IntersectionObserver) return undefined;
    const io = new IntersectionObserver(([entry]) => setTradeInView(entry.isIntersecting));
    io.observe(el);
    return () => io.disconnect();
  }, [loading]);
  const goToTrade = () => document.getElementById('pp-trade')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  // A finished trade's "View positions": the Positions tab of the Activity section
  const showPositions = () => {
    tabs.setActiveTab('position');
    document.getElementById('pp-activity-section')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  };

  let read;
  if (configError && !config) {
    read = <LoadError what="This proposal" onRetry={refetchConfig} />;
  } else if (loading || summary.listLoading) {
    // Until the lists load, a closed proposal has no signal yet and would read its stale last pool prices
    read = <div aria-busy="true" aria-label="Loading the proposal" className="h-72 animate-pulse rounded-panel bg-surface" />;
  } else if (categorical.isCategorical) {
    read = <CategoricalRead config={config} summary={summary} categorical={categorical} selectedKey={selectedOutcome} onSelect={setSelectedOutcome} />;
  } else if (categorical.isCategoricalPending) {
    read = <CategoricalStatusCard categorical={categorical} />;
  } else {
    read = <BinaryRead config={config} summary={summary} live={{ yes: newYesPrice, no: newNoPrice }} status={status} />;
  }

  return (
    <>
      <WrongNetworkModal
        requiredChainId={chainValidation.requiredChainId}
        isOpen={chainValidation.showModal}
        onClose={() => chainValidation.setShowModal(false)}
      />

      <AppShell header={{ ...header, nav: header.nav.map((n) => ({ ...n, current: n.href === '/proposals' })) }}>
        <Breadcrumbs Link={Link} items={crumbs} />
        <MarketReliabilityBanner warnings={categorical.warnings} />
        <ProposalHeader
          code={code}
          status={status}
          chainId={p?.chainId}
          pair={p?.token && p?.currency ? `${p.token}/${p.currency}` : null}
          title={p?.title || marketData.title}
          description={marketData.description}
          loading={loading}
          stats={!loading && (
            <MarketStats
              pool={{ poolData, poolDataLoading, poolDataError }}
              liquiditySummary={liquiditySummary}
              categorical={categorical}
              currency={currencySymbol}
            />
          )}
          actions={isProposalOwner && config?.proposalMetadataAddress
            ? <Button variant="secondary" onClick={() => setIsEditProposalModalOpen(true)}>Edit proposal</Button>
            : null}
        />

        <div className="grid grid-cols-1 items-start gap-6 md:grid-cols-[minmax(0,1fr)_320px] lg:grid-cols-[minmax(0,1fr)_360px] lg:gap-8">
          <div className="min-w-0">
            {read}
            {!loading && <DecisionNote snapshot={snapshot} status={status} />}
            {summary.org && <NearbyProposals orgName={summary.org.name} older={summary.older} newer={summary.newer} />}

            {/* Trades and positions, per answer for a categorical proposal */}
            {!loading && !categorical.isCategoricalPending && <MarketTabsSection
              tabs={tabs}
              balances={balances}
              config={config}
              tokenImages={tokenImages}
              selectedCurrency={selectedCurrency}
              rate={rate}
              setCurrentTransactionData={confirmSwap.setCurrentTransactionData}
              setIsConfirmModalOpen={confirmSwap.setIsConfirmModalOpen}
              categorical={categorical}
              address={address}
              proposalId={proposalId}
              onConnectWallet={handleConnectWallet}
            />}
            <QuietLinks links={links} />
          </div>

          {/* On wider screens the panel stays in view and scrolls by itself when taller than the window.
              The 4px padding keeps the cards' shadows inside the scroll area */}
          <aside id="pp-trade" aria-label="Trade" className="grid min-w-0 scroll-mt-24 grid-cols-[minmax(0,1fr)] gap-3 md:sticky md:top-24 md:-m-1 md:max-h-[calc(100dvh-7rem)] md:overflow-y-auto md:p-1 md:[scrollbar-width:thin]">
            {binary && !isResolved && !loading && (
              <>
                <div className="grid grid-cols-2 gap-2">
                  <button type="button" onClick={() => chooseSide('approved')} className={cn(buttonClass('neutral'), 'h-12 bg-pass-soft text-pass hover:bg-pass-soft hover:shadow-[inset_0_0_0_1px_currentColor]')}>Buy pass</button>
                  <button type="button" onClick={() => chooseSide('reproved')} className={cn(buttonClass('neutral'), 'h-12 bg-fail-soft text-fail hover:bg-fail-soft hover:shadow-[inset_0_0_0_1px_currentColor]')}>Buy fail</button>
                </div>
                <p className="text-xs leading-snug text-fg-2">Pass pays if it passes, fail if it fails. Collateral {currencySymbol}.</p>
              </>
            )}
            {loading ? (
              // Without the config the trade panel would show default tokens and chain
              <div aria-busy="true" aria-label="Loading the trade panel" className="h-[28rem] animate-pulse rounded-card bg-surface shadow-elev-1" />
            ) : categorical.isCategorical ? (
              <>
                <CategoricalTradePanel
                  categorical={categorical}
                  config={config}
                  address={address}
                  selectedKey={selectedOutcome}
                  onSelect={setSelectedOutcome}
                  onConnectWallet={handleConnectWallet}
                  onViewPositions={showPositions}
                />
                {categoricalRedeem && (
                  <CategoricalSplitMergePanel
                    categorical={categorical}
                    config={config}
                    address={address}
                    onConnectWallet={handleConnectWallet}
                  />
                )}
              </>
            ) : categorical.isCategoricalPending ? (
              <CategoricalStatusCard categorical={categorical} title="Trade" />
            ) : (
              <>
                <ShowcaseSwapComponent
                  config={config}
                  positions={positions}
                  prices={{
                    yesPrice: newYesPrice,
                    noPrice: newNoPrice,
                    spotPrice: newBasePrice !== null ? newBasePrice : latestPrices.spotPriceSDAI,
                    isLoading: !pricesUnavailable && (newYesPrice === null || newNoPrice === null),
                    error: pricesUnavailable ? (livePriceError || 'Price data unavailable') : null
                  }}
                  walletBalances={{
                    sdaiBalance: rawBalances.currency,
                    wxdaiBalance: rawBalances.native,
                    nativeBalance: rawBalances.native
                  }}
                  isLoadingBalances={isLoadingPositions}
                  account={address}
                  isConnected={isConnected}
                  onConnectWallet={handleConnectWallet}
                  proposalId={proposalId}
                  marketHasClosed={marketHasClosed}
                  refetchBalances={refetchBalances}
                  choose={buySide}
                  onViewPositions={showPositions}
                />
              </>
            )}
            {!loading && (poolsKnown || (!categorical.isCategoricalPending && !categoricalRedeem)) && (
              <div className="grid gap-3">
                <DisclosureButton
                  open={moreOpen}
                  controls="pp-more"
                  onToggle={() => {
                    setMoreOpen(!moreOpen);
                    // The side panel scrolls by itself: bring what opened into its view
                    if (!moreOpen) requestAnimationFrame(() => document.getElementById('pp-more')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
                  }}
                >
                  More actions
                </DisclosureButton>
                {/* Stays mounted while closed, so a half-typed split amount survives */}
                <div id="pp-more" hidden={!moreOpen} className="grid gap-3">
                  {categorical.isCategorical ? !categoricalRedeem && (
                    <CategoricalSplitMergePanel
                      categorical={categorical}
                      config={config}
                      address={address}
                      onConnectWallet={handleConnectWallet}
                    />
                  ) : !categorical.isCategoricalPending && (
                    <section aria-labelledby="pp-split" className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4 rounded-card bg-surface p-6 shadow-elev-1">
                      <div className="grid gap-1">
                        <h2 id="pp-split" className="text-lead font-medium">Split and merge</h2>
                        <p className="text-xs text-fg-2">Split mints pass and fail tokens; merge turns them back.</p>
                      </div>
                      {address ? (
                        <div className="grid grid-cols-2 gap-2">
                          <Button variant="secondary" onClick={() => handleOpenCollateralModal('add')}>Split</Button>
                          <Button variant="secondary" onClick={() => handleOpenCollateralModal('remove')}>Merge</Button>
                        </div>
                      ) : (
                        <Button small variant="secondary" className="justify-self-start" onClick={handleConnectWallet}>Connect wallet</Button>
                      )}
                    </section>
                  )}
                  {poolsKnown && (
                    <div className="grid gap-2">
                      <Button variant="secondary" block onClick={() => setIsAddLiquidityModalOpen(true)}>Add liquidity</Button>
                      {(poolsMissing || showPredictionMarket) && (
                        <p className="flex flex-wrap gap-2">
                          {poolsMissing && <Button small variant="ghost" onClick={() => setIsCreatePoolModalOpen(true)}>Create pool</Button>}
                          {showPredictionMarket && <Button small variant="ghost" onClick={() => setIsPredictionMarketModalOpen(true)}>Prediction market</Button>}
                        </p>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}
          </aside>
        </div>

        {!loading && !isResolved && (
          <div className={cn('fixed inset-x-0 bottom-0 z-30 bg-bg/95 p-3 shadow-[0_-1px_0_var(--border)] backdrop-blur transition-transform duration-200 md:hidden', tradeInView && 'translate-y-full')}>
            <Button variant="primary" block onClick={goToTrade}>Trade {p ? proposalLabel(p, 32) : ''}</Button>
          </div>
        )}

        {showProcessingToast && processingStep && !isCollateralModalOpen && (
          <ProcessingToast step={processingStep} onToastClick={handleToastClick} />
        )}

        <MarketModals
          collateral={collateral}
          confirmSwap={confirmSwap}
          badgeModals={badgeModals}
          isDebugMode={isDebugMode}
          handleSafeTransaction={handleSafeTransaction}
          address={address}
          positions={positions}
          proposalId={proposalId}
          config={config}
          configLoading={configLoading}
          refetchConfig={refetchConfig}
          categorical={categorical}
        />

        <MarketDebugPanels
          isDebugMode={isDebugMode}
          marketAddress={MARKET_ADDRESS}
          snapshot={snapshot}
          prices={prices}
          positions={positions}
          config={config}
        />

        {safeToastVisible && (
          <SafeTransactionToast onClose={() => setSafeToastVisible(false)} />
        )}
      </AppShell>
    </>
  );
};

export default MarketPageShowcase;
