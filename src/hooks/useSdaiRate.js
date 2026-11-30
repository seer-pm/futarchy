// src/hooks/useSdaiRate.js
import { useState, useEffect } from 'react';
import { ethers } from 'ethers';
import { getRpcProvider } from '../utils/rpcClient';
import {
    SDAI_CONTRACT_RATE,
    SDAI_RATE_PROVIDER_ABI,
    BASE_TOKENS_CONFIG as DEFAULT_BASE_TOKENS_CONFIG
} from '../components/futarchyFi/marketPage/constants/contracts';

const REFRESH_INTERVAL = 60000; // Refresh rate every 60 seconds
const TIMEOUT_DURATION = 15000; // 15 second timeout for contract call

// Endpoint fallback happens in the shared transport (utils/rpcClient.js).
async function fetchSdaiRate() {
  const currencyDecimals = DEFAULT_BASE_TOKENS_CONFIG?.currency?.decimals ?? 18;
  const sdaiRateContract = new ethers.Contract(
    SDAI_CONTRACT_RATE,
    SDAI_RATE_PROVIDER_ABI,
    getRpcProvider(100)
  );

  const rateRaw = await Promise.race([
    sdaiRateContract.getRate(),
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`sDAI getRate timeout after ${TIMEOUT_DURATION / 1000} seconds`)), TIMEOUT_DURATION)
    )
  ]);

  return Number(ethers.utils.formatUnits(rateRaw, currencyDecimals));
}

export const useSdaiRate = () => {
    const [rate, setRate] = useState(null);
    const [isLoading, setIsLoading] = useState(false);
    const [error, setError] = useState(null);

    useEffect(() => {
        if (!SDAI_CONTRACT_RATE || !SDAI_RATE_PROVIDER_ABI) {
            console.warn('useSdaiRate: Missing contract config.');
            setError('Missing contract config');
            return;
        }

        const fetchRate = async () => {
            setIsLoading(true);
            setError(null);
            try {
                const formattedRate = await fetchSdaiRate();
                console.log('useSdaiRate: Fetched and formatted rate:', formattedRate);
                setRate(formattedRate);

            } catch (err) {
                console.error("useSdaiRate: Failed to fetch the sDAI rate:", err);
                setError(err.message || 'Failed to fetch sDAI rate');
                setRate(null); // Clear rate on error
            } finally {
                setIsLoading(false);
            }
        };

        fetchRate(); // Initial fetch

        // Set up interval for refreshing
        const intervalId = setInterval(fetchRate, REFRESH_INTERVAL);

        // Cleanup function to clear interval when component unmounts
        return () => clearInterval(intervalId);

    }, []); // No dependencies since we're using static config and RPC rotation

    return { rate, isLoading, error };
}; 