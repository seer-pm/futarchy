import { useQuery } from '@tanstack/react-query';
import { fetchProposalCandles } from '../../../../services/futarchyHome';
import { proposalCode, ruleOf, twapWindow } from '../../../../utils/futarchySignal';
import { useFutarchyHome } from '../../home/useFutarchyHome';

const sameAddress = (a, b) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

/**
 * The proposal as the home and the lists read it (services/futarchyHome.js):
 * its organization, code, rule, TWAP window and signal, and its older and
 * newer siblings. A proposal the lists do not show (hidden, archived, or
 * under another aggregator) is built from the page config instead, with no
 * organization, siblings or signal.
 *
 * @param config  useContractConfig config
 * @param status  resolveMarketStatus of the market
 */
export function useProposalSummary(config, status) {
  const { data, isLoading } = useFutarchyHome();
  const address = config?.MARKET_ADDRESS;
  const listed = (address && data?.proposals.find((p) => sameAddress(p.address, address))) || null;
  const org = listed ? data.organizations.find((o) => o.id === listed.orgId) || null : null;
  // Newest first; an open proposal with no close time is the newest (the lists put it last)
  const siblings = [...(org?.proposals || [])].sort((a, b) => (b.closeTime ?? Infinity) - (a.closeTime ?? Infinity) || 0);
  const at = listed ? siblings.indexOf(listed) : -1;

  const proposal = listed || (config ? fromConfig(config, status) : null);

  const candles = useQuery({
    queryKey: ['proposal-candles', proposal?.chainId, proposal?.pools?.yes, proposal?.pools?.no, proposal?.startCandleUnix, proposal?.closeTime],
    enabled: !!proposal?.pools?.yes && !!proposal?.pools?.no,
    staleTime: 60_000,
    queryFn: () => fetchProposalCandles(proposal),
  });

  return {
    proposal,
    org,
    // Siblings are newest first
    older: at >= 0 ? siblings[at + 1] || null : null,
    newer: at > 0 ? siblings[at - 1] : null,
    listLoading: isLoading,
    // No pools, no history: an empty one rather than a load that never ends
    candles: proposal?.pools ? candles.data || null : { yes: [], no: [] },
  };
}

function fromConfig(config, status) {
  const info = config.marketInfo || {};
  const question = (info.display_text_0 || info.title || '').trim();
  const event = (info.display_text_1 || '').trim();
  return {
    address: config.MARKET_ADDRESS,
    code: proposalCode(event, question, info.description),
    question,
    event,
    title: [question, event].filter(Boolean).join(' '),
    chainId: Number(config.chainId) || 100,
    state: status.state,
    outcome: status.state === 'resolved' ? status.outcome : null,
    closeTime: status.closeTime,
    token: config.BASE_TOKENS_CONFIG?.company?.symbol || null,
    currency: config.BASE_TOKENS_CONFIG?.currency?.symbol || null,
    pools: config.POOL_CONFIG_YES?.address && config.POOL_CONFIG_NO?.address
      ? { yes: config.POOL_CONFIG_YES.address.toLowerCase(), no: config.POOL_CONFIG_NO.address.toLowerCase() }
      : null,
    startCandleUnix: Number(info.startCandleUnix) || null,
    twapWindow: twapWindow({ twapStartTimestamp: info.twapStartTimestamp, twapDurationHours: info.twapDurationHours }),
    twap: null,
    signal: null,
    rule: ruleOf(config._registryMetadata || {}),
    advice: null,
    against: false,
  };
}
