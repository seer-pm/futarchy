import { useEffect, useState } from 'react';
import { fetchOnChainResolution, fetchRealityAnswer } from '../../../../utils/onChainResolution';

/**
 * The answer the market's Reality.eth question holds while the market is not
 * resolved yet (utils/onChainResolution.js fetchRealityAnswer). For a
 * categorical market chained over follow-up questions, the question that
 * decides it next: the pending follow-up once the root is resolved.
 *
 * Read again with the page's pool refresh (categorical.refreshKey), since a
 * challenge replaces the answer, its bond and its deadline; whether it is
 * final comes from the latest read, not the clock. A failed read keeps the
 * last answer. Once final, a YES/NO market's payout is read along with it:
 * reported is fetchOnChainResolution's result, and reads stop once it is
 * resolved.
 */
export function useRealityAnswer(config, categorical, status) {
  const family = categorical?.resolution;
  const address = family?.pending?.proposal?.address || config?.MARKET_ADDRESS;
  const chainId = config?.chainId;
  const resolved = status.state === 'resolved' || !!family?.resolved;
  const refreshKey = categorical?.refreshKey;
  // A categorical family re-reads its own payouts (useCategoricalMarket)
  const readsPayout = !categorical?.isCategorical;
  const conditionalTokens = config?.CONDITIONAL_TOKENS_ADDRESS;
  const key = `${chainId}:${address}`;
  const [read, setRead] = useState(null);
  const reported = read?.key === key && !!read.answer?.reported?.resolved;
  useEffect(() => {
    if (!address || resolved || reported) return undefined;
    let cancelled = false;
    fetchRealityAnswer(address, chainId).then(
      async (answer) => {
        // Once final, anyone can call resolve(); the config read it only on load
        const payout = answer?.final && readsPayout
          ? await fetchOnChainResolution(address, conditionalTokens, chainId)
          : null;
        if (!cancelled) setRead({ key, answer: answer && { ...answer, reported: payout } });
      },
      (error) => console.warn('[Reality] Answer read failed:', error?.message),
    );
    return () => { cancelled = true; };
  }, [key, address, chainId, resolved, reported, readsPayout, conditionalTokens, refreshKey]);
  return !resolved && read?.key === key ? read.answer : null;
}
