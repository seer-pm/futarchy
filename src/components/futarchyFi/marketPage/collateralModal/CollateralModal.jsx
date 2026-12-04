import React, { useState, useEffect, useRef } from "react";
import SafeDetector from "../../../debug/SafeDetector";
import { DEBUG_MODE } from "../../../../config/featureFlags";
import PropTypes from "prop-types";
import { Button, Icon, Notice, Segmented, Sheet } from "@seer-pm/ui-kit";
import TxSteps from "../TxSteps";
import { formatBalance } from "../../../../utils/formatters";
import { ethers } from "ethers";
import { usePublicClient, useWalletClient, useAccount } from "wagmi";
// Import necessary constants and ABIs
import {
  BASE_TOKENS_CONFIG,
  FUTARCHY_ROUTER_ADDRESS,
  MARKET_ADDRESS
} from "../constants/contracts";
import { useSafeConnection } from "../../../../hooks/useSafeConnection";
import { useAtomicBatch } from "../../../../hooks/useAtomicBatch";
// import { useContractConfig } from "../../../../hooks/useContractConfig";
import { useRequiredChain } from "../../../../hooks/useChainValidation";
import { splitCollateral, mergeCollateral } from "../../../../utils/collateralActions";
import { isSafeTransactionSent, describeTxError } from "../../../../utils/txErrors";

// One line under the title, per action
const DESCRIPTION = {
  add: "Lock collateral and get one YES and one NO token for each unit. Merge them back at any time.",
  remove: "Return one YES and one NO token for each unit of collateral you get back.",
};

// Define steps data with substeps for both add and remove actions
export const COLLATERAL_STEPS = {
  add: {
    1: {
      title: "Splitting collateral",
      substeps: [
        {
          id: 1,
          text: "Approve the token for the futarchy router",
          completed: false,
        },
        { id: 2, text: "Split into YES and NO tokens", completed: false },
      ],
    },
  },
  remove: {
    1: {
      title: "Merging collateral",
      substeps: [
        { id: 1, text: "Approve the YES token", completed: false },
        { id: 2, text: "Approve the NO token", completed: false },
        { id: 3, text: "Merge back into collateral", completed: false },
      ],
    },
  },
};

