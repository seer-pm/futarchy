/**
 * DEX Routers
 *
 * Contracts a person's trade goes through on its way to a pool, per chain.
 * A swap whose pool was called by any other contract (the indexer's sender),
 * not by the signing wallet itself, is most likely a trading bot: in the
 * swaps indexed so far those contracts are called by dozens of rotating
 * wallets with tens of thousands of transactions each.
 *
 * No imports, so node:test can load this module directly. The app's own
 * routers are SEER_DEFAULT_SWAP_ROUTER in utils/seerSwap.js.
 */

const ROUTERS = {
    1: [
        '0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45', // Uniswap SwapRouter02 (the app's)
        '0xE592427A0AEce92De3Edee1F18E0157C05861564', // Uniswap V3 SwapRouter
        '0x3fC91A3afd70395Cd496C647d5a6CC9D4B2b7FAD', // Uniswap Universal Router
        '0x66a9893cC07D91D95644AEDD05D03f95e1dBA8Af', // Uniswap Universal Router (v4)
        '0x9008D19f58AAbD9eD0D60971565AA8510560ab41', // CoW Protocol settlement
    ],
    100: [
        '0xfFB643E73f280B97809A8b41f7232AB401a04ee1', // Swapr SwapRouter (the app's)
        '0x9008D19f58AAbD9eD0D60971565AA8510560ab41', // CoW Protocol settlement
    ],
};

export const DEX_ROUTERS_BY_CHAIN = Object.fromEntries(
    Object.entries(ROUTERS).map(([chainId, list]) => [chainId, new Set(list.map((a) => a.toLowerCase()))]),
);

/**
 * The contract that called the pool when it is neither a router of the
 * swap's chain nor the signing wallet, else null.
 *
 * @param {{sender?: string, origin?: string}} swap - indexer swap
 * @param {number} chainId
 * @returns {string|null} lowercase contract address
 */
export function botContractOf(swap, chainId) {
    const sender = swap?.sender?.toLowerCase();
    if (!sender || sender === swap.origin?.toLowerCase()) return null;
    return DEX_ROUTERS_BY_CHAIN[Number(chainId)]?.has(sender) ? null : sender;
}
