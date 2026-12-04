"use client";

import { useEffect, useState } from "react";
import Router, { useRouter } from "next/router";
import OrganizationPage from "../components/futarchyFi/organization/OrganizationPage";
import dynamic from 'next/dynamic';

// Import MarketPageShowcase with no SSR
const MarketPageShowcase = dynamic(
  () => import("../components/futarchyFi/marketPage/MarketPageShowcase"),
  {
    ssr: false, loading: () => (
      <div className="flex justify-center items-center min-h-screen bg-white dark:bg-futarchyDarkGray2">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-futarchyLavender"></div>
      </div>
    )
  }
);

export default function MilestonesPage() {
  const router = useRouter();
  const { company_id } = router.query;

  // State to track which component to render
  const [showMarket, setShowMarket] = useState(false);
  // State to track if we're in a loading state
  const [isLoading, setIsLoading] = useState(true);
  // Store the hash to preserve it
  const [hash, setHash] = useState('');
  // Store the effective company ID
  const [effectiveCompanyId, setEffectiveCompanyId] = useState(null);

  useEffect(() => {
    // Wait for router to be ready
    if (!router.isReady) return;

    // Check URL hash when component mounts on client side
    if (typeof window !== 'undefined') {
      // Get and store the current hash
      const currentHash = window.location.hash;
      setHash(currentHash);

      // If the hash matches specific milestone patterns, show MarketPageShowcase instead.
      // Also extract the proposal address from `#milestone:0x...` / `#market:0x...` and
      // surface it as `?proposalId=0x...`, since useContractConfig only reads the proposal
      // ID from the path or query string — without it the swap quoter falls back to v1
      // defaults and shows "Insufficient liquidity".
      //
      // Shallow router.replace (not history.replaceState) keeps Next's router
      // state in step with the URL.
      const syncProposalIdFromHash = (targetHash, { overwrite }) => {
        const hashAddrMatch = targetHash.match(/0x[a-fA-F0-9]{40}/);
        const urlParams = new URLSearchParams(window.location.search);
        const current = urlParams.get('proposalId');
        if (hashAddrMatch && (overwrite ? current !== hashAddrMatch[0] : !current)) {
          urlParams.set('proposalId', hashAddrMatch[0]);
          Router.replace(
            window.location.pathname + '?' + urlParams.toString() + targetHash,
            undefined,
            { shallow: true, scroll: false }
          );
        }
      };

      if (currentHash.includes('milestone') || currentHash.includes('market')) {
        setShowMarket(true);
        syncProposalIdFromHash(currentHash, { overwrite: false });
      }

      // Legacy numeric/slug company IDs name an organization; OrganizationPage
      // finds it by that name in the current aggregator, whose organizations
      // have new addresses.
      const LEGACY_ID_TO_ORG_NAME = {
        '9': 'Gnosis DAO',
        '10': 'Kleros DAO',
        '11': 'VeloraDAO',
        gnosis: 'Gnosis DAO',
        kleros: 'Kleros DAO',
        velora: 'VeloraDAO',
        aave: 'Aave DAO',
        cow: 'CoW DAO',
      };

      const requested = company_id ? String(company_id) : 'gnosis';
      const companyIdToUse = LEGACY_ID_TO_ORG_NAME[requested.toLowerCase()] || requested;

      setEffectiveCompanyId(companyIdToUse);

      console.log('Milestones page initialized:', {
        originalCompanyId: company_id,
        effectiveCompanyId: companyIdToUse,
        hash: currentHash,
        showMarket: currentHash.includes('milestone') || currentHash.includes('market')
      });

      // Listen for hash changes
      const handleHashChange = () => {
        const newHash = window.location.hash;
        setHash(newHash);
        const isMilestone = newHash.includes('milestone') || newHash.includes('market');
        setShowMarket(isMilestone);

        if (isMilestone) {
          syncProposalIdFromHash(newHash, { overwrite: true });
        }
      };

      window.addEventListener('hashchange', handleHashChange);

      // Set loading to false after a brief delay
      const loadingTimer = setTimeout(() => {
        setIsLoading(false);
      }, 300);

      // Clean up
      return () => {
        clearTimeout(loadingTimer);
        window.removeEventListener('hashchange', handleHashChange);
      };
    }
  }, [router.isReady, company_id]);

  // Show loading state initially or while router is not ready
  if (isLoading || !router.isReady) {
    return (
      <div className="flex justify-center items-center min-h-screen bg-bg">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-violet"></div>
      </div>
    );
  }

  // The hash decides between a proposal's market and its organization
  return showMarket ? <MarketPageShowcase /> : <OrganizationPage orgRef={effectiveCompanyId} />;
}
