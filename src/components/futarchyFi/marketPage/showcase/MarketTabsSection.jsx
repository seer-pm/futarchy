import { SectionHeader, Segmented } from '@seer-pm/ui-kit';
import RedeemTokens from '../redeemTokens/RedeemTokens';
import PositionsTable from '../PositionsTable';
import SubgraphTradesDataLayer from '../SubgraphTradesDataLayer';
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
  categorical
}) => {
  const { tradesLimit, setTradesLimit, setActiveTab } = tabs;
  // A categorical proposal (useCategoricalMarket) shows its trades, labelled
  // by answer, before and after resolution. Its positions, split, merge and
  // redeem live in CategoricalPositionsPanel in the right column, so it has
  // no Position or Redeem Tokens tab.
  const isCategorical = !!categorical?.isCategorical;
  const marketHasClosed = isCategorical ? false : tabs.marketHasClosed;
  const activeTab = isCategorical && !['recent-trades-sdk', 'my-trades-sdk'].includes(tabs.activeTab)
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
      ...(isCategorical ? [] : [{ value: 'position', label: 'Positions' }]),
    ];
  const showsTrades = activeTab === 'recent-trades-sdk' || activeTab === 'my-trades-sdk';

  return (
    <section aria-labelledby="pp-activity" className="mt-12">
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
            {tabOptions.length > 1 && <Segmented label="Activity" value={activeTab} onChange={setActiveTab} options={tabOptions} />}
          </span>
        )}
      />

      {/* Tab Content */}
      <div>
        {activeTab === 'position' && (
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
        {activeTab === 'redeem-tokens' && (
          <RedeemTokens config={config} positions={positions} isLoadingPositions={isLoadingPositions} onBalancesChanged={refetchBalances} balanceError={balanceError} onRetryBalances={refetchBalances} />
        )}
      </div>
    </section>
  );
};

export { MarketTabsSection };
