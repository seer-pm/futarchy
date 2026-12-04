import React, { useState, useEffect, useMemo } from "react";
import PropTypes from "prop-types";
import { motion, AnimatePresence } from "framer-motion";
import { Button, DetailList, Notice, Sheet } from "@seer-pm/ui-kit";
import TxSteps from "../TxSteps";
import { formatBalance } from "../../../../utils/formatters";
import { ethers } from "ethers";
import { usePublicClient, useWalletClient, useAccount } from "wagmi";
import {
  FUTARCHY_ROUTER_ADDRESS,
  MARKET_ADDRESS
} from "../constants/contracts";
import FutarchyCartridge from "futarchy-sdk/executors/FutarchyCartridge";
import { useSafeDetection } from "../../../../hooks/useSafeDetection";
import { useRequiredChain } from "../../../../hooks/useChainValidation";
import { DEBUG_MODE } from "../../../../config/featureFlags";
import { waitForSafeTxReceipt } from "../../../../utils/waitForSafeTxReceipt";
import { useSafeConnection } from "../../../../hooks/useSafeConnection";
import { approvalAmountFor } from "../../../../utils/approvalAmount";
import { getRedeemSide, describeRedeemError } from "../../../../utils/redeemPlan";

// Define redemption steps - will be customized based on winning outcome
// Note: Collateral1 = Company, Collateral2 = Currency in redeemProposal function
export const getRedemptionSteps = (winningTokens) => ({
  1: {
    title: "Redeeming winning tokens",
    substeps: [
      { id: 1, text: `Approve ${winningTokens?.companySymbol || 'company'} tokens`, completed: false },
      { id: 2, text: `Approve ${winningTokens?.currencySymbol || 'currency'} tokens`, completed: false },
      { id: 3, text: "Redeem", completed: false },
    ],
  },
});

