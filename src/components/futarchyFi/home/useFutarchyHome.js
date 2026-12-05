import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useAccount } from 'wagmi';
import { DEFAULT_AGGREGATOR } from '../../../config/subgraphEndpoints';
import { fetchFutarchyHome, fetchProposalCandles } from '../../../services/futarchyHome';

/** Organizations and proposals of the home page; see services/futarchyHome.js */
export function useFutarchyHome() {
    const { address } = useAccount();
    return useQuery({
        queryKey: ['futarchy-home', DEFAULT_AGGREGATOR, address?.toLowerCase() ?? null],
        queryFn: () => fetchFutarchyHome(DEFAULT_AGGREGATOR, address ?? null),
        staleTime: 60_000,
        // A wallet connecting keeps the page on screen while hidden entries load
        placeholderData: keepPreviousData,
    });
}

/**
 * The proposal for "two futures" and its hourly candles: the newest active
 * proposal that has candles on both sides, else the newest proposal that does.
 */
export function useTwoFutures(proposals) {
    const candidates = (proposals || [])
        .filter(p => p.pools?.yes && p.pools?.no)
        .sort((a, b) => (a.state === 'active' ? 0 : 1) - (b.state === 'active' ? 0 : 1) || (b.closeTime || 0) - (a.closeTime || 0))
        .slice(0, 4);
    return useQuery({
        queryKey: ['futarchy-two-futures', candidates.map(p => p.address)],
        enabled: candidates.length > 0,
        staleTime: 60_000,
        queryFn: async () => {
            for (const proposal of candidates) {
                const candles = await fetchProposalCandles(proposal);
                if (candles.yes.length && candles.no.length) return { proposal, candles };
            }
            return null;
        },
    });
}
