import { ethers } from 'ethers';

/**
 * On-chain TWAP of a conditional pool: the company token's mean price in
 * currency over a window, from the pool's tick cumulatives.
 *
 * Algebra pools (Swapr, on Gnosis) answer getTimepoints; Uniswap V3 pools
 * (Ethereum) answer observe, which reverts once the window is older than
 * the pool's observation buffer keeps.
 */

const TWAP_ABI = [
  'function getTimepoints(uint32[] secondsAgos) external view returns (int56[] tickCumulatives, uint160[] secondsPerLiquidityCumulatives, uint112[] volatilityCumulatives, uint256[] volumePerAvgLiquiditys)',
  'function observe(uint32[] secondsAgos) external view returns (int56[] tickCumulatives, uint160[] secondsPerLiquidityCumulativeX128s)',
  'function token0() external view returns (address)',
];

/** The pool oracle each chain's futarchy DEX has */
const ORACLE_BY_CHAIN = { 100: 'getTimepoints', 1: 'observe' };
export const ON_CHAIN_TWAP_CHAINS = Object.keys(ORACLE_BY_CHAIN).map(Number);

/**
 * Where the window stands at nowUnix, and the seconds-ago range to read:
 *   waiting: before it starts, nothing to read;
 *   active:  [start..now];
 *   ended:   [start..end], not the trailing hours.
 */
export function twapPhase(nowUnix, startUnix, durationSeconds) {
  const endUnix = startUnix + durationSeconds;
  if (nowUnix < startUnix) return { phase: 'waiting', startUnix, endUnix };
  return {
    phase: nowUnix < endUnix ? 'active' : 'ended',
    startUnix,
    endUnix,
    secondsAgoStart: Math.max(1, nowUnix - startUnix),
    secondsAgoEnd: nowUnix < endUnix ? 0 : Math.max(0, nowUnix - endUnix),
  };
}

const token0Cache = new Map();

/**
 * @param chainId   picks the pool's oracle (ORACLE_BY_CHAIN)
 * @param provider  ethers v5 provider on the pool's chain
 * @param pool      { address, tokenCompanySlot? }
 * @param options   secondsAgoStart / secondsAgoEnd from twapPhase;
 *   companyTokenAddress decides the price's direction from the pool's token
 *   order; invert (metadata flag) only when token0 cannot be read
 * @returns {Promise<number>} currency per company token
 */
export async function readPoolTwap(chainId, provider, pool, { secondsAgoStart, secondsAgoEnd = 0, companyTokenAddress = null, invert = null }) {
  if (!pool?.address) throw new Error('Missing pool address');
  const aStart = Math.max(0, Math.floor(secondsAgoStart));
  const aEnd = Math.max(0, Math.floor(secondsAgoEnd));
  const oracle = ORACLE_BY_CHAIN[Number(chainId)];
  if (!oracle) throw new Error(`No pool oracle on chain ${chainId}`);
  const contract = new ethers.Contract(pool.address, TWAP_ABI, provider);
  const { tickCumulatives } = await contract[oracle]([aStart, aEnd]);
  const tickDelta = BigInt(tickCumulatives[1].toString()) - BigInt(tickCumulatives[0].toString());
  const rawPrice = Math.pow(1.0001, Number(tickDelta) / Math.max(1, aStart - aEnd));
  if (!Number.isFinite(rawPrice) || rawPrice <= 0) throw new Error('Invalid price data');

  // The raw price is token1 per token0. On-chain token order wins over the
  // metadata flags, which have been wrong before (Kleros KIP markets shipped
  // invertTwapPoolYes/No while PNK was token0).
  let onChainInvert = null;
  if (companyTokenAddress) {
    try {
      const key = pool.address.toLowerCase();
      if (!token0Cache.has(key)) token0Cache.set(key, (await contract.token0()).toLowerCase());
      onChainInvert = token0Cache.get(key) !== companyTokenAddress.toLowerCase();
    } catch (err) {
      console.warn('[TWAP] token0() read failed, falling back to configured inversion:', err?.message);
    }
  }
  const useInversion = onChainInvert ?? invert ?? pool.tokenCompanySlot === 1;
  return useInversion ? 1 / rawPrice : rawPrice;
}