// Collapsible component to show transaction parameters
const TransactionParamsCollapse = ({ params, isWinningOutcomeYes }) => {
  const [isOpen, setIsOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  // Check if debugMode is enabled in URL
  const isDebugMode = DEBUG_MODE && typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('debugMode') === 'true';

  if (!params || !isDebugMode) return null;

  const borderColor = isWinningOutcomeYes
    ? "border-futarchyBlue7"
    : "border-futarchyGold9";
  const bgColor = isWinningOutcomeYes
    ? "bg-futarchyBlue3/30 dark:bg-futarchyBlue6/10"
    : "bg-futarchyGold3/30 dark:bg-futarchyGold6/10";
  const textColor = isWinningOutcomeYes
    ? "text-futarchyBlue11 dark:text-futarchyBlue6"
    : "text-futarchyGold11 dark:text-futarchyGold6";

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(params, null, 2));
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      console.error('Failed to copy:', err);
    }
  };

  return (
    <div className={`ml-6 mt-1 border ${borderColor} ${bgColor} rounded-md overflow-hidden`}>
      <button
        onClick={() => setIsOpen(!isOpen)}
        className={`w-full px-3 py-2 flex items-center justify-between ${textColor} hover:opacity-80 transition-opacity`}
      >
        <div className="flex items-center gap-2">
          <svg className="w-3 h-3" viewBox="0 0 24 24" fill="currentColor">
            <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z" />
          </svg>
          <span className="text-xs font-medium">MetaMask Parameters</span>
        </div>
        <svg
          className={`w-4 h-4 transition-transform ${isOpen ? 'rotate-180' : ''}`}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
        >
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </button>

      <AnimatePresence>
        {isOpen && (
          <motion.div
            initial={{ height: 0 }}
            animate={{ height: "auto" }}
            exit={{ height: 0 }}
            transition={{ duration: 0.2 }}
            className="overflow-hidden"
          >
            <div className="px-3 py-2 bg-white dark:bg-futarchyDarkGray4 border-t border-futarchyGray6 dark:border-futarchyGray11/50">
              <div className="flex items-start justify-between gap-2 mb-2">
                <p className="text-xs text-futarchyGray11 dark:text-futarchyGray112">
                  Transaction data that will be sent to MetaMask:
                </p>
                <button
                  onClick={handleCopy}
                  className={`flex items-center gap-1 px-2 py-1 rounded text-xs font-medium transition-colors ${copied
                    ? "bg-futarchyGreen3 text-futarchyGreen11"
                    : "bg-futarchyGray4 dark:bg-futarchyGray11 text-futarchyGray12 dark:text-futarchyGray3 hover:bg-futarchyGray5 dark:hover:bg-futarchyGray10"
                    }`}
                >
                  {copied ? (
                    <>
                      <svg className="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                      </svg>
                      Copied!
                    </>
                  ) : (
                    <>
                      <svg className="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
                      </svg>
                      Copy
                    </>
                  )}
                </button>
              </div>
              <pre className="text-xs text-futarchyGray12 dark:text-futarchyGray3 overflow-x-auto whitespace-pre-wrap break-all font-mono p-2 bg-futarchyGray3 dark:bg-futarchyDarkGray3 rounded-sm">
                {JSON.stringify(params, null, 2)}
              </pre>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};

const RedemptionModal = ({
  title,
  handleClose,
  connectedWalletAddress,
  config,
  winningTokens,
  processingStep,
  isProcessing = false,
  error,

  useBlockExplorer = false,
  onSafeTransaction,
}) => {
  const { address: account, isConnected, chainId } = useAccount();
  const { data: walletClient } = useWalletClient();
  const publicClient = usePublicClient();
  const { isSafe, isLoading: isSafeLoading, safeInfo } = useSafeDetection();
  const requiredChain = useRequiredChain(config?.chainId);
  const isSafeConnection = useSafeConnection();

  const [debugInfo, setDebugInfo] = useState(null);

  // Helper to update debug info
  const updateDebugInfo = (info) => {
    setDebugInfo(prev => ({ ...prev, ...info }));
  };
  // Approval preference state
  const [useUnlimitedApproval, setUseUnlimitedApproval] = useState(false);

  // Update state management to match ConfirmSwapModal pattern
  const [currentSubstep, setCurrentSubstep] = useState({ step: 1, substep: 1 });
  const [completedSubsteps, setCompletedSubsteps] = useState({
    1: { completed: false, substeps: {} }
  });
  const [localProcessingStep, setLocalProcessingStep] = useState(undefined);
  const [localError, setLocalError] = useState(null);
  const [localIsProcessing, setLocalIsProcessing] = useState(false);

  // Determine if winning outcome is YES
  const isWinningOutcomeYes = getRedeemSide(config?.marketInfo?.finalOutcome) === 'yes';

  // Calculate transaction parameters for each substep
  const transactionParams = useMemo(() => {
    if (!config || !winningTokens) return null;

    const routerAddress = config?.FUTARCHY_ROUTER_ADDRESS;
    const marketAddress = config?.MARKET_ADDRESS;

    if (!routerAddress || !marketAddress) return null;

    try {
      const currencyAmountInWei = ethers.utils.parseUnits(winningTokens.currencyAmount.toString(), 18);
      const companyAmountInWei = ethers.utils.parseUnits(winningTokens.companyAmount.toString(), 18);

      return {
        // Substep 1: Approve Company Tokens (Collateral1)
        1: {
          function: "approve",
          contract: winningTokens.companyTokenAddress,
          contractName: `${winningTokens.companySymbol} Token Contract`,
          parameters: {
            spender: routerAddress,
            amount: approvalAmountFor(companyAmountInWei, useUnlimitedApproval).toString()
          },
          humanReadable: {
            spender: `Futarchy Router (${routerAddress})`,
            amount: useUnlimitedApproval ? "Unlimited" : `${winningTokens.companyAmount} ${winningTokens.companySymbol}`,
            purpose: `Allow router to spend your ${winningTokens.companySymbol} tokens`
          }
        },
        // Substep 2: Approve Currency Tokens (Collateral2)
        2: {
          function: "approve",
          contract: winningTokens.currencyTokenAddress,
          contractName: `${winningTokens.currencySymbol} Token Contract`,
          parameters: {
            spender: routerAddress,
            amount: approvalAmountFor(currencyAmountInWei, useUnlimitedApproval).toString()
          },
          humanReadable: {
            spender: `Futarchy Router (${routerAddress})`,
            amount: useUnlimitedApproval ? "Unlimited" : `${winningTokens.currencyAmount} ${winningTokens.currencySymbol}`,
            purpose: `Allow router to spend your ${winningTokens.currencySymbol} tokens`
          }
        },
        // Substep 3: Execute Redemption
        3: {
          function: "redeemProposal",
          contract: routerAddress,
          contractName: "Futarchy Router",
          parameters: {
            proposal: marketAddress,
            collateral1Amount_company: companyAmountInWei.toString(),
            collateral2Amount_currency: currencyAmountInWei.toString()
          },
          humanReadable: {
            proposal: `Market Address (${marketAddress})`,
            collateral1Amount_company: `${winningTokens.companyAmount} ${winningTokens.companySymbol}`,
            collateral2Amount_currency: `${winningTokens.currencyAmount} ${winningTokens.currencySymbol}`,
            purpose: "Redeem your winning outcome tokens for underlying collateral"
          }
        }
      };
    } catch (error) {
      console.error('Error calculating transaction parameters:', error);
      return null;
    }
  }, [config, winningTokens, useUnlimitedApproval]);

  // Update markSubstepCompleted to match ConfirmSwapModal pattern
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

  const handleRedemption = async () => {
    if (!isConnected || !account || !walletClient) {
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
      console.log('[RedemptionModal] Starting redemption with:', {
        connectedAccount: account,
        walletType: walletClient?.connector?.name,
        isConnected,
        winningTokens
      });

      // Reset state and start processing
      setCompletedSubsteps({
        1: { completed: false, substeps: {} }
      });
      setLocalIsProcessing(true);
      setLocalProcessingStep("processing");
      setCurrentSubstep({ step: 1, substep: 1 });
      setLocalError(null);

      const routerAddress = config?.FUTARCHY_ROUTER_ADDRESS || FUTARCHY_ROUTER_ADDRESS;
      const marketAddress = config?.MARKET_ADDRESS || MARKET_ADDRESS;

      if (!routerAddress || !marketAddress) {
        throw new Error("Missing router or market address from config");
      }

      // Initialize Cartridge
      const cartridge = new FutarchyCartridge(routerAddress, { isSafeConnection });

      // Execute completeRedeemOutcomes
      const iterator = cartridge.completeRedeemOutcomes({
        proposal: marketAddress,
        token1Address: winningTokens.companyTokenAddress,
        token2Address: winningTokens.currencyTokenAddress,
        amount1: winningTokens.companyAmount.toString(),
        amount2: winningTokens.currencyAmount.toString(),
        exactApproval: !useUnlimitedApproval,
        useBlockExplorer
      }, { publicClient, walletClient, account });

      for await (const status of iterator) {
        console.log('[RedemptionModal] SDK Status:', status);

        // SDK failures come back as { status: 'error', message, error } with no step
        if (status.status === 'error') {
          throw new Error(status.error || status.message);
        }
        const step = status.step || '';
        const message = status.message || '';

        // Update debug info from SDK status
        if (status.txHash) {
          updateDebugInfo({
            status: 'Transaction Sent',
            message: status.message,
            txHash: status.txHash
          });
        } else {
          updateDebugInfo({
            status: 'Processing',
            message: status.message
          });
        }

        // Map SDK steps to UI steps
        if (step.includes('approving_token1')) {
          setCurrentSubstep({ step: 1, substep: 1 });
          if (step === 'token1_approved' || message.includes('Token 1 approved') || message.includes('Token 1 already approved')) {
            markSubstepCompleted(1, 1);
          }
        } else if (step.includes('approving_token2')) {
          // If token 1 was skipped or done quickly, ensure it's marked
          markSubstepCompleted(1, 1);
          setCurrentSubstep({ step: 1, substep: 2 });
          if (step === 'token2_approved' || message.includes('Token 2 approved') || message.includes('Token 2 already approved')) {
            markSubstepCompleted(1, 2);
          }
        } else if (step.includes('redeem')) {
          markSubstepCompleted(1, 1);
          markSubstepCompleted(1, 2);
          setCurrentSubstep({ step: 1, substep: 3 });
          if (step === 'complete') {
            markSubstepCompleted(1, 3);
            setCompletedSubsteps(prev => ({ ...prev, 1: { ...prev[1], completed: true } }));
          }
        } else if (step === 'complete') {
          setLocalProcessingStep("completed");
          setLocalIsProcessing(false);
        }
      }

    } catch (error) {
      console.error('Redemption failed:', error);
      setLocalError(describeRedeemError(error));
      setLocalProcessingStep(undefined);
      setLocalIsProcessing(false);
      setCurrentSubstep({ step: 1, substep: 1 });
      setCompletedSubsteps({
        1: { completed: false, substeps: {} }
      });
    }
  };

  const getUpdatedSteps = () => {
    const steps = getRedemptionSteps(winningTokens);
    return {
      ...steps,
      1: {
        ...steps[1],
        substeps: steps[1].substeps.map((substep) => ({
          ...substep,
          completed: completedSubsteps[1]?.substeps[substep.id] || localProcessingStep === "completed",
        })),
      },
    };
  };

  const isDone = localProcessingStep === "completed";
  const isBusy = localIsProcessing && !isDone;
  const side = getRedeemSide(config?.marketInfo?.finalOutcome);
  const outcomeWord = side === "yes" ? "Pass" : side === "no" ? "Fail" : config?.marketInfo?.finalOutcome || "Unknown";

  const txSteps = Object.entries(getUpdatedSteps() || {}).map(([n, data]) => ({
    key: n,
    title: data.title,
    state: isDone ? "done" : "active",
    substeps: data.substeps.map((s) => ({
      key: s.id,
      text: s.text,
      state: s.completed ? "done" : localIsProcessing && Number(currentSubstep.substep) === s.id ? "active" : "waiting",
    })),
  }));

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
    // Redemption goes through this market's router, which only exists on its chain
    mainButton = (
      <Button variant="primary" block onClick={requiredChain.switchToRequiredChain} disabled={requiredChain.isSwitching}>
        {requiredChain.isSwitching ? "Switching network…" : `Switch to ${requiredChain.requiredChainName}`}
      </Button>
    );
  } else {
    mainButton = <Button variant="primary" block onClick={handleRedemption}>Redeem</Button>;
  }

  return (
    <Sheet
      open
      onClose={handleClose}
      // A redemption the wallet is working on finishes before the sheet closes
      dismissible={!isBusy}
      title={title}
      description={`The market resolved ${outcomeWord.toLowerCase()}: its tokens turn back into the collateral they were split from, one for one.`}
    >
      {!localProcessingStep ? (
        <div className="grid gap-4">
          <DetailList
            rows={[
              {
                key: "outcome",
                label: "Winning outcome",
                value: <span className={side === "yes" ? "text-pass" : side === "no" ? "text-fail" : undefined}>{outcomeWord}</span>,
              },
              { key: "currency", label: "Currency tokens", value: formatBalance(winningTokens?.currencyAmount || "0", winningTokens?.currencySymbol || "CURRENCY") },
              { key: "company", label: "Company tokens", value: formatBalance(winningTokens?.companyAmount || "0", winningTokens?.companySymbol || "COMPANY") },
            ]}
          />
          <label className="flex cursor-pointer items-start gap-3 border-t border-line pt-4">
            <input
              type="checkbox"
              checked={useUnlimitedApproval}
              onChange={(e) => setUseUnlimitedApproval(e.target.checked)}
              className="mt-0.5 size-4 shrink-0"
            />
            <span>
              <span className="block text-ui font-medium">Unlimited approval</span>
              <span className="block text-caption text-fg-2">Approve the maximum instead of the amount to redeem.</span>
            </span>
          </label>
        </div>
      ) : (
        <div className="grid gap-3">
          <TxSteps steps={txSteps} className="rounded-row bg-surface-2 p-4" />
          {/* Debug only (DEBUG_MODE and ?debugMode=true): the call behind each substep */}
          {Object.entries(transactionParams || {}).map(([id, params]) => (
            <TransactionParamsCollapse key={id} params={params} isWinningOutcomeYes={isWinningOutcomeYes} />
          ))}
        </div>
      )}

      <div className="mt-4 grid gap-3 empty:hidden">
        {isDone && (
          <Notice tone="pos" title="Redeemed">
            The collateral is back in your wallet.
          </Notice>
        )}
        {requiredChain.isWrongChain && !localIsProcessing && !isDone && (
          <Notice tone="neg">
            This market is on {requiredChain.requiredChainName}, but your wallet is on {requiredChain.walletChainName || "another network"}.
          </Notice>
        )}
        {(error || localError) && <Notice tone="neg" className="max-h-32 overflow-y-auto">{error || localError}</Notice>}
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
    </Sheet>
  );
};

RedemptionModal.propTypes = {
  title: PropTypes.string.isRequired,
  handleClose: PropTypes.func.isRequired,
  connectedWalletAddress: PropTypes.string,
  config: PropTypes.object.isRequired,
  winningTokens: PropTypes.object.isRequired,
  processingStep: PropTypes.string,
  isProcessing: PropTypes.bool,
  error: PropTypes.string,
  useBlockExplorer: PropTypes.bool,
};

export default RedemptionModal; 
