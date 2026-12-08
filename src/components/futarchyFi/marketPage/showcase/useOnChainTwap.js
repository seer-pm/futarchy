import { useEffect, useRef, useState } from 'react';
import { getRpcProvider } from '../../../../utils/rpcClient';
import { ON_CHAIN_TWAP_CHAINS, readPoolTwap, twapPhase } from '../../../../utils/onChainTwap';

const REFRESH_MS = 30_000;

/**
 * The proposal's TWAP window and, once it has started, the on-chain TWAP of
 * each pool over it (re-read every 30s while the window is open).
 *
 * @param window  { startUnix, endUnix } (utils/futarchySignal twapWindow) or null
 * @param pools   [{ key, pool, companyTokenAddress, invert }]; pool is
 *   { address, tokenCompanySlot? } or null when the answer has no pool
 * @returns {{ phase: 'none'|'waiting'|'active'|'ended', startUnix, endUnix,
 *   supported: boolean, prices: Array<number|null>|null, error: string|null }}
 *   prices follow pools; null until read, or when the chain has no on-chain
 *   TWAP here (supported false) or a read failed (error)
 */
export function useOnChainTwap(chainId, window, pools) {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  const [prices, setPrices] = useState(null);
  const [error, setError] = useState(null);
  const poolsRef = useRef(pools);
  poolsRef.current = pools;

  const supported = ON_CHAIN_TWAP_CHAINS.includes(Number(chainId));
  const start = window?.startUnix ?? null;
  const duration = window ? window.endUnix - window.startUnix : null;
  // Pools are rebuilt on every render; read again only when what is read changes
  const poolsKey = (pools || []).map((p) => `${p.key}:${p.pool?.address}:${p.companyTokenAddress}:${p.invert}`).join('|');

  // The phase changes at the window's edges; a coarse clock is enough
  useEffect(() => {
    const timer = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 15_000);
    return () => clearInterval(timer);
  }, []);
  const phase = start === null ? { phase: 'none' } : twapPhase(now, start, duration);

  useEffect(() => {
    setPrices(null);
    setError(null);
    if (!supported || start === null || phase.phase === 'waiting' || !poolsKey) return undefined;
    let cancelled = false;
    const read = async () => {
      const at = twapPhase(Math.floor(Date.now() / 1000), start, duration);
      try {
        const provider = getRpcProvider(Number(chainId));
        // One failure fails the comparison: no leader while a TWAP is missing
        const result = await Promise.all(poolsRef.current.map((p) => (p.pool?.address
          ? readPoolTwap(chainId, provider, p.pool, { ...at, companyTokenAddress: p.companyTokenAddress, invert: p.invert })
          : null)));
        if (!cancelled) { setPrices(result); setError(null); }
      } catch (err) {
        console.error('[TWAP] Calculation failed:', err);
        if (!cancelled) setError(err?.message || 'Unable to calculate TWAP');
      }
    };
    read();
    const timer = phase.phase === 'active' ? setInterval(read, REFRESH_MS) : null;
    return () => { cancelled = true; clearInterval(timer); };
  }, [supported, chainId, start, duration, phase.phase, poolsKey]);

  return { ...phase, supported, prices, error };
}
