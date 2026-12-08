import { useEffect, useState } from 'react';

const useMarketTabs = (config) => {
  // From the config itself, so the trade panel never renders a resolved market as open
  const marketHasClosed = !!config?.marketInfo?.resolved;

  // Add state for active tab - default to redeem-tokens if market is resolved, otherwise recent-trades-sdk
  const [activeTab, setActiveTab] = useState(
    config?.marketInfo?.resolved ? 'redeem-tokens' : 'recent-trades-sdk'
  );

  // State for Recent Trades filter controls
  const [showMyTrades, setShowMyTrades] = useState(false);
  const [tradesLimit, setTradesLimit] = useState(30);

  // Split Configuration
  useEffect(() => {
    // Switch to redeem-tokens tab when market is resolved
    if (config?.marketInfo?.resolved) setActiveTab('redeem-tokens');
  }, [config]);

  return {
    marketHasClosed,
    activeTab,
    setActiveTab,
    showMyTrades,
    setShowMyTrades,
    tradesLimit,
    setTradesLimit
  };
};

export { useMarketTabs };
