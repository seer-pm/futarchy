import { useEffect, useMemo, useState } from 'react';
import { getRpcProvider } from '../../../../utils/rpcClient';
import { fetchOpenInterest, fetchOutcomePools, poolLiquidity } from '../../../../utils/proposalOutcomes';

/**
 * The header's liquidity and open interest (poolLiquidity and
 * fetchOpenInterest in utils/proposalOutcomes.js), for a YES/NO proposal and a
 * categorical one alike. A categorical market's answers, chances and
 * resolution come from useCategoricalMarket. A YES/NO proposal's pools are
 * read here, its chances are its prediction prices, and its winner is the
 * outcome the page shows (useProposalStatus); an Invalid answer pays No. Both
 * reads follow useCategoricalMarket's refreshKey: every 30 seconds and after
 * an operation.
 * @returns {{liquidity: {total: number|null, breakdown: Array}|null,
 *   openInterest: {company: bigint, currency: bigint}|null, loading: boolean, error: boolean}}
 *   liquidity.total is null when the proposal resolved to an answer the page
 *   cannot tell yet; openInterest is null until the slot it counts is known
 */
export function useProposalLiquidity(categorical, status, chainId) {
  const { proposal, refreshKey } = categorical;
  const binary = proposal?.kind === 'binary';

  const [binaryRows, setBinaryRows] = useState(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    setBinaryRows(null);
    setError(false);
  }, [proposal, chainId]);
  // A refresh keeps the last rows until the new ones come, and a failed read
  // is tried again on the next one.
  useEffect(() => {
    if (!binary) return undefined;
    let cancelled = false;
    fetchOutcomePools(proposal, getRpcProvider(chainId), { chainId })
      .then((rows) => {
        if (cancelled) return;
        setBinaryRows(rows.map((row, index) => ({ ...row, label: index === 0 ? 'YES' : 'NO', chance: row.prediction?.price ?? null })));
        setError(false);
      })
      .catch((err) => {
        console.warn('[useProposalLiquidity] Could not read the YES/NO pools:', err?.message);
        if (!cancelled) setError(true);
      });
    return () => { cancelled = true; };
  }, [binary, proposal, chainId, refreshKey]);

  const rows = binary ? binaryRows : (categorical.isCategorical ? categorical.pools : null);

  // winner: the row that won, -1 when none pays, null when resolved to an
  // answer not known (yet), undefined while open. slot: the proposal's slot
  // whose supply is the open interest, the one it paid once resolved; null
  // while that slot is not known.
  const resolved = status.state === 'resolved';
  let winner;
  let slot = 0;
  if (binary) {
    if (resolved) {
      winner = { yes: 0, no: 1, invalid: 1 }[status.outcome] ?? null;
      slot = winner;
    }
  } else {
    const resolution = categorical.resolution;
    if (resolution?.resolved) {
      const won = resolution.winner;
      const index = won && rows ? rows.findIndex((leaf) => leaf.key === won.key) : -1;
      winner = won?.isInvalid ? -1 : (index >= 0 ? index : null);
    } else if (resolved) {
      // The page knows it resolved, the on-chain resolution is not read yet
      winner = null;
    }
    slot = resolution?.paid[0]?.index ?? (resolved ? null : 0);
  }

  const liquidity = useMemo(() => {
    if (!rows) return null;
    const result = poolLiquidity(rows, winner ?? undefined);
    return winner === null ? { ...result, total: null } : result;
  }, [rows, winner]);

  const [openInterest, setOpenInterest] = useState(null);
  useEffect(() => {
    setOpenInterest(null);
  }, [proposal, slot, chainId]);
  useEffect(() => {
    if (!proposal || slot === null) return undefined;
    let cancelled = false;
    fetchOpenInterest(proposal, getRpcProvider(chainId), slot)
      .then((result) => { if (!cancelled) setOpenInterest(result); })
      .catch((err) => console.warn('[useProposalLiquidity] Could not read the open interest:', err?.message));
    return () => { cancelled = true; };
  }, [proposal, slot, chainId, refreshKey]);

  return { liquidity, openInterest, loading: !rows && !error, error: error && !rows };
}
