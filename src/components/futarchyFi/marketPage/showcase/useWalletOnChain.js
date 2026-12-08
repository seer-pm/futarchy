import { useCallback } from 'react';
import { useAccount, useConfig, useSwitchChain } from 'wagmi';
import { getWalletClient } from 'wagmi/actions';
import { useSafeConnection } from '../../../../hooks/useSafeConnection';

/**
 * Returns a function that brings the connected wallet to `chainId`, asking
 * it to switch when it is on another network, and gives its client there
 * and whether it is a Safe.
 */
export function useWalletOnChain(chainId) {
    const { chainId: walletChainId } = useAccount();
    const wagmiConfig = useConfig();
    const { switchChainAsync } = useSwitchChain();
    const isSafeConnection = useSafeConnection();

    return useCallback(async () => {
        if (walletChainId !== chainId) await switchChainAsync({ chainId });
        const walletClient = await getWalletClient(wagmiConfig, { chainId });
        return { walletClient, isSafe: isSafeConnection(walletClient) };
    }, [walletChainId, chainId, switchChainAsync, wagmiConfig, isSafeConnection]);
}