const CollateralModal = ({
  title,
  handleClose,
  connectedWalletAddress,
  tokenConfig,
  balances,
  processingStep,
  currentSubstep = { step: 1, substep: 0 },
  isProcessing = false,
  useBlockExplorer = false,
  action = "add",
  onSafeTransaction,
  error,
  config,
  configLoading,
  proposalId
}) => {
  const { data: walletClient } = useWalletClient();
  const publicClient = usePublicClient();
  const isSafeConnection = useSafeConnection();
  const batch = useAtomicBatch();
  const { address: account, isConnected } = useAccount();
  // const { config, isLoading: configLoading } = useContractConfig();
  const requiredChain = useRequiredChain(config?.chainId);

  const [debugInfo, setDebugInfo] = useState(null);

  // Helper to update debug info
  const updateDebugInfo = (info) => {
    setDebugInfo(prev => ({ ...prev, ...info }));
  };

  // Local state for modal functionality
  const [selectedTokenType, setSelectedTokenType] = useState("currency");
  const [amount, setAmount] = useState("");
  const [nativeBalance, setNativeBalance] = useState("0");
  const [completedSubsteps, setCompletedSubsteps] = useState(new Set());
  const [transactionStates, setTransactionStates] = useState({
    approval: false,
    mint: false,
  });
  const [approvalStates, setApprovalStates] = useState({
    currency: { baseToken: false, yesToken: false, noToken: false },
    company: { baseToken: false, yesToken: false, noToken: false },
  });
  const [localProcessingStep, setLocalProcessingStep] = useState(undefined);
  const [localError, setLocalError] = useState(null);
  const errorRef = useRef(null);

  // The modal scrolls; bring a new error into view so the button does not
  // just look unresponsive
  useEffect(() => {
    if ((error || localError) && errorRef.current?.scrollIntoView) {
      errorRef.current.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }, [error, localError]);
  const [currentSubstepState, setCurrentSubstep] = useState(currentSubstep);

  // Helper functions for dynamic token symbols
  const getCurrencySymbol = () => config?.BASE_TOKENS_CONFIG?.currency?.symbol || tokenConfig?.currency?.symbol || 'CURRENCY';
  const getCompanySymbol = () => config?.BASE_TOKENS_CONFIG?.company?.symbol || tokenConfig?.company?.symbol || 'COMPANY';

  // Helper to get native token symbol based on chain
  const getNativeTokenSymbol = () => {
    // First try tokenConfig if provided
    if (tokenConfig?.nativeCoin?.symbol) {
      return tokenConfig.nativeCoin.symbol;
    }

    // Otherwise, determine from chainId
    const chainId = config?.chainId || walletClient?.chain?.id || publicClient?.chain?.id;

    switch (chainId) {
      case 1: // Ethereum Mainnet
        return 'ETH';
      case 100: // Gnosis Chain
        return 'xDAI';
      case 137: // Polygon
        return 'MATIC';
      case 42161: // Arbitrum
        return 'ETH';
      case 10: // Optimism
        return 'ETH';
      default:
        return 'xDAI'; // Default fallback
    }
  };

  // Reset amount and selected token when modal opens
  React.useEffect(() => {
    if (!processingStep) {
      setAmount("");
      setSelectedTokenType("currency");
    }
  }, [isProcessing]);

  // SIMPLIFIED INPUT VALIDATION LOGIC

  // Clean and validate input amount
  const sanitizeAmount = (input) => {
    if (!input) return "";

    // Remove any non-numeric characters except decimal point
    let cleaned = input.toString().replace(/[^0-9.]/g, '');

    // Handle multiple decimal points - keep only the first one
    const parts = cleaned.split('.');
    if (parts.length > 2) {
      cleaned = parts[0] + '.' + parts.slice(1).join('');
    }

    // Remove leading zeros (except for "0." cases)
    if (cleaned.length > 1 && cleaned[0] === '0' && cleaned[1] !== '.') {
      cleaned = cleaned.substring(1);
    }

    return cleaned;
  };

  // Get available balance as a string (avoiding floating-point precision issues)
  const getAvailableBalance = () => {
    try {
      if (action === "add") {
        // For adding collateral, use wallet balance
        const balance = selectedTokenType === "currency" ? balances?.wxdai : balances?.faot;
        return balance || '0';
      } else {
        // For removing collateral, use minimum of YES/NO wrapped positions
        // CRITICAL: Use wrapped balances which are the actual ERC20 tokens we'll merge
        // Using .wrapped instead of .total because those are the actual token balances on-chain
        const currencyYes = balances?.currencyYes?.wrapped || balances?.currencyYes?.total || '0';
        const currencyNo = balances?.currencyNo?.wrapped || balances?.currencyNo?.total || '0';
        const companyYes = balances?.companyYes?.wrapped || balances?.companyYes?.total || '0';
        const companyNo = balances?.companyNo?.wrapped || balances?.companyNo?.total || '0';

        if (selectedTokenType === "currency") {
          // Convert to BigNumber for precise comparison, preserving all decimals
          const yesWei = ethers.utils.parseUnits(currencyYes.toString(), 18);
          const noWei = ethers.utils.parseUnits(currencyNo.toString(), 18);
          const minWei = yesWei.lt(noWei) ? yesWei : noWei;
          // Format with full precision - ethers.js formatUnits preserves all 18 decimals
          const fullBalance = ethers.utils.formatUnits(minWei, 18);

          console.log('[CollateralModal] Currency balance calculation:', {
            currencyYes,
            currencyNo,
            yesWei: yesWei.toString(),
            noWei: noWei.toString(),
            minWei: minWei.toString(),
            fullBalance,
            usingWrapped: true
          });

          return fullBalance;
        } else {
          // Convert to BigNumber for precise comparison, preserving all decimals
          const yesWei = ethers.utils.parseUnits(companyYes.toString(), 18);
          const noWei = ethers.utils.parseUnits(companyNo.toString(), 18);
          const minWei = yesWei.lt(noWei) ? yesWei : noWei;
          // Format with full precision - ethers.js formatUnits preserves all 18 decimals
          const fullBalance = ethers.utils.formatUnits(minWei, 18);

          console.log('[CollateralModal] Company balance calculation:', {
            companyYes,
            companyNo,
            yesWei: yesWei.toString(),
            noWei: noWei.toString(),
            minWei: minWei.toString(),
            fullBalance,
            usingWrapped: true
          });

          return fullBalance;
        }
      }
    } catch (error) {
      console.error('Error getting available balance:', error);
      return '0';
    }
  };

  // Simple amount validation using BigNumber precision
  const isAmountValid = () => {
    try {
      // Check if amount is empty or zero
      if (!amount || amount === "" || amount === "0" || amount === "0.") {
        return false;
      }

      // Parse the amount as a number for basic validation
      const numAmount = parseFloat(amount);

      // Check if it's a valid number
      if (isNaN(numAmount) || numAmount <= 0) {
        return false;
      }

      // Check if it's not greater than available balance using BigNumber precision
      const availableBalance = getAvailableBalance();
      try {
        const amountWei = ethers.utils.parseUnits(amount, 18);
        const availableWei = ethers.utils.parseUnits(availableBalance.toString(), 18);

        // Use BigNumber comparison to avoid floating-point errors
        if (amountWei.gt(availableWei)) {
          return false;
        }
      } catch (parseError) {
        console.error('Error parsing amounts for comparison:', parseError);
        return false;
      }

      return true;
    } catch (error) {
      console.error('Error validating amount:', error);
      return false;
    }
  };

  // Handle amount input changes
  const handleAmountChange = (e) => {
    const rawValue = e.target.value;
    const cleanValue = sanitizeAmount(rawValue);
    setAmount(cleanValue);
  };

  // Handle max button click - use exact balance without any rounding
  const handleMaxClick = () => {
    const maxBalance = getAvailableBalance();

    // Use the exact balance value without any safety buffer or rounding
    // The balance calculation already gives us the precise minimum, so we use it as-is
    console.log('[CollateralModal] Max click - using exact balance:', {
      maxBalance,
      action
    });

    setAmount(maxBalance);
  };

  // Handle token type toggle
  const handleTokenToggle = (type) => {
    setSelectedTokenType(type);
    setAmount(""); // Reset amount when switching tokens
  };

  React.useEffect(() => {
    setCurrentSubstep(currentSubstep);
  }, [currentSubstep]);

  React.useEffect(() => {
    setLocalProcessingStep(processingStep);
  }, [processingStep]);

  React.useEffect(() => {
    // When the connected wallet changes, reset processing step and related states
    setLocalProcessingStep(undefined);
    setApprovalStates({
      currency: {
        baseToken: false,
        yesToken: false,
        noToken: false,
      },
      company: {
        baseToken: false,
        yesToken: false,
        noToken: false,
      },
    });
    setCompletedSubsteps(new Set());
  }, [connectedWalletAddress, account]);

  // Effect to fetch native xDAI balance
  useEffect(() => {
    const fetchNativeBalance = async () => {
      const walletAddress = account || connectedWalletAddress;
      if (walletAddress && publicClient) {
        try {
          const balance = await publicClient.getBalance({ address: walletAddress });
          setNativeBalance(balance.toString()); // balance is a BigNumber, store as string (Wei)
          console.log(
            "CollateralModal: Fetched native balance (Wei):",
            balance.toString()
          );
        } catch (error) {
          console.error("Error fetching native balance:", error);
          setNativeBalance("0");
        }
      }
    };

    fetchNativeBalance();
  }, [account, connectedWalletAddress, publicClient]);

  // Effect to check existing approvals when modal opens
  useEffect(() => {
    const checkExistingApprovals = async () => {
      if (!publicClient || !account || !config || configLoading || processingStep) {
        return; // Don't check if already processing or config not loaded
      }

      try {
        console.log('[CollateralModal] Checking existing approvals for:', selectedTokenType, action);

        // JSON ABI for allowance checking
        const ERC20_JSON_ABI = [{
          inputs: [
            { name: "owner", type: "address" },
            { name: "spender", type: "address" }
          ],
          name: "allowance",
          outputs: [{ name: "", type: "uint256" }],
          stateMutability: "view",
          type: "function"
        }];

        const routerAddress = config?.FUTARCHY_ROUTER_ADDRESS || FUTARCHY_ROUTER_ADDRESS;
        const baseTokensConfig = config?.BASE_TOKENS_CONFIG || BASE_TOKENS_CONFIG;

        if (action === "add") {
          // Check base token approval for add action
          const baseToken = selectedTokenType === "currency"
            ? baseTokensConfig.currency
            : baseTokensConfig.company;

          if (baseToken?.address) {
            const allowanceRaw = await publicClient.readContract({
              address: baseToken.address,
              abi: ERC20_JSON_ABI,
              functionName: "allowance",
              args: [account, routerAddress]
            });
            const allowance = ethers.BigNumber.from(allowanceRaw.toString());

            // If allowance is greater than 0, consider it approved
            const isApproved = allowance.gt(0);
            console.log(`[CollateralModal] ${baseToken.symbol} approval status:`, isApproved, allowance.toString());

            if (isApproved) {
              setApprovalStates(prev => ({
                ...prev,
                [selectedTokenType]: {
                  ...prev[selectedTokenType],
                  baseToken: true
                }
              }));
              markSubstepCompleted(1, 0);
            }
          }
        } else if (action === "remove") {
          // Check YES and NO token approvals for remove action
          const mergeConfig = config?.MERGE_CONFIG;

          if (mergeConfig) {
            const yesTokenAddress = selectedTokenType === "currency"
              ? mergeConfig.currencyPositions?.yes?.wrap?.wrappedCollateralTokenAddress
              : mergeConfig.companyPositions?.yes?.wrap?.wrappedCollateralTokenAddress;
            const noTokenAddress = selectedTokenType === "currency"
              ? mergeConfig.currencyPositions?.no?.wrap?.wrappedCollateralTokenAddress
              : mergeConfig.companyPositions?.no?.wrap?.wrappedCollateralTokenAddress;

            if (yesTokenAddress && noTokenAddress) {
              const [yesAllowance, noAllowance] = await Promise.all([
                publicClient.readContract({
                  address: yesTokenAddress,
                  abi: ERC20_JSON_ABI,
                  functionName: "allowance",
                  args: [account, routerAddress]
                }),
                publicClient.readContract({
                  address: noTokenAddress,
                  abi: ERC20_JSON_ABI,
                  functionName: "allowance",
                  args: [account, routerAddress]
                })
              ]);

              const yesApproved = yesAllowance > 0n;
              const noApproved = noAllowance > 0n;

              console.log(`[CollateralModal] YES token approval:`, yesApproved, yesAllowance.toString());
              console.log(`[CollateralModal] NO token approval:`, noApproved, noAllowance.toString());

              setApprovalStates(prev => ({
                ...prev,
                [selectedTokenType]: {
                  ...prev[selectedTokenType],
                  yesToken: yesApproved,
                  noToken: noApproved
                }
              }));

              if (yesApproved) {
                markSubstepCompleted(1, 0);
              }
              if (noApproved) {
                markSubstepCompleted(1, 1);
              }
            }
          }
        }
      } catch (error) {
        console.error('[CollateralModal] Error checking existing approvals:', error);
      }
    };

    checkExistingApprovals();
  }, [publicClient, account, config, configLoading, selectedTokenType, action, processingStep]);

  // Map MetaMask steps to our internal steps
  const getStepFromProcessingStep = (step) => {
    if (action === "add") {
      const stepMapping = {
        baseTokenApproval: { step: 1, substep: 1 },
        mint: { step: 1, substep: 2 },
        completed: { step: 1, substep: 3 },
      };
      return stepMapping[step] || { step: 1, substep: 0 };
    } else {
      const stepMapping = {
        yesApproval: { step: 1, substep: 1 },
        noApproval: { step: 1, substep: 2 },
        merge: { step: 1, substep: 3 },
        completed: { step: 1, substep: 4 },
      };
      return stepMapping[step] || { step: 1, substep: 0 };
    }
  };

  // Update approval states when processing steps change
  React.useEffect(() => {
    const currentStep = localProcessingStep || processingStep; // Use local step if available
    if (currentStep) {
      console.log("=== CollateralModal Step Debug Info ===");
      console.log("Processing Step:", currentStep);
      console.log("Current Approvals:", approvalStates);
      console.log("Current Transactions:", transactionStates);

      if (action === "add") {
        // Update states based on the processing step
        switch (currentStep) {
          case "baseTokenApproval":
            // Approval in progress; do not mark as approved until confirmed
            setTransactionStates((prev) => ({ ...prev, mint: false }));
            break;
          case "mint":
            // Once mint is underway, mark the token as approved so the approval step is checkmarked
            setApprovalStates((prev) => ({
              ...prev,
              [selectedTokenType]: {
                ...prev[selectedTokenType],
                baseToken: true,
              },
            }));
            // Ensure the approval substep is marked as completed
            markSubstepCompleted(1, 0);
            setTransactionStates((prev) => ({ ...prev, mint: false }));
            break;
          case "completed":
            setApprovalStates((prev) => ({
              ...prev,
              [selectedTokenType]: {
                ...prev[selectedTokenType],
                baseToken: true,
              },
            }));
            setTransactionStates((prev) => ({ ...prev, mint: true }));
            break;
        }
      } else {
        // Update states for remove collateral flow
        switch (currentStep) {
          case "yesApproval":
            // Approval for YES token in progress; do nothing yet
            break;
          case "noApproval":
            // Once we move to noApproval, mark YES token as approved and mark substep 1 as completed
            setApprovalStates((prev) => ({
              ...prev,
              [selectedTokenType]: {
                ...prev[selectedTokenType],
                yesToken: true,
              },
            }));
            markSubstepCompleted(1, 0);
            setCurrentSubstep({ step: 1, substep: 2 });
            break;
          case "merge":
            // When we are at merge, mark NO token as approved and mark substep 2 as completed
            setApprovalStates((prev) => ({
              ...prev,
              [selectedTokenType]: {
                ...prev[selectedTokenType],
                yesToken: true, // Ensure YES approval is preserved
                noToken: true,
              },
            }));
            // Mark both approval substeps as completed
            markSubstepCompleted(1, 0); // YES token approval
            markSubstepCompleted(1, 1); // NO token approval
            setTransactionStates((prev) => ({ ...prev, merge: false }));
            setCurrentSubstep({ step: 1, substep: 3 });
            break;
          case "completed":
            setApprovalStates((prev) => ({
              ...prev,
              [selectedTokenType]: {
                ...prev[selectedTokenType],
                yesToken: true,
                noToken: true,
              },
            }));
            setTransactionStates((prev) => ({ ...prev, merge: true }));
            markSubstepCompleted(1, 0);
            markSubstepCompleted(1, 1);
            markSubstepCompleted(1, 2);
            setCurrentSubstep({ step: 1, substep: 4 });
            break;
          default:
            break;
        }
      }
    }
  }, [processingStep, localProcessingStep, action, selectedTokenType]);

  // Reset states when modal closes or action changes
  React.useEffect(() => {
    if (action === "add") {
      setApprovalStates({
        currency: {
          baseToken: false,
          yesToken: false,
          noToken: false,
        },
        company: {
          baseToken: false,
          yesToken: false,
          noToken: false,
        },
      });
      setTransactionStates({
        mint: false,
      });
    } else {
      setApprovalStates({
        currency: {
          yesToken: false,
          noToken: false,
        },
        company: {
          yesToken: false,
          noToken: false,
        },
      });
      setTransactionStates({
        merge: false,
      });
    }
  }, [action]);

  // Update isStepCompleted function with better debug logging
  const isStepCompleted = (stepType, step) => {
    console.log("=== DEBUG START COLLATERAL STEP CHECK ===");
    console.log({
      stepType,
      step,
      action,
      processingStep,
      currentSubstep,
      approvalStates: JSON.stringify(approvalStates, null, 2),
      completedSubsteps: Array.from(completedSubsteps),
    });

    if (!stepType || !step) return false;

    if (action === "remove") {
      if (stepType === "approval") {
        if (step === "yesToken") {
          return approvalStates[selectedTokenType].yesToken || completedSubsteps.has("1-0");
        }
        if (step === "noToken") {
          return approvalStates[selectedTokenType].noToken || completedSubsteps.has("1-1");
        }
      }
      if (stepType === "transaction" && step === "merge") {
        return transactionStates.merge || completedSubsteps.has("1-2");
      }
    } else {
      // action === 'add'
      if (stepType === "approval" && step === "baseToken") {
        return approvalStates[selectedTokenType].baseToken || completedSubsteps.has("1-0");
      }
      if (stepType === "transaction" && step === "mint") {
        return transactionStates.mint || completedSubsteps.has("1-1");
      }
    }

    return false;
  };

  // Update COLLATERAL_STEPS based on completion status
  const getUpdatedSteps = () => {
    const steps = COLLATERAL_STEPS[action];
    if (action === "add") {
      return {
        ...steps,
        1: {
          ...steps[1],
          substeps: steps[1].substeps.map((substep) => {
            let stepKey;
            let stepType;

            if (substep.id === 1) {
              stepKey = "baseToken";
              stepType = "approval";
            } else if (substep.id === 2) {
              stepKey = "mint";
              stepType = "transaction";
            }

            return {
              ...substep,
              completed: isStepCompleted(stepType, stepKey),
            };
          }),
        },
      };
    } else {
      return {
        ...steps,
        1: {
          ...steps[1],
          substeps: steps[1].substeps.map((substep) => {
            const stepKey =
              substep.id === 1
                ? "yesToken"
                : substep.id === 2
                  ? "noToken"
                  : "merge";

            const stepType = substep.id === 3 ? "transaction" : "approval";

            return {
              ...substep,
              completed: isStepCompleted(stepType, stepKey),
            };
          }),
        },
      };
    }
  };

  // Approval preference state
  const [useUnlimitedApproval, setUseUnlimitedApproval] = useState(false);

  // Add this helper function
  const markSubstepCompleted = (step, substep) => {
    console.log(`Marking substep ${step}-${substep} as completed`);
    setCompletedSubsteps((prev) => new Set([...prev, `${step}-${substep}`]));
  };

  // Add debug logging helper
  const logDebug = (data) => {
    console.log("=== CollateralModal Debug ===", {
      ...data,
      currentState: {
        approvalStates,
        completedSubsteps: Array.from(completedSubsteps),
      },
    });
  };

  // Splits collateral into YES/NO tokens ("add") or merges them back
  // ("remove"). The transactions themselves are in utils/collateralActions.
  const handleCollateralAction = async (tokenType, amount) => {
    // A new attempt starts clean: no error from the previous one
    setLocalError(null);
    // Check if wallet is properly connected before proceeding
    if (!isConnected || !account || !walletClient || !publicClient) {
      setLocalError("Please connect your wallet first");
      return;
    }
    if (requiredChain.isChainUnknown) {
      setLocalError('Market details are still loading. Try again in a moment.');
      return;
    }
    if (requiredChain.isWrongChain) {
      setLocalError(`This market is on ${requiredChain.requiredChainName}. Switch your wallet to it to continue.`);
      return;
    }

    try {
      // Reset states at the start
      setCompletedSubsteps(new Set());
      setApprovalStates((prev) => ({
        ...prev,
        [tokenType]: { baseToken: false, yesToken: false, noToken: false },
      }));
      const markApproved = (token) => setApprovalStates((prev) => ({
        ...prev,
        [tokenType]: { ...prev[tokenType], [token]: true },
      }));

      const baseTokensConfig = config?.BASE_TOKENS_CONFIG || BASE_TOKENS_CONFIG;
      const baseToken = tokenType === "currency" ? baseTokensConfig.currency : baseTokensConfig.company;
      const isSafe = isSafeConnection(walletClient);
      const common = {
        publicClient,
        walletClient,
        account,
        router: config?.FUTARCHY_ROUTER_ADDRESS || FUTARCHY_ROUTER_ADDRESS,
        proposal: config?.MARKET_ADDRESS || MARKET_ADDRESS,
        collateralToken: baseToken.address,
        amount: ethers.utils.parseUnits(amount.toString(), baseToken.decimals ?? 18).toString(),
        useUnlimitedApproval,
        isSafe,
        // A Safe queues the transaction. Either wait for it to execute, or
        // (the default) tell the user it was sent and close.
        waitForSafeExecution: useBlockExplorer,
        batch,
      };
      updateDebugInfo({
        status: isSafe ? 'Safe Wallet Detected' : 'Standard Wallet Detected',
        message: `Wallet Type: ${walletClient?.connector?.name || 'Unknown'}`,
        isSafe,
        useBlockExplorer,
      });

      if (action === "add") {
        setLocalProcessingStep("baseTokenApproval");
        setCurrentSubstep({ step: 1, substep: 1 });

        await splitCollateral({
          ...common,
          symbol: baseToken.symbol,
          onStep: (step) => {
            if (step === 'batch') {
              setLocalProcessingStep("batch");
            } else if (step === 'approval') {
              // Step by step, also after a wallet declined the batch
              setLocalProcessingStep("baseTokenApproval");
            } else if (step === 'approved') {
              // Also when the allowance was already enough
              markSubstepCompleted(1, 0);
              markApproved('baseToken');
            } else if (step === 'split') {
              setLocalProcessingStep("mint");
              setCurrentSubstep({ step: 1, substep: 2 });
            }
          },
        });

        markSubstepCompleted(1, 1);
        setTransactionStates((prev) => ({ ...prev, mint: true }));
        setLocalProcessingStep("completed");
        setCurrentSubstep({ step: 1, substep: 3 });
      } else if (action === "remove") {
        setLocalProcessingStep("yesApproval");
        setCurrentSubstep({ step: 1, substep: 1 });

        const positions = tokenType === "currency"
          ? config?.MERGE_CONFIG?.currencyPositions
          : config?.MERGE_CONFIG?.companyPositions;
        const yesToken = positions?.yes?.wrap?.wrappedCollateralTokenAddress;
        const noToken = positions?.no?.wrap?.wrappedCollateralTokenAddress;
        if (!yesToken || !noToken) {
          throw new Error(`Token addresses not found in config for ${tokenType}. YES: ${yesToken}, NO: ${noToken}`);
        }

        await mergeCollateral({
          ...common,
          yesToken,
          noToken,
          onStep: (step) => {
            if (step === 'batch') {
              setLocalProcessingStep("batch");
            } else if (step === 'yesApproval') {
              // Step by step, also after a wallet declined the batch
              setLocalProcessingStep("yesApproval");
            } else if (step === 'yesApproved') {
              markSubstepCompleted(1, 0);
              markApproved('yesToken');
            } else if (step === 'noApproval') {
              setLocalProcessingStep("noApproval");
              setCurrentSubstep({ step: 1, substep: 2 });
            } else if (step === 'noApproved') {
              markSubstepCompleted(1, 1);
              markApproved('noToken');
            } else if (step === 'merge') {
              setLocalProcessingStep("merge");
              setCurrentSubstep({ step: 1, substep: 3 });
            }
          },
        });

        markSubstepCompleted(1, 2);
        setTransactionStates((prev) => ({ ...prev, merge: true }));
        setLocalProcessingStep("completed");
        setCurrentSubstep({ step: 1, substep: 4 });
      }

      logDebug({
        event: "Action completed",
        tokenType,
        action,
        completedSteps: Array.from(completedSubsteps),
      });

    } catch (error) {
      // Not a failure: the transaction is queued in the user's Safe
      if (isSafeTransactionSent(error)) {
        onSafeTransaction?.(); // Trigger toast
        handleClose(); // Auto-close for Safe
        return;
      }

      console.error("Collateral action failed:", error);
      // "Transaction cancelled" for a declined signature, otherwise one short line
      setLocalError(describeTxError(error, "Unknown error occurred."));
      setLocalProcessingStep(undefined);
    }
  };

  // Add a new helper to wrap the action button click to catch unhandled errors
  const onHandleActionButtonClick = async (e) => {
    // Prevent event propagation to stop any external handlers
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }

    try {
      // Always use internal handleCollateralAction for wagmi-enhanced functionality (like ConfirmSwapModal)
      await handleCollateralAction(selectedTokenType, amount);
    } catch (error) {
      console.error("Error in action button click:", error);
      setLocalError(describeTxError(error, "Unknown error occurred."));
      setLocalProcessingStep(undefined);
    }
  };

  const selectedSymbol = selectedTokenType === "currency" ? getCurrencySymbol() : getCompanySymbol();
  const isDone = localProcessingStep === "completed";
  const isBusy = Boolean(localProcessingStep) && !isDone;

  // The substep the wallet is on; in a batch every substep is in the one transaction
  const activeSubstep = action === "add"
    ? { baseTokenApproval: 1, mint: 2 }[localProcessingStep]
    : { yesApproval: 1, noApproval: 2, merge: 3 }[localProcessingStep];
  const txSteps = Object.entries(getUpdatedSteps() || {}).map(([n, data]) => ({
    key: n,
    title: localProcessingStep === "batch" ? `${data.title} in one transaction` : data.title,
    state: isDone ? "done" : "active",
    substeps: data.substeps.map((s) => ({
      key: s.id,
      text: s.text,
      state: isDone || s.completed ? "done"
        : localProcessingStep === "batch" || activeSubstep === s.id ? "active" : "waiting",
    })),
  }));

  const nativeBalanceText = formatBalance(
    typeof nativeBalance === "string" && nativeBalance.length > 0 && !isNaN(nativeBalance)
      ? ethers.utils.formatUnits(nativeBalance, 18) // nativeBalance is in wei
      : nativeBalance || "0",
    getNativeTokenSymbol()
  );
  const buyHref = `https://swap.cow.fi/#/${config?.chainId || 100}/swap/_/${selectedTokenType === "company"
    ? config?.BASE_TOKENS_CONFIG?.company?.address
    : config?.BASE_TOKENS_CONFIG?.currency?.address}`;

  let mainButton;
  if (isDone) {
    mainButton = <Button variant="neutral" block onClick={handleClose}>Close</Button>;
  } else if (isBusy) {
    mainButton = (
      <Button variant="primary" block disabled>
        <span aria-hidden className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent motion-reduce:animate-none" />
        Waiting for the wallet
      </Button>
    );
  } else if (requiredChain.isWrongChain) {
    // Split/merge calls go to this market's contracts, which only exist on its chain
    mainButton = (
      <Button variant="primary" block onClick={requiredChain.switchToRequiredChain} disabled={requiredChain.isSwitching}>
        {requiredChain.isSwitching ? "Switching network…" : `Switch to ${requiredChain.requiredChainName}`}
      </Button>
    );
  } else {
    mainButton = (
      <Button variant="primary" block onClick={onHandleActionButtonClick} disabled={!isAmountValid()}>
        {action === "add" ? "Split" : "Merge"} {selectedSymbol}
      </Button>
    );
  }

  return (
    <Sheet open onClose={handleClose} title={title} description={DESCRIPTION[action]}>
      {!localProcessingStep ? (
        <div className="grid gap-4">
          {configLoading ? (
            <span aria-label="Loading tokens" className="block h-10 animate-pulse rounded-full bg-surface-2" />
          ) : (
            <Segmented
              block
              label="Token"
              value={selectedTokenType}
              onChange={handleTokenToggle}
              options={[
                { value: "currency", label: getCurrencySymbol() },
                { value: "company", label: getCompanySymbol() },
              ]}
            />
          )}

          <div className="grid gap-2">
            <label htmlFor="collateral-amount" className="text-caption text-fg-2">Amount</label>
            <div className="flex h-12 items-center gap-2 rounded-card bg-surface-2 pr-2 pl-4 shadow-[inset_0_0_0_1px_var(--input-border)] focus-within:shadow-[inset_0_0_0_2px_var(--focus)]">
              <input
                id="collateral-amount"
                type="text"
                inputMode="decimal"
                autoComplete="off"
                value={amount}
                onChange={handleAmountChange}
                placeholder="0.00"
                className="h-full w-0 min-w-0 flex-1 bg-transparent font-mono text-body outline-none"
              />
              <span className="text-caption text-fg-2">{selectedSymbol}</span>
              <button type="button" onClick={handleMaxClick} className="h-8 cursor-pointer rounded-full bg-surface px-3 text-caption hover:bg-surface-3">
                Max
              </button>
            </div>
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-caption text-fg-2">
              <span>
                {action === "add" ? "In wallet" : "Pairs to merge"}{" "}
                {configLoading ? (
                  <span aria-label="Loading" className="inline-block h-3 w-16 animate-pulse rounded-sm bg-surface-3 align-middle" />
                ) : (
                  <b className="font-mono font-normal text-fg tabular-nums">{formatBalance(getAvailableBalance().toString(), selectedSymbol)}</b>
                )}
                {action === "add" && !configLoading && (
                  <a href={buyHref} target="_blank" rel="noopener noreferrer" className="ml-3 inline-flex items-center gap-1 text-link no-underline hover:underline">
                    Buy {selectedSymbol}
                    <Icon name="external-link" size={12} />
                  </a>
                )}
              </span>
              <span>
                For gas <b className="font-mono font-normal text-fg tabular-nums">{nativeBalanceText}</b>
              </span>
            </div>
          </div>

          <label className="flex cursor-pointer items-start gap-3">
            <input
              type="checkbox"
              checked={useUnlimitedApproval}
              onChange={(e) => setUseUnlimitedApproval(e.target.checked)}
              className="mt-0.5 size-4 shrink-0"
            />
            <span>
              <span className="block text-ui font-medium">Unlimited approval</span>
              <span className="block text-caption text-fg-2">Approve the maximum so later splits and merges skip this step. Off, only this amount is approved.</span>
            </span>
          </label>
        </div>
      ) : (
        <TxSteps steps={txSteps} className="rounded-row bg-surface-2 p-4" />
      )}

      <div className="mt-4 grid gap-3 empty:hidden">
        {isDone && (
          <Notice tone="pos" title={action === "add" ? "Collateral split" : "Collateral merged"}>
            {action === "add" ? `Your YES and NO ${selectedSymbol} tokens are in your wallet.` : `Your ${selectedSymbol} is back in your wallet.`}
          </Notice>
        )}
        {requiredChain.isWrongChain && !localProcessingStep && (
          <Notice tone="neg">
            This market is on {requiredChain.requiredChainName}, but your wallet is on {requiredChain.walletChainName || "another network"}.
          </Notice>
        )}
        {/* Errors sit right above the button so they are on screen when it is pressed */}
        {(error || localError) && (
          <div ref={errorRef}>
            <Notice tone="neg" className="max-h-32 overflow-y-auto">{error || localError}</Notice>
          </div>
        )}
      </div>

      <div className="mt-6">{mainButton}</div>

      {/* Debug Info */}
      {DEBUG_MODE && debugInfo && (
        <div className="mt-4 p-3 bg-gray-100 dark:bg-gray-800 rounded-lg text-xs font-mono border border-gray-200 dark:border-gray-700">
          <div className="font-bold mb-2 text-gray-700 dark:text-gray-300 border-b border-gray-200 dark:border-gray-700 pb-1">
            Safe Transaction Tracker
          </div>

          <div className="space-y-1">
            <div className="flex justify-between">
              <span className="font-semibold text-gray-500">Status:</span>
              <span className="text-blue-600 dark:text-blue-400 font-bold">{debugInfo.status}</span>
            </div>

            <div className="text-gray-600 dark:text-gray-400">
              {debugInfo.message}
            </div>

            {debugInfo.safeTxHash && (
              <div className="mt-2 pt-2 border-t border-gray-200 dark:border-gray-700">
                <div className="font-semibold text-gray-500 mb-1">Safe Tx Hash:</div>
                <a
                  href={`https://app.safe.global/transactions/tx?safe=gno:${connectedWalletAddress}&id=${debugInfo.safeTxHash}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-blue-500 hover:underline break-all block"
                >
                  {debugInfo.safeTxHash} ↗
                </a>
              </div>
            )}

            {debugInfo.txHash && (
              <div className="mt-2 pt-2 border-t border-gray-200 dark:border-gray-700">
                <div className="font-semibold text-gray-500 mb-1">On-Chain Tx Hash:</div>
                <a
                  href={`https://gnosisscan.io/tx/${debugInfo.txHash}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-green-500 hover:underline break-all block"
                >
                  {debugInfo.txHash} ↗
                </a>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Config Debug Info */}
      {DEBUG_MODE && <>
      <div className="mt-4 p-3 bg-gray-100 dark:bg-gray-800 rounded-lg text-xs font-mono border border-gray-200 dark:border-gray-700">
        <div className="font-bold mb-2 text-gray-700 dark:text-gray-300 border-b border-gray-200 dark:border-gray-700 pb-1">
          Config Debug
        </div>
        <div className="space-y-1 text-gray-600 dark:text-gray-400">
          <div>Loading: {configLoading ? 'Yes' : 'No'}</div>
          <div>Config Present: {config ? 'Yes' : 'No'}</div>
          <div>Proposal ID: {proposalId}</div>
          <div>Merge Config: {config?.MERGE_CONFIG ? 'Present' : 'Missing'}</div>
          <div>Router: {config?.FUTARCHY_ROUTER_ADDRESS}</div>
        </div>
      </div>
      <SafeDetector />
      </>}
    </Sheet>
  );
};

CollateralModal.propTypes = {
  title: PropTypes.string.isRequired,
  handleClose: PropTypes.func.isRequired,
  connectedWalletAddress: PropTypes.string,
  tokenConfig: PropTypes.object.isRequired,
  balances: PropTypes.object.isRequired,
  processingStep: PropTypes.oneOf([
    "baseTokenApproval",
    "mint",
    "completed",
    "yesApproval",
    "noApproval",
    "merge",
    null,
  ]),
  currentSubstep: PropTypes.shape({
    step: PropTypes.number,
    substep: PropTypes.number,
  }),
  isProcessing: PropTypes.bool,
  action: PropTypes.oneOf(["add", "remove"]),
  error: PropTypes.string,
  proposalId: PropTypes.string.isRequired,
  config: PropTypes.object, // Add config prop
  configLoading: PropTypes.bool, // Add configLoading prop
};

export default CollateralModal;
