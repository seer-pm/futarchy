/**
 * RPC access for reads, one path for viem and ethers.
 *
 * Endpoint choice is left to viem's `fallback` transport over the list in
 * config/rpcEndpoints.js (configured endpoint first, public ones after):
 *
 *   - every request starts at the configured endpoint (`rank: false`), so a
 *     transient failure moves only that request to a public endpoint and the
 *     next one is back on the primary;
 *   - a contract error (revert, out of gas, invalid opcode) is the answer,
 *     not an endpoint failure: it is thrown as is, without trying another
 *     endpoint and without retrying;
 *   - no outer retry: viem would retry -32603, which some nodes use for a
 *     revert, and the callers (TanStack Query, the hooks' refresh timers)
 *     already retry reads.
 *
 * The ethers v5 provider handed to the rest of the app sends through the same
 * transport, so ethers code gets the same fallback with no switching of its
 * own. Its network is stated, so ethers never asks for eth_chainId.
 */

import { ethers } from 'ethers';
import { RpcRequestError, createPublicClient, fallback, http, shouldThrow as viemShouldThrow } from 'viem';
import { gnosis, mainnet } from 'viem/chains';
import { RPC_ENDPOINTS, RPC_NETWORKS } from '../config/rpcEndpoints';

const VIEM_CHAINS = { 1: mainnet, 100: gnosis };

// Messages nodes use for an execution failure that viem's default check
// (which looks for "execution reverted") does not cover.
const CONTRACT_ERROR = /revert|invalid opcode|out of gas|vm execution error|stack (?:underflow|overflow)/i;

/**
 * The error and what it wraps: viem's `cause` chain, then the node's
 * JSON-RPC error and any error object nested in its `data` (some nodes
 * answer a revert as -32603 with {code: 3, message, data} inside `data`).
 */
function* errorChain(error) {
  for (let e = error, depth = 0; e && typeof e === 'object' && depth < 8; depth += 1) {
    yield e;
    e = e.cause ?? (e.data && typeof e.data === 'object' ? e.data : null);
  }
}

/**
 * Whether an error ends the request instead of moving it to the next
 * endpoint: wallet rejections and reverts (viem's own rule), plus any other
 * execution error, which every endpoint would answer the same way.
 */
export function isFinalRpcError(error) {
  if (viemShouldThrow(error)) return true;
  for (const e of errorChain(error)) {
    if (typeof e.code !== 'number') continue;
    // EIP-1474 code 3: execution error, revert data in `data`.
    if (e.code === 3) return true;
    // `details` is the node's own message on viem errors; `message` there
    // also carries the request body.
    if (CONTRACT_ERROR.test(e.details ?? e.message ?? '')) return true;
  }
  return false;
}

/**
 * The node's JSON-RPC error as ethers v5 expects it from a JsonRpcProvider:
 * a plain error with `code`, the node's `message` and `data` as enumerable
 * properties. ethers finds revert data by walking enumerable properties, and
 * viem keeps the RPC error under a non-enumerable `cause` (wrapped again for
 * -32000, -32603 ...). Errors without one (HTTP, timeout) pass through.
 */
function toEthersError(error) {
  const rpc = [...errorChain(error)].find((e) => e instanceof RpcRequestError);
  if (!rpc) return error;
  return Object.assign(new Error(rpc.details), { code: rpc.code, data: rpc.data });
}

/**
 * The transport for a chain. Pass to wagmi's `transports` or to
 * createPublicClient.
 *
 * @param {number} chainId
 */
export function rpcTransport(chainId) {
  const urls = RPC_ENDPOINTS[chainId] || [];
  if (urls.length === 0) throw new Error(`No RPC endpoints configured for chain ${chainId}`);
  return fallback(urls.map((url) => http(url, { batch: true })), {
    rank: false,
    shouldThrow: isFinalRpcError,
    retryCount: 0,
  });
}

const clients = new Map();

/**
 * One viem public client per chain, multicall batching on.
 *
 * @param {number} chainId
 */
export function getRpcClient(chainId) {
  const id = Number(chainId);
  if (!clients.has(id)) {
    clients.set(id, createPublicClient({
      chain: VIEM_CHAINS[id],
      transport: rpcTransport(id),
      batch: { multicall: true },
    }));
  }
  return clients.get(id);
}

/**
 * ethers v5 provider whose JSON-RPC requests go through a viem client.
 * StaticJsonRpcProvider answers detectNetwork() from the stated network;
 * only `send` changes, and its errors are handed over in the shape ethers
 * reads revert data from, so a revert is still CALL_EXCEPTION with `reason`.
 */
class ViemTransportProvider extends ethers.providers.StaticJsonRpcProvider {
  constructor(client, url, network) {
    super(url, network);
    this.viemClient = client;
  }

  async send(method, params) {
    try {
      return await this.viemClient.request({ method, params });
    } catch (error) {
      throw toEthersError(error);
    }
  }
}

const providers = new Map();

/**
 * The shared ethers provider for a chain.
 *
 * @param {number} chainId
 * @returns {ethers.providers.StaticJsonRpcProvider}
 */
export function getRpcProvider(chainId) {
  const id = Number(chainId);
  if (!providers.has(id)) {
    const network = RPC_NETWORKS[id];
    if (!network) throw new Error(`No RPC endpoints configured for chain ${chainId}`);
    const provider = new ViemTransportProvider(getRpcClient(id), RPC_ENDPOINTS[id][0], network);
    // Nothing here subscribes to blocks; keep any incidental polling rare.
    provider.pollingInterval = 60_000;
    providers.set(id, provider);
  }
  return providers.get(id);
}
