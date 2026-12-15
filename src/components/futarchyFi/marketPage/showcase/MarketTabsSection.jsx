import { SectionHeader, Segmented } from '@seer-pm/ui-kit';
import RedeemTokens from '../redeemTokens/RedeemTokens';
import PositionsTable from '../PositionsTable';
import MarketBalancePanel from '../MarketBalancePanel';
import CategoricalPositionsTable from '../CategoricalPositionsTable';
import SubgraphTradesDataLayer from '../SubgraphTradesDataLayer';
import TopHoldersTable from '../TopHoldersTable';
import { TradeHistoryTable } from './TradeHistoryTable';
import { useMemo } from 'react';
import { answerByToken } from '../../../../utils/proposalOutcomes';
import { familyNodes, familySlots } from '../../../../utils/proposalFamily';

const MarketTabsSection = ({
  tabs,
  balances,
  config,
  tokenImages,
  selectedCurrency,
  rate,
  setCurrentTransactionData,
  setIsConfirmModalOpen,
  categorical,
  address,
  proposalId,
  onConnectWallet
}) => {
  const { tradesLimit, setTradesLimit, setActiveTab } = tabs;
  // A categorical proposal (useCategoricalMarket) shows its trades, labelled
  // by answer, and its positions before and after resolution. Its redeem
  // lives in CategoricalSplitMergePanel in the right column, so it has no
  // Redeem Tokens tab.
  const isCategorical = !!categorical?.isCategorical;
  const marketHasClosed = isCategorical ? false : tabs.marketHasClosed;
  // Holders only matter while the market trades, as with a binary proposal,
  // which shows only Redeem once resolved
  const showsHolders = !(isCategorical && categorical.resolution?.resolved);
  const categoricalTabs = ['recent-trades-sdk', 'my-trades-sdk', 'position', ...(showsHolders ? ['holders'] : [])];
  const activeTab = isCategorical && !categoricalTabs.includes(tabs.activeTab)
    ? 'recent-trades-sdk'
    : tabs.activeTab;
  // Every answer of every proposal of the family, chained ones included:
  // their pools trade too.
  const answers = useMemo(() => (isCategorical
    ? answerByToken(familySlots(categorical.family).filter((slot) => !slot.isInvalid))
    : null), [isCategorical, categorical?.family]);
  const proposalIds = useMemo(() => (isCategorical
    ? familyNodes(categorical.family).map((node) => node.proposal.address.toLowerCase())
    : null), [isCategorical, categorical?.family]);
  const { positions, isLoadingPositions, balanceError, refetchBalances } = balances;
  const { sdaiRate, isLoadingRate, rateError } = rate;

  const tabOptions = marketHasClosed
    ? [{ value: 'redeem-tokens', label: 'Redeem' }]
    : [
      { value: 'recent-trades-sdk', label: 'Recent trades' },
      { value: 'my-trades-sdk', label: 'My trades' },
      { value: 'position', label: 'Positions' },
      ...(showsHolders ? [{ value: 'holders', label: 'Top holders' }] : []),
    ];
  const showsTrades = activeTab === 'recent-trades-sdk' || activeTab === 'my-trades-sdk';

  return (
    <section id="pp-activity-section" aria-labelledby="pp-activity" className="@container mt-12 scroll-mt-24">
      <SectionHeader
        id="pp-activity"
        title={marketHasClosed ? 'Redeem' : 'Activity'}
        aside={(
          <span className="flex flex-wrap items-center gap-2">
            {showsTrades && (
              <select
                aria-label="Trades to show"
                value={tradesLimit}
                onChange={(e) => setTradesLimit(Number(e.target.value))}
                className="h-9 cursor-pointer rounded-full bg-surface-2 px-3 text-caption text-fg"
              >
                <option value={30}>Last 30 trades</option>
                <option value={60}>Last 60 trades</option>
                <option value={90}>Last 90 trades</option>
              </select>
            )}
            {/* The tabs need about 380px, more than the section has on a phone or beside the trade panel, so a narrow section gets a select */}
            {tabOptions.length > 1 && (
              <>
                <select
                  aria-label="Activity"
                  value={activeTab}
                  onChange={(e) => setActiveTab(e.target.value)}
                  className="h-9 cursor-pointer rounded-full bg-surface-2 px-3 text-caption text-fg @lg:hidden"
                >
                  {tabOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
                <span className="hidden @lg:block"><Segmented label="Activity" value={activeTab} onChange={setActiveTab} options={tabOptions} /></span>
              </>
            )}
          </span>
        )}
      />

      {/* Tab Content */}
      <div>
        {activeTab === 'position' && isCategorical && (
          <CategoricalPositionsTable categorical={categorical} config={config} address={address} onConnectWallet={onConnectWallet} />
        )}
        {activeTab === 'position' && !isCategorical && (
          <MarketBalancePanel
            positions={positions}
            address={address}
            isLoadingPositions={isLoadingPositions}
            balanceError={balanceError}
            refetchBalances={refetchBalances}
            proposalId={proposalId}
          />
        )}
        {/* The net pass or fail exposure, with the trade that closes it */}
        {activeTab === 'position' && !isCategorical && address && positions?.wxdai && (
          <div className="mt-3">
            <PositionsTable
              positions={positions}
              selectedCurrency={selectedCurrency}
              sdaiRate={sdaiRate}
              isLoadingRate={isLoadingRate}
              rateError={rateError}
              setCurrentTransactionData={setCurrentTransactionData}
              setIsConfirmModalOpen={setIsConfirmModalOpen}
              config={config}
              isLoadingPositions={isLoadingPositions}
              balanceError={balanceError}
              refetchBalances={refetchBalances}
            />
          </div>
        )}
        {activeTab === 'trade-history' && (
          <div className="overflow-hidden rounded-card bg-surface shadow-elev-1">
            <TradeHistoryTable tokenImages={tokenImages} config={config} />
          </div>
        )}
        {activeTab === 'recent-trades-sdk' && (
          <div className="overflow-hidden rounded-card bg-surface shadow-elev-1">
            <SubgraphTradesDataLayer
              tokenImages={tokenImages}
              config={config}
              showMyTrades={false}
              limit={tradesLimit}
              answers={answers}
              proposalIds={proposalIds}
            />
          </div>
        )}
        {activeTab === 'my-trades-sdk' && (
          <div className="overflow-hidden rounded-card bg-surface shadow-elev-1">
            <SubgraphTradesDataLayer
              tokenImages={tokenImages}
              config={config}
              showMyTrades={true}
              limit={tradesLimit}
              answers={answers}
              proposalIds={proposalIds}
            />
          </div>
        )}
        {activeTab === 'holders' && (
          <TopHoldersTable config={config} proposalIds={proposalIds} answers={answers} />
        )}
        {activeTab === 'redeem-tokens' && (
          <RedeemTokens config={config} positions={positions} isLoadingPositions={isLoadingPositions} onBalancesChanged={refetchBalances} balanceError={balanceError} onRetryBalances={refetchBalances} />
        )}
      </div>
    </section>
  );
};

export { MarketTabsSection };
