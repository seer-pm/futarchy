import React, { memo, useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { ethers } from 'ethers';
// Replace useMetaMask with wagmi hooks
import { useAccount, useWalletClient, usePublicClient } from 'wagmi';
import { useConnectModal } from '@rainbow-me/rainbowkit';
import { Button, DetailList, Icon, Notice, Sheet, cn } from '@seer-pm/ui-kit';
import TxSteps from './TxSteps';
import {
    PRECISION_CONFIG as DEFAULT_PRECISION_CONFIG,
    DEFAULT_BASE_TOKENS_CONFIG,
    FUTARCHY_ROUTER_ADDRESS as DEFAULT_FUTARCHY_ROUTER_ADDRESS,
} from './constants/contracts';
import { useContractConfig } from '../../../hooks/useContractConfig';
import { useRequiredChain } from '../../../hooks/useChainValidation';
import DebugToast from './DebugToast';
import { formatBalance } from '../../../utils/formatters';
import { Decimal } from 'decimal.js';
import { formatTokenAmount } from '../../../utils/precisionFormatter';
import { getEthersSigner, getEthersProvider } from '../../../utils/ethersAdapters';
import { useSafeConnection } from '../../../hooks/useSafeConnection';
import { waitForSafeTxReceipt } from '../../../utils/waitForSafeTxReceipt';
import { isSafeTransactionSent, isUserRejection, describeTxError, TX_CANCELLED_MESSAGE, SWAP_REVERT_HINT, PRICE_MOVED_WHILE_SIGNING, describeQuoteError } from '../../../utils/txErrors';
import { minReceiveFromQuote, compareQuotes, slippagePctToBps, slippageBpsForMinimum, executionPriceFor } from '../../../utils/swapQuoteMath';
import { quoteSeerSwap, executeSeerSwap, getSeerPublicClient, seerSwapCalls, SEER_ROUTE_NAMES, SEER_DEFAULT_SWAP_ROUTER } from '../../../utils/seerSwap';
import { useSubgraphRefresh } from '../../../contexts/SubgraphRefreshContext';
import { splitCalls, splitCollateral } from '../../../utils/collateralActions';
import { sendBatch, shouldBatch } from '../../../utils/batchCalls';
import { useAtomicBatch } from '../../../hooks/useAtomicBatch';


// The one step of a trade sent as an atomic batch (utils/batchCalls.js)
const getBatchStepsData = (summary) => ({
    1: {
        title: 'Sending in one transaction',
        substeps: [{ id: 1, text: summary, completed: false }]
    }
});

// Updated function to get steps data based on transaction type AND method
const getStepsData = () => ({
    1: {
        title: 'Adding Collateral',
        substeps: [
            { id: 1, text: 'Approving base token for Futarchy Router', completed: false },
            { id: 2, text: 'Split wrapping position', completed: false }
        ]
    },
    2: {
        title: 'Processing Swap',
        substeps: [
            { id: 1, text: 'Approving token for the swap router', completed: false },
            { id: 2, text: 'Executing swap', completed: false }
        ]
    }
});

// ---> Define Default Explorer Config (used for initial state) <----
const DEFAULT_EXPLORER_CONFIG = {
    url: 'https://gnosisscan.io/tx/', // Default to GnosisScan
    name: 'GnosisScan'
};
// Ethereum-market transactions (Uniswap SDK) link here instead
const MAINNET_EXPLORER_CONFIG = {
    url: 'https://etherscan.io/tx/',
    name: 'Etherscan'
};

const ConfirmSwapModal = memo(({
    onClose,
    transactionData,
    existingBalance = '0',
    additionalCollateralNeeded = '0',
    onTransactionComplete,
    proposalId: proposalIdFromProps, // <-- Add new prop
    onSafeTransaction, // Add prop
    debugMode = false,
    checkSellCollateral = false,
    useSushiV3 = true,  // Default to using SushiSwap V3
    hideToggleSushiSwap = true, // New flag to hide SushiSwap toggle
    useBlockExplorer = false // Flag to force waiting for transaction confirmation
}) => {

    // Get subgraph refresh triggers for post-swap updates
    const { refreshAll } = useSubgraphRefresh();

    // Detailed prop logging at component mount
    console.log('=== ConfirmSwapModal Raw Props ===', {
        fullTransactionData: transactionData,
        rawAmount: transactionData?.amount,
        amountParts: transactionData?.amount?.split(' '),
        rawAmountValue: transactionData?.amount?.split(' ')[0],
        token: transactionData?.amount?.split(' ')[1],
        stringLength: transactionData?.amount?.split(' ')[0]?.length,
        action: transactionData?.action,
        outcome: transactionData?.outcome
    });

    // Log any potential type coercion or formatting
    useEffect(() => {
        if (transactionData?.amount) {
            const rawAmount = transactionData.amount.split(' ')[0];
            console.log('=== Amount Processing Debug ===', {
                originalAmount: transactionData.amount,
                rawAmount,
                numberValue: Number(rawAmount),
                parseFloatValue: parseFloat(rawAmount),
                toStringResult: rawAmount.toString(),
                toFixedResult: parseFloat(rawAmount).toFixed(18)
            });
        }
    }, [transactionData]);

    console.log('=== ConfirmSwapModal Props Debug ===', {
        transactionData,
        existingBalance,
        additionalCollateralNeeded,
        checkSellCollateral,
        useSushiV3
    });


    const [isProcessing, setIsProcessing] = useState(false);
    const [error, setError] = useState(null);
    const [processingStep, setProcessingStep] = useState(null);
    const [currentSubstep, setCurrentSubstep] = useState({ step: 1, substep: 1 });
    const [swapRouteData, setSwapRouteData] = useState({ isLoading: true, error: null, data: null });
    const [completedSubsteps, setCompletedSubsteps] = useState({
        1: { completed: false, substeps: {} },
        2: { completed: false, substeps: {} }
    });
    const [debugData, setDebugData] = useState(null);
    const [transactionResultHash, setTransactionResultHash] = useState(null);
    const [orderStatus, setOrderStatus] = useState(null);
    // What the batched transaction does, while one is being sent
    const [batchSummary, setBatchSummary] = useState(null);


    // ---> ADD State for final executed amount <---
    const [finalExecutedAmount, setFinalExecutedAmount] = useState(null);

    // Slippage configuration state
    const [slippageTolerance, setSlippageTolerance] = useState(3.0); // Default 3% (better for low liquidity pools)
    const [showSlippageSettings, setShowSlippageSettings] = useState(false);
    const [customSlippage, setCustomSlippage] = useState('');
    const [slippageWarning, setSlippageWarning] = useState('');

    // Approval preference state (for Uniswap SDK on mainnet)
    const [useUnlimitedApproval, setUseUnlimitedApproval] = useState(false);
    const [tradeAnywayAcknowledged, setTradeAnywayAcknowledged] = useState(Boolean(transactionData?.tradeAnywayAcknowledged));
    // Set when the pre-send re-quote differs from the quote on screen
    const [priceMoveNotice, setPriceMoveNotice] = useState(null);
    // Output of the latest re-quote; overrides the trade panel's quote when
    // the quote effect rebuilds the display data
    const refreshedQuoteRef = useRef(null);

    // A high-impact acknowledgment is only valid for the quote it was given on.
    // Re-quotes (slippage change, refresh) can change impact materially — require
    // a fresh acknowledgment whenever the live quote data changes.
    useEffect(() => {
        if (swapRouteData?.data) {
            setTradeAnywayAcknowledged(false);
        }
    }, [swapRouteData?.data]);
    // True when input-token allowances for the spenders this swap will hit
    // are already effectively unlimited, so the approval section is moot.
    const [hideApprovalSection, setHideApprovalSection] = useState(false);

    // ---> Add State for UI-controlled explorer config <---
    const [uiExplorerUrl, setUiExplorerUrl] = useState(DEFAULT_EXPLORER_CONFIG.url);
    const [uiExplorerName, setUiExplorerName] = useState(DEFAULT_EXPLORER_CONFIG.name);

    // Handle slippage changes with validation
    const handleSlippageChange = useCallback((value) => {
        try {
            console.log('handleSlippageChange called with:', value);

            // Always update the custom slippage input value for display
            setCustomSlippage(value);

            const numValue = parseFloat(value);
            console.log('Parsed numValue:', numValue);

            // Handle empty input or invalid values
            if (value === '' || isNaN(numValue)) {
                if (value === '') {
                    setSlippageWarning('');
                    console.log('Empty input, keeping current slippageTolerance');
                    // Don't update slippageTolerance on empty input, keep current value
                    return;
                } else {
                    setSlippageWarning('Enter a valid number');
                    console.log('Invalid slippage value (not a number):', value);
                    return;
                }
            }

            // Handle negative values - clamp to 0 instead of rejecting
            if (numValue < 0) {
                console.log('Negative slippage value, clamping to 0:', numValue);
                setSlippageTolerance(0);
                setSlippageWarning('Slippage set to 0% - transactions may fail due to price movement');
                return;
            }

            // Handle extremely high values - clamp to maximum reasonable value
            if (numValue > 50) {
                console.log('Very high slippage value, clamping to 50%:', numValue);
                setSlippageTolerance(50);
                setSlippageWarning('Slippage clamped to 50% maximum');
                return;
            }

            // Update the actual slippage tolerance
            setSlippageTolerance(numValue);
            console.log('Updated slippageTolerance to:', numValue);

            // Set warnings based on the value
            if (numValue < 0.1) {
                setSlippageWarning('Very low slippage may cause transaction to fail');
            } else if (numValue > 5) {
                setSlippageWarning('High slippage - Risk of MEV/front-running attacks');
            } else if (numValue > 1) {
                setSlippageWarning('Moderate slippage - potential for MEV');
            } else {
                setSlippageWarning('');
            }
        } catch (error) {
            console.error('Error in handleSlippageChange:', error);
            setSlippageWarning('Error updating slippage');
        }
    }, []);

    // Helper function to get safe slippage value for calculations
    const getSafeSlippageTolerance = useCallback(() => {
        // Ensure slippageTolerance is always a valid number between 0-50
        if (typeof slippageTolerance !== 'number' || isNaN(slippageTolerance) || slippageTolerance < 0) {
            console.warn('Invalid slippageTolerance detected, using default 0.5%:', slippageTolerance);
            return 0.5; // Default to 0.5% if invalid
        }
        if (slippageTolerance > 50) {
            console.warn('Very high slippageTolerance detected, clamping to 50%:', slippageTolerance);
            return 50; // Cap at 50%
        }
        return slippageTolerance;
    }, [slippageTolerance]);

    // The transaction's amountOutMinimum. The dialog's "Min. Receive" is
    // computed by the same function, from the same quote and tolerance.
    const minimumFromQuote = useCallback((quotedAmountOutRaw) => {
        const quotedAmountOut = ethers.BigNumber.from(quotedAmountOutRaw || 0);
        if (quotedAmountOut.isZero()) throw new Error('A non-zero on-chain quote is required for minOut');
        return ethers.BigNumber.from(minReceiveFromQuote(quotedAmountOut.toString(), getSafeSlippageTolerance()).toString());
    }, [getSafeSlippageTolerance]);

    // Replace useMetaMask with wagmi hooks
    const { address: account, isConnected, chain, connector } = useAccount();
    const { openConnectModal } = useConnectModal();
    const { data: walletClient } = useWalletClient();
    const publicClient = usePublicClient();
    const isSafeConnection = useSafeConnection();
    const batch = useAtomicBatch();

    // Add debugging for connection state
    useEffect(() => {
        console.log('Wallet connection state:', {
            account,
            isConnected,
            hasWalletClient: !!walletClient,
            hasPublicClient: !!publicClient,
            walletClientChain: walletClient?.chain?.id,
            publicClientChain: publicClient?.chain?.id
        });
    }, [account, isConnected, walletClient, publicClient]);

    const provider = useMemo(() => {
        const ethersProvider = getEthersProvider(publicClient);
        console.log('Provider created:', {
            hasProvider: !!ethersProvider,
            providerType: ethersProvider?._isProvider ? 'custom' : 'web3provider'
        });
        return ethersProvider;
    }, [publicClient]);

    // Helper function to parse revert reason from transaction receipt
    const parseRevertReason = (receipt, error) => {
        try {
            // Check if the error message contains a revert reason
            if (error && error.message) {
                // Look for common revert reason patterns
                const revertPatterns = [
                    /execution reverted: (.*)/,
                    /reverted with reason string '(.*)'/,
                    /revert (.+)/i,
                    /transaction reverted: (.*)/i
                ];

                for (const pattern of revertPatterns) {
                    const match = error.message.match(pattern);
                    if (match && match[1]) {
                        return match[1].trim();
                    }
                }
            }

            // Try to parse from receipt logs if available
            if (receipt && receipt.logs) {
                // Look for Error(string) events in logs
                for (const log of receipt.logs) {
                    try {
                        // Try to decode common error signatures
                        if (log.topics && log.topics[0] === '0x08c379a0') { // Error(string) signature
                            // Decode the error message (simplified approach)
                            const data = log.data;
                            if (data && data.length > 2) {
                                // This is a simplified decoder - in production you'd use ethers.js ABI decoding
                                console.log('Found error log data:', data);
                            }
                        }
                    } catch (parseError) {
                        console.log('Could not parse log:', parseError);
                    }
                }
            }

            // Check for specific error types in the error object
            if (error && error.code) {
                switch (error.code) {
                    case 'UNPREDICTABLE_GAS_LIMIT':
                        return 'Transaction would fail - likely due to slippage or insufficient liquidity';
                    case 'INSUFFICIENT_FUNDS':
                        return 'Insufficient funds for transaction';
                    case 'NONCE_EXPIRED':
                        return 'Transaction nonce expired - please try again';
                    default:
                        break;
                }
            }

            return null; // No specific reason found
        } catch (parseError) {
            console.error('Error parsing revert reason:', parseError);
            return null;
        }
    };

    // Helper function to format transaction-related errors
    const formatTransactionError = (rawError, txId) => {
        // A declined signature is not a failure worth explaining
        if (isUserRejection(rawError)) {
            return TX_CANCELLED_MESSAGE;
        }

        if (txId) {
            return `Transaction Failed. ID: ${txId}. Please check details and try again.`;
        }

        // viem's shortMessage / the first line only: the full message carries
        // request arguments and calldata that would flood the modal
        const message = describeTxError(rawError, '');

        // Check for slippage-related errors first
        const slippageKeywords = [
            "too little received", "insufficient output amount", "slippage",
            "amountOutMinimum", "price impact", "output amount"
        ];
        const fullMessage = `${message} ${rawError?.message || ''}`.toLowerCase();
        const isSlippageError = slippageKeywords.some(keyword =>
            fullMessage.includes(keyword.toLowerCase())
        );

        if (isSlippageError) {
            return `Transaction failed due to slippage. The price moved unfavorably during execution. Try increasing slippage tolerance or try again with a smaller amount.`;
        }

        // Keywords for common wallet/RPC errors that are often verbose
        const genericErrorKeywords = ["MetaMask", "RPC", "User denied", "rejected", "nonce", "gas", "ledger", "trezor"];
        const isKnownGenericError = genericErrorKeywords.some(keyword => message.toLowerCase().includes(keyword.toLowerCase()));

        if (isKnownGenericError || message.length > 150) {
            return "Transaction failed. Please check your wallet for details and try again.";
        }

        if (message) {
            return `Transaction Error: ${message.substring(0, 100)}${message.length > 100 ? '...' : ''}. Please try again.`;
        }

        return "An unexpected transaction error occurred. Please try again.";
    };

    // Effect to auto-clear error messages after a delay. The reason for a
    // failed trade stays: clearing it left the dialog on a bare "Trade Failed".
    useEffect(() => {
        let timer;
        if (error && orderStatus !== 'failed') {
            timer = setTimeout(() => {
                setError(null);
            }, 7000); // Clear error after 7 seconds
        }
        return () => clearTimeout(timer); // Cleanup timer if component unmounts or error changes
    }, [error, orderStatus]);

    // Add fallback precision values
    const DEFAULT_PRECISION = {
        display: {
            price: 4,
            amount: 6,
            balance: 8,
            percentage: 2
        }
    };

    // Use the contract config hook - get proposal ID from props or URL
    const { config, loading: configLoading, error: configError } = useContractConfig(proposalIdFromProps);

    // One route per chain, both executed through @seer-pm/sdk (see utils/seerSwap):
    // Uniswap on Ethereum, Swapr (Algebra) on Gnosis. The value selects the
    // dialog's per-chain summary rows.
    const swapChainId = config?.chainId ?? chain?.id;
    const selectedSwapMethod = swapChainId === 1 ? 'uniswapSdk' : 'algebra';
    const stepsData = useMemo(() => (batchSummary ? getBatchStepsData(batchSummary) : getStepsData()), [batchSummary]);
    // The swap route, quotes and token addresses all come from this market's chain
    const requiredChain = useRequiredChain(config?.chainId);

    // Get currency symbol from config (no hardcoded chain-based logic)
    const currencySymbol = config?.BASE_TOKENS_CONFIG?.currency?.symbol || 'sDAI';

    // Destructure config values with fallbacks only for missing configs
    const {
        FUTARCHY_ROUTER_ADDRESS = DEFAULT_FUTARCHY_ROUTER_ADDRESS,
        MARKET_ADDRESS, // This should come from the extracted proposal ID
        BASE_TOKENS_CONFIG = DEFAULT_BASE_TOKENS_CONFIG,
        MERGE_CONFIG, // This should come from config
        PRECISION_CONFIG = DEFAULT_PRECISION_CONFIG,
        POOL_CONFIG_YES, // This should come from config
        POOL_CONFIG_NO, // This should come from config
        // ---> Destructure network config with default <---
        network: networkConfig = {}
    } = config || {};

    // Hide the "Max Approval" section when input-token allowances for the
    // spenders this swap will touch are already effectively unlimited.
    // (Must come after `config` and `FUTARCHY_ROUTER_ADDRESS` are in scope —
    // referencing them in the deps array before initialization causes a TDZ
    // error that crashes the entire page during render.)
    useEffect(() => {
        if (!publicClient || !account || !transactionData?.action) return;
        const baseTokenConfig = config?.BASE_TOKENS_CONFIG || BASE_TOKENS_CONFIG || DEFAULT_BASE_TOKENS_CONFIG;
        const mergeConfig = config?.MERGE_CONFIG || MERGE_CONFIG;
        const futarchyRouter = config?.FUTARCHY_ROUTER_ADDRESS || FUTARCHY_ROUTER_ADDRESS;
        if (!baseTokenConfig?.currency?.address || !mergeConfig?.currencyPositions || !futarchyRouter) return;

        const isYes = transactionData.outcome === 'Event Will Occur';
        const condCurrency = isYes
            ? mergeConfig.currencyPositions?.yes?.wrap?.wrappedCollateralTokenAddress
            : mergeConfig.currencyPositions?.no?.wrap?.wrappedCollateralTokenAddress;
        const condCompany = isYes
            ? mergeConfig.companyPositions?.yes?.wrap?.wrappedCollateralTokenAddress
            : mergeConfig.companyPositions?.no?.wrap?.wrappedCollateralTokenAddress;

        // The router the quoted trade approves (from the panel's quote), else the chain's default
        const swapRouter = transactionData?.swapSpender || SEER_DEFAULT_SWAP_ROUTER[swapChainId];

        // Pairs the swap path will need allowance for, by action.
        // Buy:  base currency → futarchyRouter (split), conditional currency → swap router.
        // Sell: conditional company → swap router, conditional currency → futarchyRouter (merge).
        let pairs = [];
        if (transactionData.action === 'Buy') {
            pairs = [
                { token: baseTokenConfig.currency.address, spender: futarchyRouter },
                { token: condCurrency, spender: swapRouter },
            ];
        } else if (transactionData.action === 'Sell') {
            pairs = [
                { token: condCompany, spender: swapRouter },
                { token: condCurrency, spender: futarchyRouter },
            ];
        } else {
            setHideApprovalSection(false);
            return;
        }
        pairs = pairs.filter(p => p.token && p.spender);
        if (pairs.length === 0) {
            setHideApprovalSection(false);
            return;
        }

        let cancelled = false;
        const ALLOWANCE_ABI = [{
            name: 'allowance', type: 'function', stateMutability: 'view',
            inputs: [{ name: '', type: 'address' }, { name: '', type: 'address' }],
            outputs: [{ type: 'uint256' }],
        }];
        const EFFECTIVELY_UNLIMITED = ethers.BigNumber.from(2).pow(255);

        (async () => {
            try {
                const allowances = await Promise.all(pairs.map(p =>
                    publicClient.readContract({
                        address: p.token,
                        abi: ALLOWANCE_ABI,
                        functionName: 'allowance',
                        args: [account, p.spender],
                    }).catch(() => 0n)
                ));
                const allMax = allowances.every(a => ethers.BigNumber.from(a.toString()).gte(EFFECTIVELY_UNLIMITED));
                if (!cancelled) setHideApprovalSection(allMax);
            } catch {
                if (!cancelled) setHideApprovalSection(false);
            }
        })();
        return () => { cancelled = true; };
    }, [publicClient, account, transactionData?.action, transactionData?.outcome, transactionData?.swapSpender, swapChainId, config, FUTARCHY_ROUTER_ADDRESS]);

    // Create a console log for debugging
    console.log('🔄 ConfirmSwapModal config status:', {
        loading: configLoading,
        error: configError ? configError.message : null,
        configLoaded: !!config,
        futarchyRouter: FUTARCHY_ROUTER_ADDRESS,
        marketAddress: MARKET_ADDRESS
    });

    // Use constants or fallback to defaults
    const precisionConfig = PRECISION_CONFIG || DEFAULT_PRECISION_CONFIG;

    // Add this helper function after the DEFAULT_PRECISION definition
    const isAlmostEqual = (a, b, type = 'balance') => {
        const tolerance = precisionConfig?.rounding?.tolerance?.[type] || 1e-15;
        return Math.abs(a - b) < tolerance;
    };

    // Helper function to safely format numbers with fallback precision
    const formatWithPrecision = (value, type) => {
        if (!value) return '0';

        // For very small numbers, use higher precision
        const num = parseFloat(value);
        if (num > 0 && num < 0.0001) {
            return num.toFixed(precisionConfig?.display?.smallNumbers || 20).replace(/\.?0+$/, '');
        }

        const defaultDisplay = {
            default: 2,
            price: 4,
            amount: 6,
            balance: 8,
            percentage: 2
        };

        const precision = precisionConfig?.display?.[type] || defaultDisplay[type] || defaultDisplay.default;
        return Number(value).toFixed(precision);
    };

    // Add this helper function after the DEFAULT_PRECISION definition
    const safeParseToWei = (value) => {
        console.log('=== safeParseToWei Input ===', {
            value,
            type: typeof value
        });

        if (!value || isNaN(value)) {
            console.log('Invalid input value:', value);
            return ethers.BigNumber.from(0);
        }

        try {
            // Use Decimal.js for precise conversion
            const decimalValue = new Decimal(value);
            console.log('Decimal value:', decimalValue.toString());

            const weiValue = decimalValue.times(new Decimal(10).pow(18));
            console.log('Wei value:', weiValue.toString());

            // Convert to string and remove any decimal part (shouldn't have any, but just in case)
            const weiString = weiValue.toFixed(0);
            console.log('Wei string:', weiString);

            // Convert to BigNumber for compatibility with ethers
            const bigNumber = ethers.BigNumber.from(weiString);
            console.log('Final BigNumber:', bigNumber.toString());

            return bigNumber;
        } catch (error) {
            console.error('=== DEBUG: safeParseToWei Error ===', {
                originalValue: value,
                error: error.message,
            });
            throw new Error(`Invalid amount format: ${value}`);
        }
    };

    // Add this helper function for precise balance comparison
    const comparePreciseBalances = (balance, required) => {
        // Convert to BigNumber for precise comparison
        const balanceBN = ethers.utils.parseUnits(balance.toString(), 18);
        const requiredBN = ethers.utils.parseUnits(required.toString(), 18);

        console.log('Precise balance comparison:', {
            balanceWei: balanceBN.toString(),
            requiredWei: requiredBN.toString(),
            difference: balanceBN.sub(requiredBN).toString()
        });

        // If difference is less than 1000 wei (extremely small in ETH terms)
        const difference = balanceBN.sub(requiredBN).abs();
        const negligibleDifference = ethers.utils.parseUnits('0.000000001', 18); // 1 gwei

        return {
            hasEnough: balanceBN.gte(requiredBN) || difference.lte(negligibleDifference),
            difference: ethers.utils.formatUnits(difference, 18)
        };
    };

    const markSubstepCompleted = (step, substepId) => {
        setCompletedSubsteps(prev => {
            // Make sure the step and substeps objects exist
            const ensuredPrev = {
                ...prev,
                [step]: prev[step] || { completed: false, substeps: {} }
            };

            // Now we can safely update
            const newState = {
                ...ensuredPrev,
                [step]: {
                    ...ensuredPrev[step],
                    substeps: {
                        ...ensuredPrev[step].substeps,
                        [substepId]: true
                    }
                }
            };
            return newState;
        });
    };

    // Router, proposal, token and raw amount of the collateral split a trade needs
    const collateralSplit = (tokenType, amount) => {
        const baseToken = tokenType === 'currency'
            ? (BASE_TOKENS_CONFIG || DEFAULT_BASE_TOKENS_CONFIG).currency
            : (BASE_TOKENS_CONFIG || DEFAULT_BASE_TOKENS_CONFIG).company;
        // Decimal first: a very small number may arrive in exponent form
        const amountInWei = ethers.utils.parseUnits(
            amount.toString().includes('e') ? new Decimal(amount).toString() : amount.toString(),
            baseToken.decimals
        );
        return {
            router: FUTARCHY_ROUTER_ADDRESS,
            proposal: transactionData?.marketAddress || MARKET_ADDRESS,
            collateralToken: baseToken.address,
            amount: amountInWei.toString(),
            symbol: baseToken.symbol,
        };
    };

    // Splits the missing collateral into YES/NO tokens before the swap
    // (step 1 of the dialog). The transactions are in utils/collateralActions.
    const handleCollateralAction = async (tokenType, amount) => {
        try {
            setIsProcessing(true);
            setCurrentSubstep({ step: 1, substep: 1 });
            setProcessingStep(1);

            if (!walletClient || !publicClient || !account) {
                console.error('No wallet client or account available');
                setError('Wallet connection error');
                return false;
            }

            await splitCollateral({
                publicClient,
                walletClient,
                account,
                ...collateralSplit(tokenType, amount),
                useUnlimitedApproval,
                isSafe: isSafeConnection(walletClient),
                waitForSafeExecution: useBlockExplorer,
                onStep: (step) => {
                    if (step === 'approved') {
                        // Also when the allowance was already enough
                        markSubstepCompleted(1, 1);
                        setCurrentSubstep({ step: 1, substep: 2 });
                    }
                },
            });

            // Mark second substep completed
            markSubstepCompleted(1, 2);

            // Set completed
            setCompletedSubsteps(prev => ({
                ...prev,
                1: { ...prev[1], completed: true }
            }));

            // Advance to next step
            setCurrentSubstep({ step: 2, substep: 1 });
            setProcessingStep(2); // Move processing to step 2
            return true;
        } catch (error) {
            // Handle Safe transaction signal
            if (isSafeTransactionSent(error)) {
                console.log('[ConfirmSwapModal] Safe transaction sent in collateral action - closing modal');
                onSafeTransaction?.();
                onClose();
                return false; // Stop execution
            }

            console.error('Error in handleCollateralAction:', error);
            setError(formatTransactionError(error)); // Use new error formatter
            return false;
        }
        // isProcessing stays set: handleConfirmSwap manages the overall state
    };

    // Add debug logging function
    const logDebug = (data) => {
        if (debugMode) {
            setDebugData(data);
            console.log('Debug Data:', data);
        }
    };

    // Tokens this Buy/Sell swaps, on the chosen outcome's side:
    // currency → company to buy, company → currency to sell.
    const swapTokens = () => {
        const mergeConfig = config?.MERGE_CONFIG || MERGE_CONFIG;
        const isYes = transactionData.outcome === 'Event Will Occur';
        const currency = (isYes ? mergeConfig.currencyPositions.yes : mergeConfig.currencyPositions.no).wrap.wrappedCollateralTokenAddress;
        const company = (isYes ? mergeConfig.companyPositions.yes : mergeConfig.companyPositions.no).wrap.wrappedCollateralTokenAddress;
        return transactionData.action === 'Buy'
            ? { tokenIn: currency, tokenOut: company }
            : { tokenIn: company, tokenOut: currency };
    };

    // A fresh quote for the confirmed amount from Seer's Lens quoter. It is
    // the trade that gets sent: its calldata carries the minimum output.
    const fetchFreshQuote = async (amountInWei, slippageBps) => {
        if (transactionData.action !== 'Buy' && transactionData.action !== 'Sell') return null;
        const { tokenIn, tokenOut } = swapTokens();
        return quoteSeerSwap({
            chainId: swapChainId,
            account,
            tokenIn,
            tokenOut,
            amountInRaw: amountInWei.toString(),
            slippageBps
        });
    };

    // Shows a re-quoted output in place of the one on screen.
    const applyRefreshedQuote = (amountOutRaw) => {
        // The execution price follows from the new output. The pool price
        // before and after, and the impact, came with the earlier quote and no
        // longer describe this one, so those rows are cleared, not left stale.
        const executionPrice = executionPriceFor({
            amountIn: transactionData.amount.split(' ')[0],
            amountOut: ethers.utils.formatUnits(amountOutRaw.toString(), outputDecimals),
            isBuy: transactionData.action === 'Buy'
        });
        refreshedQuoteRef.current = {
            buyAmount: amountOutRaw.toString(),
            executionPrice,
            swapPrice: executionPrice === null ? null : String(executionPrice),
            displayPrice: executionPrice === null ? null : String(executionPrice),
            currentPrice: null,
            poolPriceAfter: null,
            priceImpact: null
        };
        setSwapRouteData((prev) => (prev?.data
            ? { ...prev, data: { ...prev.data, ...refreshedQuoteRef.current } }
            : prev));
    };

    // Re-quotes right before sending and returns the trade to send, or null
    // to stop. The transaction's minimum output is never below the Min.
    // Receive the user confirmed: if the fresh quote's minimum at the user's
    // tolerance is lower, it is re-quoted with just enough slippage to keep
    // that minimum. If the fresh quote itself is below it, the swap would
    // revert, so the dialog shows the new quote and stops.
    const requoteBeforeSend = async (amountInWei) => {
        const confirmedAmountOutRaw = swapRouteData.data?.buyAmount;
        if (!confirmedAmountOutRaw) {
            setError('A current on-chain pool quote is required before this swap can be submitted.');
            return null;
        }
        const tolerance = getSafeSlippageTolerance();
        const toleranceBps = slippagePctToBps(tolerance);
        const confirmedMin = BigInt(minimumFromQuote(confirmedAmountOutRaw).toString());

        const quote = async (bps) => {
            try {
                return await fetchFreshQuote(amountInWei, bps);
            } catch (quoteError) {
                setError(describeQuoteError(quoteError).message);
                return null;
            }
        };

        const fresh = await quote(toleranceBps);
        if (!fresh) return null;

        const { movedPct, exceedsTolerance } = compareQuotes({
            confirmedAmountOutRaw,
            freshAmountOutRaw: fresh.amountOut.toString(),
            slippagePct: tolerance
        });

        if (exceedsTolerance) {
            applyRefreshedQuote(fresh.amountOut);
            setPriceMoveNotice(`The price moved ${movedPct.toFixed(2)}% since the quote, beyond your ${tolerance}% slippage tolerance. The quote has been updated: review Min. Receive and confirm again.`);
            return null;
        }
        if (Math.abs(movedPct) >= 0.01) {
            setPriceMoveNotice(`The quote changed by ${movedPct > 0 ? '-' : '+'}${Math.abs(movedPct).toFixed(2)}% since it was shown, within your ${tolerance}% tolerance. Min. Receive is unchanged.`);
        }
        if (fresh.minimumAmountOut() >= confirmedMin) return fresh;

        const tightened = await quote(slippageBpsForMinimum(fresh.amountOut, confirmedMin, toleranceBps));
        if (!tightened) return null;
        if (tightened.minimumAmountOut() < confirmedMin) {
            applyRefreshedQuote(tightened.amountOut);
            setPriceMoveNotice(`The price moved again while re-quoting. The quote has been updated: review Min. Receive and confirm again.`);
            return null;
        }
        return tightened;
    };

    // Refactor handleConfirmSwap
    const handleConfirmSwap = async () => {
        // --- Basic Setup and Validation ---
        if (isProcessing) return;
        if (quoteUnavailableForExecution) {
            setError('A current on-chain pool quote is required before this swap can be submitted.');
            return;
        }
        if (priceImpactTooHigh && !tradeAnywayAcknowledged) {
            setError('Price impact too high — pool depth insufficient for this size');
            return;
        }
        if (!isConnected || !account || !walletClient) {
            alert('Please connect your wallet first!');
            return;
        }
        if (requiredChain.isChainUnknown) {
            setError('Market details are still loading. Try again in a moment.');
            return;
        }
        if (requiredChain.isWrongChain) {
            setError(`This market is on ${requiredChain.requiredChainName}. Switch your wallet to it to continue.`);
            return;
        }

        console.log('[DEBUG] handleConfirmSwap started with:', {
            selectedSwapMethod,
            isConnected,
            account,
            walletClient: !!walletClient,
            publicClient: !!publicClient,
            transactionType: transactionData.action,
            eventHappens: transactionData.outcome === 'Event Will Occur'
        });

        setError(null);
        setPriceMoveNotice(null);
        setIsProcessing(true);
        setOrderStatus('submitted');
        setTransactionResultHash(null);
        setBatchSummary(null);
        setProcessingStep('processing');
        setCurrentSubstep({ step: 1, substep: 1 });
        setCompletedSubsteps({
            1: { completed: false, substeps: {} },
            2: { completed: false, substeps: {} }
        });

        try {
            // Create signer
            console.log('[DEBUG] Creating signer...');
            const signer = getEthersSigner(walletClient, publicClient);
            if (!signer) {
                throw new Error('Failed to create signer');
            }
            console.log('[DEBUG] Signer created successfully:', {
                signerType: signer._isSigner ? 'custom' : 'Web3Provider',
                hasProvider: !!signer.provider
            });

            // Test signer address retrieval
            try {
                const signerAddress = await signer.getAddress();
                console.log('[DEBUG] Signer address test successful:', signerAddress);
            } catch (addressError) {
                console.error('[DEBUG] Signer address test failed:', addressError);
                throw new Error(`Signer address retrieval failed: ${addressError.message}`);
            }

            // Parse transaction data
            const amount = transactionData.amount.split(' ')[0];
            // Prefer raw wei value if available to avoid precision loss from re-parsing formatted amounts
            // This fixes the 2-wei precision issue that causes STF errors when swapping max balance
            const amountInWei = transactionData.amountInRaw
                ? ethers.BigNumber.from(transactionData.amountInRaw)
                : safeParseToWei(amount);
            if (amountInWei.isZero()) throw new Error("Invalid amount");

            console.log('[DEBUG] Amount precision:', {
                hasRawWei: !!transactionData.amountInRaw,
                rawWei: transactionData.amountInRaw,
                parsedWei: safeParseToWei(amount).toString(),
                usedWei: amountInWei.toString(),
                difference: transactionData.amountInRaw ?
                    ethers.BigNumber.from(transactionData.amountInRaw).sub(safeParseToWei(amount)).toString() : '0'
            });

            console.log('[DEBUG] Transaction data parsed:', {
                amount,
                amountInWei: amountInWei.toString(),
                action: transactionData.action,
                outcome: transactionData.outcome
            });

            // Re-quote before any transaction (including the collateral split)
            const quotedTrade = await requoteBeforeSend(amountInWei);
            if (!quotedTrade) {
                setIsProcessing(false);
                setOrderStatus(null);
                setProcessingStep(null);
                return;
            }
            const quotedAt = Date.now();
            const confirmedMinimum = quotedTrade.minimumAmountOut();

            // The swap is sent after the collateral split and the approval have
            // been signed and mined, which can outlast the quote's five-minute
            // deadline. This rebuilds it just before sending, never for less
            // than the minimum confirmed above.
            const requoteForSend = async () => {
                const toleranceBps = slippagePctToBps(getSafeSlippageTolerance());
                let fresh = await fetchFreshQuote(amountInWei, toleranceBps);
                if (fresh.minimumAmountOut() < confirmedMinimum) {
                    const tighterBps = slippageBpsForMinimum(fresh.amountOut, confirmedMinimum, toleranceBps);
                    fresh = tighterBps === null ? null : await fetchFreshQuote(amountInWei, tighterBps);
                }
                if (!fresh || fresh.minimumAmountOut() < confirmedMinimum) {
                    throw new Error(PRICE_MOVED_WHILE_SIGNING);
                }
                return fresh;
            };

            // --- Step 1: Collateral (Remains the same, unrelated to swap method) ---
            const needsCollateral = transactionData.action === 'Buy' ||
                (checkSellCollateral && transactionData.action === 'Sell') ?
                parseFloat(additionalCollateralNeeded) > 0 : false;
            const collateralType = transactionData.action === 'Buy' ? 'currency' : 'company';

            // A wallet with atomic batches signs the split, the approvals and
            // the swap once. If it declines the batch, nothing was sent and the
            // steps below run one transaction at a time.
            if (shouldBatch({ batch, isSafe: isSafeConnection(walletClient), account, walletClient })) {
                const calls = [
                    ...(needsCollateral ? await splitCalls({
                        publicClient, account, ...collateralSplit(collateralType, additionalCollateralNeeded), useUnlimitedApproval,
                    }) : []),
                    ...await seerSwapCalls({ trade: quotedTrade, account, useUnlimitedApproval, requote: requoteForSend, quotedAt }),
                ];
                setBatchSummary(`${needsCollateral ? 'Split collateral and swap' : 'Swap'} (${calls.length} calls), confirmed once`);
                setProcessingStep(1);
                setCurrentSubstep({ step: 1, substep: 1 });
                const receipt = await sendBatch({ walletClient, account, calls });
                if (receipt) {
                    setTransactionResultHash(receipt.transactionHash);
                    setOrderStatus('fulfilled');
                    setProcessingStep('completed');
                    setIsProcessing(false);
                    onTransactionComplete?.(); // Refresh balances; the modal stays open
                    return;
                }
                setBatchSummary(null);
                setCurrentSubstep({ step: 1, substep: 1 });
            }

            if (needsCollateral) {
                console.log('[ConfirmSwapCow Debug - Toggle] Handling Collateral Step');
                const collateralSuccess = await handleCollateralAction(collateralType, additionalCollateralNeeded);
                if (!collateralSuccess) {
                    // Error handled within handleCollateralAction, just stop
                    setIsProcessing(false);
                    setOrderStatus(null); // Reset status if collateral failed
                    return;
                }
                // handleCollateralAction now sets processingStep=2, currentSubstep={2,1}
            } else {
                console.log('[ConfirmSwapCow Debug - Toggle] Skipping Collateral Step');
                // Skip collateral step visualization
                markSubstepCompleted(1, 1);
                markSubstepCompleted(1, 2);
                setCompletedSubsteps(prev => ({ ...prev, 1: { ...prev[1], completed: true } }));
                setProcessingStep(2); // Move processing to step 2
                setCurrentSubstep({ step: 2, substep: 1 }); // Set substep for approval
            }

            // --- Step 2: Approval & swap, one executor for both chains (@seer-pm/sdk) ---
            setCurrentSubstep({ step: 2, substep: 1 });
            const swapHash = await executeSeerSwap({
                trade: quotedTrade,
                account,
                walletClient,
                connector,
                isSafe: isSafeConnection(walletClient),
                useUnlimitedApproval,
                requote: requoteForSend,
                quotedAt,
                onApprovalNeeded: () => setCurrentSubstep({ step: 2, substep: 1 }),
                onApprovalComplete: () => {
                    markSubstepCompleted(2, 1);
                    setCurrentSubstep({ step: 2, substep: 2 });
                }
            });
            setTransactionResultHash(swapHash);

            let receipt;
            if (isSafeConnection(walletClient)) {
                // The hash is a safeTxHash: the Safe executes the swap later
                if (!useBlockExplorer) {
                    setOrderStatus('fulfilled');
                    setProcessingStep('completed');
                    setIsProcessing(false);
                    onSafeTransaction?.(); // Trigger toast
                    onTransactionComplete?.();
                    onClose(); // Auto-close for Safe
                    return;
                }
                receipt = await waitForSafeTxReceipt({
                    chainId: await walletClient.getChainId(),
                    safeTxHash: swapHash,
                    publicClient
                });
            } else {
                receipt = await getSeerPublicClient(quotedTrade.chainId).waitForTransactionReceipt({ hash: swapHash });
            }

            if (receipt.status === 0 || receipt.status === 'reverted') {
                const revertReason = parseRevertReason(receipt);
                const revertError = new Error(revertReason
                    ? `Transaction failed: ${revertReason}`
                    : 'Transaction reverted - likely due to slippage or insufficient output amount');
                revertError.receipt = receipt;
                throw revertError;
            }
            markSubstepCompleted(2, 2);
            setOrderStatus('fulfilled');
            setProcessingStep('completed');
            setIsProcessing(false);
            onTransactionComplete?.(); // Refresh balances; the modal stays open

        } catch (error) {
            // Handle Safe transaction signal
            if (isSafeTransactionSent(error)) {
                console.log('[ConfirmSwapModal] Safe transaction sent in swap action - closing modal');
                onSafeTransaction?.();
                onClose();
                return;
            }

            console.error(`[ConfirmSwapCow Debug - Toggle] Error in handleConfirmSwap (Method: ${selectedSwapMethod}):`, error);

            // Enhanced error logging for debugging
            console.error('Error details:', {
                message: error.message,
                code: error.code,
                reason: error.reason,
                receipt: error.receipt,
                transaction: error.transaction,
                stack: error.stack
            });

            // Try to extract more detailed error information
            let detailedError = error.message;
            if (error.receipt) {
                const revertReason = parseRevertReason(error.receipt, error);
                if (revertReason) {
                    detailedError = `Transaction failed: ${revertReason}`;
                }
            }

            let errorMessage = error.message === PRICE_MOVED_WHILE_SIGNING
                ? PRICE_MOVED_WHILE_SIGNING
                : formatTransactionError({ ...error, message: detailedError }, transactionResultHash);
            // Mined but reverted (a CALL_EXCEPTION carrying its receipt): with no
            // revert reason, the usual cause is a price move past the tolerance
            if (error?.receipt && detailedError === error.message) {
                errorMessage = `${describeTxError(error)}. ${SWAP_REVERT_HINT}`;
            }
            setError(errorMessage);
            setOrderStatus('failed'); // Set failed status
            // A swap that was mined and reverted keeps its hash, so the failed
            // panel can link to it.
            if (!error?.receipt) setTransactionResultHash(null);
            setIsProcessing(false); // Unlock UI on failure
            setProcessingStep(null); // Reset step visualization
            setCurrentSubstep({ step: 1, substep: 1 });
            setCompletedSubsteps({
                1: { completed: false, substeps: {} },
                2: { completed: false, substeps: {} }
            });
        }
    };

    // The dialog's quote. The trade panel already quoted this swap through
    // @seer-pm/sdk and passes the result; without it, quote here the same way.
    // A pre-send re-quote (requoteBeforeSend) replaces the output shown.
    useEffect(() => {
        if (isProcessing || transactionResultHash || finalExecutedAmount) return;
        if (!account || !transactionData?.amount || !config || !swapChainId) return;

        const amount = transactionData.amount.split(' ')[0];
        const amountInWei = transactionData.amountInRaw
            ? ethers.BigNumber.from(transactionData.amountInRaw)
            : safeParseToWei(amount);
        const panelData = {
            sellAmount: amountInWei.toString(),
            feeAmount: '0',
            priceImpact: parseFloat(transactionData.priceImpact || 0),
            protocol: SEER_ROUTE_NAMES[swapChainId],
            protocolName: SEER_ROUTE_NAMES[swapChainId],
            currentPrice: parseFloat(transactionData.currentPrice || 0),
            poolPriceAfter: parseFloat(transactionData.priceAfter || 0)
        };

        if (transactionData.amountOutRaw) {
            setSwapRouteData({
                isLoading: false,
                error: null,
                data: {
                    ...panelData,
                    buyAmount: transactionData.amountOutRaw,
                    swapPrice: transactionData.executionPrice,
                    executionPrice: parseFloat(transactionData.executionPrice || 0),
                    displayPrice: transactionData.executionPrice,
                    ...(refreshedQuoteRef.current || {})
                }
            });
            return;
        }

        let cancelled = false;
        setSwapRouteData({ isLoading: true, error: null, data: null });
        fetchFreshQuote(amountInWei, slippagePctToBps(getSafeSlippageTolerance()))
            .then((trade) => {
                if (cancelled) return;
                if (!trade) throw new Error('No quote for this swap');
                const executionPrice = executionPriceFor({
                    amountIn: amount,
                    amountOut: ethers.utils.formatUnits(trade.amountOut.toString(), trade.tokenOut.decimals),
                    isBuy: transactionData.action === 'Buy'
                });
                setSwapRouteData({
                    isLoading: false,
                    error: null,
                    data: {
                        ...panelData,
                        buyAmount: trade.amountOut.toString(),
                        decimalsOut: trade.tokenOut.decimals,
                        swapPrice: String(executionPrice),
                        executionPrice,
                        displayPrice: String(executionPrice),
                        ...(refreshedQuoteRef.current || {})
                    }
                });
            })
            .catch((quoteError) => {
                if (!cancelled) setSwapRouteData({ isLoading: false, error: describeQuoteError(quoteError).message, data: null });
            });
        return () => { cancelled = true; };
    }, [account, transactionData, config, swapChainId, isProcessing, transactionResultHash, finalExecutedAmount, slippageTolerance]);

    // Debug the currentSubstep state changes
    useEffect(() => {
        console.log('currentSubstep changed:', currentSubstep);
    }, [currentSubstep]);

    // Add isProcessing state logging
    useEffect(() => {
        console.log('isProcessing changed:', isProcessing);
    }, [isProcessing]);

    // Monitor transaction hash and verify its status
    useEffect(() => {
        if (!transactionResultHash || !provider) return;

        const checkTransactionStatus = async () => {
            try {
                const receipt = await provider.getTransactionReceipt(transactionResultHash);
                if (receipt && receipt.status === 1) {
                    console.log(`[ConfirmSwapModal] Transaction confirmed via monitoring: ${transactionResultHash}`);
                    // Ensure we show success state
                    if (orderStatus !== 'fulfilled') {
                        setOrderStatus('fulfilled');
                        setProcessingStep('completed');
                        setIsProcessing(false);
                    }
                }
            } catch (error) {
                console.error('[ConfirmSwapModal] Error checking transaction status:', error);
            }
        };

        // Check immediately and then periodically
        checkTransactionStatus();
        const interval = setInterval(checkTransactionStatus, 2000); // Check every 2 seconds

        return () => clearInterval(interval);
    }, [transactionResultHash, provider, selectedSwapMethod, orderStatus]);

    // --> ADDED: Trigger Subgraph Refresh on Success <--
    useEffect(() => {
        if (orderStatus === 'fulfilled' && processingStep === 'completed') {
            console.log('[ConfirmSwapModal] Transaction successful - Triggering Subgraph Refresh');
            refreshAll();
        }
    }, [orderStatus, processingStep, refreshAll]);

    // Include a loading/error state handler at the beginning of the component
    if (configLoading) {
        // Continue with default values instead of showing loading UI
        console.log('Using default configuration while loading...');
    }

    if (configError) {
        console.warn('Using fallback configuration due to API error:', configError);
        // Continue with fallback values instead of showing error UI
        // This ensures the component still works even if the API is down
    }

    // ---> Prepare explorer config based on UI state <---
    // Ethereum markets link to Etherscan unless the dev explorer UI overrode the default
    const explorerConfig = (config?.chainId || chain?.id) === 1 && uiExplorerUrl === DEFAULT_EXPLORER_CONFIG.url
        ? MAINNET_EXPLORER_CONFIG
        : {
            url: uiExplorerUrl,   // Use state directly
            name: uiExplorerName // Use state directly
        };

    // Determine if the transaction is in a final state for the main button behavior
    const isFinalStateForCloseButton = ['fulfilled', 'failed'].includes(orderStatus);

    // Create portal container if it doesn't exist
    useEffect(() => {
        if (typeof document !== 'undefined') {
            let portalRoot = document.getElementById('modal-root');
            if (!portalRoot) {
                portalRoot = document.createElement('div');
                portalRoot.id = 'modal-root';
                document.body.appendChild(portalRoot);
            }
        }
    }, []);

    const activePriceImpact = Math.abs(parseFloat(swapRouteData.data?.priceImpact ?? transactionData?.priceImpact ?? 0));
    const priceImpactTooHigh = Number.isFinite(activePriceImpact) && activePriceImpact > 15;
    const quoteUnavailableForExecution = (
        swapRouteData.isLoading ||
        Boolean(swapRouteData.error) ||
        !swapRouteData.data?.buyAmount ||
        ethers.BigNumber.from(swapRouteData.data?.buyAmount || 0).isZero()
    );

    // "Min. Receive" = the amountOutMinimum the transaction will send
    const outputDecimals = swapRouteData.data?.decimalsOut || transactionData?.outputDecimals || 18;
    const displayedMinReceive = (() => {
        try {
            const quoted = swapRouteData.data?.buyAmount;
            if (!quoted || ethers.BigNumber.from(quoted).isZero()) return null;
            return ethers.utils.formatUnits(minimumFromQuote(quoted), outputDecimals);
        } catch {
            return null;
        }
    })();

    const tokens = BASE_TOKENS_CONFIG || DEFAULT_BASE_TOKENS_CONFIG;
    const priceSymbol = tokens.currency.symbol;
    const receiveSymbol = transactionData.receiveToken || (transactionData.action === 'Buy' ? tokens.company.symbol : priceSymbol);
    const isPass = transactionData.outcome === 'Event Will Occur';
    const routeName = SEER_ROUTE_NAMES[swapChainId] || 'Seer';
    const quote = swapRouteData.data;
    const impact = quote?.priceImpact === null || quote?.priceImpact === undefined ? null : Math.abs(quote.priceImpact);
    const price = (v) => (Number(v) > 0 ? `${parseFloat(v).toFixed(4)} ${priceSymbol}` : null);
    // A quoted figure: a placeholder while quoting, a dash without a quote
    const quoted = (value) => (swapRouteData.isLoading
        ? <span aria-label="Loading" className="inline-block h-3 w-20 animate-pulse rounded-sm bg-surface-3 align-middle" />
        : swapRouteData.error || value === null || value === undefined ? '—' : value);
    const expectedReceive = quote?.buyAmount
        ? `${formatTokenAmount(ethers.utils.formatUnits(quote.buyAmount, outputDecimals))} ${receiveSymbol}`
        : null;
    const showCollateralRows = parseFloat(additionalCollateralNeeded) > 0
        && (transactionData.action === 'Buy' || (checkSellCollateral && transactionData.action === 'Sell'));
    const collateralSymbol = transactionData.action === 'Buy' ? (tokens.currency.symbol || 'CURRENCY') : (tokens.company.symbol || 'COMPANY');

    const rows = [
        { key: 'outcome', label: 'Outcome', value: <span className={isPass ? 'text-pass' : 'text-fail'}>{isPass ? 'Pass' : 'Fail'}</span> },
        { key: 'amount', label: transactionData.action === 'Sell' ? 'You sell' : 'You pay', value: transactionData.amount },
    ];
    if (!transactionData.insufficientLiquidity) {
        rows.push(
            { key: 'receive', label: 'You get', value: quoted(expectedReceive) },
            {
                key: 'min',
                label: (
                    <>
                        At least <span className="text-fg-3">({getSafeSlippageTolerance()}% slippage)</span>
                        {transactionData.isApproximate && (
                            <span className="ml-1 text-warn" title="Estimate based on spot price — does not account for pool fees or concentrated liquidity. Actual output may differ.">≈</span>
                        )}
                    </>
                ),
                value: quoted(displayedMinReceive !== null && quote?.buyAmount ? `${formatTokenAmount(displayedMinReceive)} ${receiveSymbol}` : null),
            },
        );
        if (swapRouteData.isLoading || price(quote?.currentPrice)) rows.push({ key: 'now', label: 'Pool price now', value: quoted(price(quote?.currentPrice)) });
        rows.push({ key: 'exec', label: 'Your price', value: quoted(price(quote?.displayPrice || quote?.executionPrice)) });
        if (swapRouteData.isLoading || price(quote?.poolPriceAfter)) rows.push({ key: 'after', label: 'Pool price after', value: quoted(price(quote?.poolPriceAfter)) });
        if (impact !== null) {
            rows.push({
                key: 'impact',
                label: 'Price impact',
                value: (
                    <span className={impact > 99 ? 'text-warn' : impact > 2 ? 'text-neg' : undefined}>
                        {impact > 99 ? 'Insufficient liquidity' : `${impact < 0.01 ? impact.toFixed(4) : impact.toFixed(2)}%`}
                    </span>
                ),
            });
        }
    }
    if (quote?.feeAmount && ethers.BigNumber.from(quote.feeAmount).gt(0)) {
        rows.push({ key: 'fee', label: `Fee (${quote.protocolName || 'CoW'})`, value: formatBalance(ethers.utils.formatUnits(quote.feeAmount, 18), transactionData.amount.split(' ')[1]) });
    }
    if (quote?.gasSpent) rows.push({ key: 'gas', label: 'Gas', value: `~${quote.gasSpent.toLocaleString()} gas` });
    if (showCollateralRows) {
        rows.push(
            { key: 'have', label: 'Already split', value: `${formatTokenAmount(existingBalance)} ${collateralSymbol}` },
            { key: 'need', label: 'Split first', value: `${formatTokenAmount(additionalCollateralNeeded)} ${collateralSymbol}` },
        );
    }
    rows.push({ key: 'route', label: 'Route', value: <span title="Best route from the Seer Lens quoter">{routeName}</span> });

    // Steps still to go: finished ones drop off, as a skipped split does
    const stepState = (n) => (processingStep === 'completed' || currentSubstep.step > n ? 'done'
        : isProcessing && currentSubstep.step === n ? 'active' : 'waiting');
    const substepState = (n, id) => {
        if (processingStep === 'completed' || completedSubsteps[n]?.substeps[id] || currentSubstep.step > n) return 'done';
        if (isProcessing && currentSubstep.step === n && Number(currentSubstep.substep) === Number(id)) return 'active';
        return 'waiting';
    };
    const pendingSteps = processingStep
        ? Object.entries(stepsData)
            .map(([n, data]) => ({ n: Number(n), data }))
            .filter(({ n }) => stepState(n) !== 'done')
            .map(({ n, data }) => ({
                key: n,
                title: data.title,
                state: stepState(n),
                substeps: data.substeps.map((s) => ({ key: s.id, text: s.text, state: substepState(n, s.id) })),
            }))
        : [];

    const explorerLink = transactionResultHash && (
        <a href={`${explorerConfig.url}${transactionResultHash}`} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex items-center gap-1 text-link underline-offset-3 hover:underline">
            View on {explorerConfig.name}
            <span className="font-mono text-xs">({transactionResultHash.substring(0, 10)}…{transactionResultHash.substring(transactionResultHash.length - 8)})</span>
            <Icon name="external-link" size={14} />
        </a>
    );

    const mainLabel = isFinalStateForCloseButton
        ? 'Close'
        : isProcessing
            ? 'Processing swap'
            : transactionData.insufficientLiquidity || quoteUnavailableForExecution
                ? 'Quote unavailable'
                : priceImpactTooHigh && !tradeAnywayAcknowledged
                    ? 'Acknowledge the price impact'
                    : transactionData.action === 'Redeem'
                        ? 'Confirm redeem'
                        : 'Confirm swap';

    return (
        <>
            <Sheet
                open
                onClose={onClose}
                title={transactionData.action === 'Redeem' ? 'Confirm redeem' : `${transactionData.action} ${isPass ? 'pass' : 'fail'}`}
            >
                <DetailList rows={rows} />

                {transactionData.insufficientLiquidity && (
                    <Notice tone="warn" title="Insufficient liquidity in this pool" className="mt-4">
                        This pool does not have enough in-range liquidity to execute this trade.
                    </Notice>
                )}

                {/* Slippage */}
                <div className="mt-4 border-t border-line pt-4">
                    <div className="flex items-center justify-between gap-3 text-ui">
                        <span className="text-fg-2">
                            Slippage tolerance
                            {slippageWarning && !showSlippageSettings && (
                                <span className="ml-2 text-caption text-warn">{slippageWarning.split(' ').slice(0, 2).join(' ')}</span>
                            )}
                        </span>
                        <span className="flex items-center gap-2">
                            <b className="font-mono font-normal tabular-nums">{getSafeSlippageTolerance()}%</b>
                            <Button small variant="ghost" className="-mr-3" aria-expanded={showSlippageSettings} onClick={() => setShowSlippageSettings(!showSlippageSettings)}>
                                {showSlippageSettings ? 'Done' : 'Change'}
                            </Button>
                        </span>
                    </div>
                    {showSlippageSettings && (
                        <div className="mt-3 grid gap-2 rounded-row bg-surface-2 p-3">
                            <div className="flex gap-2">
                                {[1.0, 3.0, 5.0].map(value => {
                                    const on = slippageTolerance === value && !customSlippage;
                                    return (
                                        <button
                                            key={value}
                                            type="button"
                                            aria-pressed={on}
                                            onClick={() => {
                                                setSlippageTolerance(value);
                                                setCustomSlippage('');
                                                setSlippageWarning('');
                                            }}
                                            className={cn('h-9 rounded-row px-3 font-mono text-caption tabular-nums transition-colors', on ? 'bg-violet text-on-violet' : 'bg-surface text-fg-2 hover:text-fg')}
                                        >
                                            {value}%
                                        </button>
                                    );
                                })}
                                <label className="relative min-w-0 flex-1">
                                    <span className="sr-only">Custom slippage, percent</span>
                                    <input
                                        type="number"
                                        value={customSlippage}
                                        onChange={(e) => handleSlippageChange(e.target.value)}
                                        placeholder="Custom"
                                        step="0.1"
                                        min="0"
                                        max="50"
                                        className="h-9 w-full rounded-row bg-surface px-3 pr-7 font-mono text-caption text-fg tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
                                    />
                                    <span aria-hidden className="absolute top-1/2 right-3 -translate-y-1/2 text-caption text-fg-2">%</span>
                                </label>
                            </div>
                            {slippageWarning && (
                                <Notice tone={slippageWarning.includes('High slippage') ? 'neg' : 'warn'} className="bg-surface">
                                    {slippageWarning}
                                </Notice>
                            )}
                            <p className="text-xs text-fg-2">
                                The transaction reverts if the price moves against you by more than {getSafeSlippageTolerance()}%.
                            </p>
                        </div>
                    )}
                </div>

                {/* Hidden when the allowances for this swap are already at max */}
                {!hideApprovalSection && (
                    <label className="mt-4 flex cursor-pointer items-start gap-3">
                        <input
                            type="checkbox"
                            checked={useUnlimitedApproval}
                            onChange={(e) => setUseUnlimitedApproval(e.target.checked)}
                            className="mt-0.5 size-4 shrink-0"
                        />
                        <span>
                            <span className="block text-ui font-medium">Unlimited approval</span>
                            <span className="block text-caption text-fg-2">Approve the maximum so later trades skip this step. Off, only this amount is approved.</span>
                        </span>
                    </label>
                )}

                <div className="mt-4 grid gap-3 empty:hidden">
                    {impact !== null && impact > 5 && !priceImpactTooHigh && (
                        <Notice tone="warn" title="High price impact">
                            This trade moves the pool price by {impact.toFixed(2)}%. A smaller trade, or several, moves it less.
                        </Notice>
                    )}
                    {priceImpactTooHigh && (
                        <Notice tone="neg" title={impact > 99 ? 'Not enough liquidity' : 'Price impact too high'}>
                            The pool is not deep enough for this size.
                            <label className="mt-2 flex cursor-pointer items-center gap-2 font-medium">
                                <input
                                    type="checkbox"
                                    checked={tradeAnywayAcknowledged}
                                    onChange={(event) => setTradeAnywayAcknowledged(event.target.checked)}
                                    className="size-4"
                                />
                                Trade anyway
                            </label>
                        </Notice>
                    )}
                    {requiredChain.isWrongChain && !isProcessing && !isFinalStateForCloseButton && (
                        <Notice tone="neg">
                            This market is on {requiredChain.requiredChainName}, but your wallet is on {requiredChain.walletChainName || 'another network'}.
                        </Notice>
                    )}
                    {priceMoveNotice && <Notice tone="warn">{priceMoveNotice}</Notice>}
                    {error && <Notice tone="neg" className="max-h-32 overflow-y-auto">{error}</Notice>}
                    {pendingSteps.length > 0 && <TxSteps steps={pendingSteps} className="rounded-row bg-surface-2 p-4" />}

                    {isFinalStateForCloseButton && orderStatus === 'fulfilled' && (
                        <Notice tone="pos" title="Trade completed">
                            <DetailList
                                className="mt-2 text-caption"
                                rows={[
                                    { key: 'sent', label: 'You sent', value: transactionData.amount },
                                    ...(transactionData.expectedReceiveAmount
                                        ? [{ key: 'got', label: 'You received', value: `~${formatTokenAmount(transactionData.expectedReceiveAmount)} ${receiveSymbol}` }]
                                        : []),
                                    { key: 'outcome', label: 'Outcome', value: isPass ? 'Pass' : 'Fail' },
                                    { key: 'route', label: 'Route', value: routeName },
                                ]}
                            />
                            {explorerLink}
                        </Notice>
                    )}
                    {isFinalStateForCloseButton && orderStatus !== 'fulfilled' && (
                        <Notice tone="neg" title={`Trade ${orderStatus === 'expired' ? 'expired' : orderStatus === 'cancelled' ? 'cancelled' : 'failed'}`}>
                            {explorerLink}
                        </Notice>
                    )}
                </div>

                <div className="mt-6 grid auto-cols-fr grid-flow-col gap-3">
                    {!account ? (
                        // RainbowKit's dialog cannot open above this one
                        <Button variant="primary" block onClick={() => { onClose(); openConnectModal?.(); }}>Connect wallet</Button>
                    ) : isFinalStateForCloseButton && orderStatus === 'fulfilled' ? (
                        <>
                            <Button variant="primary" block onClick={onClose}>View positions</Button>
                            <Button variant="secondary" block onClick={onClose}>Close</Button>
                        </>
                    ) : requiredChain.isWrongChain && !isProcessing && !isFinalStateForCloseButton ? (
                        <Button variant="primary" block onClick={requiredChain.switchToRequiredChain} disabled={requiredChain.isSwitching}>
                            {requiredChain.isSwitching ? 'Switching network…' : `Switch to ${requiredChain.requiredChainName}`}
                        </Button>
                    ) : (
                        <Button
                            variant={isFinalStateForCloseButton ? 'neutral' : 'primary'}
                            block
                            onClick={isFinalStateForCloseButton ? onClose : handleConfirmSwap}
                            disabled={(isProcessing && !isFinalStateForCloseButton) || transactionData.insufficientLiquidity || quoteUnavailableForExecution || (priceImpactTooHigh && !tradeAnywayAcknowledged)}
                        >
                            {isProcessing && !isFinalStateForCloseButton && <span aria-hidden className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent motion-reduce:animate-none" />}
                            {mainLabel}
                        </Button>
                    )}
                </div>
            </Sheet>
            {debugMode && <DebugToast debugData={debugData} />}
        </>
    );
});

ConfirmSwapModal.displayName = 'ConfirmSwapModal';

export default ConfirmSwapModal;
