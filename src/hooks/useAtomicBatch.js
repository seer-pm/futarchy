import { useAccount, useCapabilities } from 'wagmi';
import { isAtomicBatchCapable } from '../utils/batchCalls';

/**
 * Whether the connected wallet can send several calls as one atomic
 * transaction on its current chain, or on `chainId` when given (a flow that
 * switches the wallet to the market's chain first). EIP-5792 `atomic`
 * capability, through an EIP-7702 smart account or a smart contract wallet.
 * Pass the result as `batch` to the split, merge and trade helpers; see
 * utils/batchCalls.js.
 */
export function useAtomicBatch(chainId) {
  const { address, chainId: walletChainId } = useAccount();
  const { data: capabilities } = useCapabilities({
    account: address,
    // Wallets without EIP-5792 reject wallet_getCapabilities: no batching
    query: { enabled: Boolean(address), retry: false, staleTime: 60_000 },
  });
  const targetChainId = chainId ?? walletChainId;
  return Boolean(targetChainId) && isAtomicBatchCapable(capabilities, targetChainId);
}
