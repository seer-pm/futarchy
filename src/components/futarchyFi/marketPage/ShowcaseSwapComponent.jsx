import React, { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import dynamic from 'next/dynamic';
import { STEPS_CONFIG } from './constants/swapSteps';
import { ethers } from 'ethers';
import { useMetaMask } from '../../../hooks/useMetaMask';
import {
  CONDITIONAL_TOKENS_ADDRESS,
  WRAPPER_SERVICE_ADDRESS,
  SUSHISWAP_V2_ROUTER,
  VAULT_RELAYER_ADDRESS,
  COW_SETTLEMENT_ADDRESS,
  FUTARCHY_ROUTER_ADDRESS,
  DEFAULT_BASE_CURRENCY_TOKEN_ADDRESS,
  DEFAULT_BASE_COMPANY_TOKEN_ADDRESS,
  REQUIRED_CHAIN_ID,
  CONDITIONAL_TOKENS_ABI,
  WRAPPER_SERVICE_ABI,
  SUSHISWAP_ROUTER_ABI,
  ERC20_ABI,
  SPLIT_CONFIG,
  DEFAULT_BASE_TOKENS_CONFIG,
  MERGE_CONFIG,
  YES_TOKEN_ADDRESS,
  NO_TOKEN_ADDRESS,
  COMPANY_YES_TOKEN,
  COMPANY_NO_TOKEN,
  ERC1155_ABI,
  MARKET_ADDRESS,
  WXDAI_ADDRESS
} from './constants/contracts';
import { formatBalance, formatPercentage } from '../../../utils/formatters';
import { useCurrency } from '../../../contexts/CurrencyContext';
import { formatTokenAmount, formatWith } from '../../../utils/precisionFormatter';
import { getUniswapV3QuoteWithPriceImpact, getPoolSqrtPrice, sqrtPriceX96ToPrice } from '../../../utils/uniswapSdk';
import { usePublicClient, useChainId } from 'wagmi';
import { describeQuoteError } from '../../../utils/txErrors';
import { executionPriceFor, exceedsAvailable } from '../../../utils/swapQuoteMath';
import { quoteSeerSwap } from '../../../utils/seerSwap';
import { formatUnits } from 'viem';
import { resolveMarketStatus } from '../../../utils/proposalLifecycle';
import { Button, ChainDot, Icon, Segmented, cn } from '@seer-pm/ui-kit';
import { formatPrice } from '../home/parts';

// Opens only from the native-swap action — load it on demand.

// Opens only on user action, and it is one of the heaviest components in
// the market bundle — load it on demand.
const ConfirmSwapModal = dynamic(() => import('./ConfirmSwapModal'), { ssr: false });


// Configuration for this showcase implementation
const SHOWCASE_CHECK_SELL_COLLATERAL = true;

// FEATURE FLAG: Use new Futarchy Quote Helper?
const USING_FUTARCHY_QUOTER = true;

// Add Futarchy Router ABI
const FUTARCHY_ROUTER_ABI = [
  {
    "inputs": [
      {
        "internalType": "contract FutarchyProposal",
        "name": "proposal",
        "type": "address"
      },
      {
        "internalType": "contract IERC20",
        "name": "collateralToken",
        "type": "address"
      },
      {
        "internalType": "uint256",
        "name": "amount",
        "type": "uint256"
      }
    ],
    "name": "splitPosition",
    "outputs": [],
    "stateMutability": "nonpayable",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "contract FutarchyProposal",
        "name": "proposal",
        "type": "address"
      },
      {
        "internalType": "contract IERC20",
        "name": "collateralToken",
        "type": "address"
      },
      {
        "internalType": "uint256",
        "name": "amount",
        "type": "uint256"
      }
    ],
    "name": "mergePositions",
    "outputs": [],
    "stateMutability": "nonpayable",
    "type": "function"
  }
];

/**
 * @param choose  { side: 'approved'|'reproved', at } from the page's Buy pass / Buy fail
 * @param onViewPositions  opens the Activity section's Positions tab, from a finished trade
 *   buttons: selects that side to buy; `at` makes a repeated click count again
 */
const ShowcaseSwapComponent = ({ config, positions, prices, walletBalances, isLoadingBalances, account, isConnected, onConnectWallet, proposalId, marketHasClosed, refetchBalances, choose = null, onViewPositions }) => {
  // Helper functions for dynamic token symbols
  const getCurrencySymbol = () => config?.BASE_TOKENS_CONFIG?.currency?.symbol || DEFAULT_BASE_TOKENS_CONFIG?.currency?.symbol || 'CURRENCY';
  const getCompanySymbol = () => config?.BASE_TOKENS_CONFIG?.company?.symbol || DEFAULT_BASE_TOKENS_CONFIG?.company?.symbol || 'COMPANY';

  // Feature flag for redirecting to CoW Swap instead of native conversion
  const [redirectToCOW, setRedirectToCOW] = useState(false); // Default false for now

  const [amount, setAmount] = useState('1');
  const [amountRawWei, setAmountRawWei] = useState(null); // Raw wei value to avoid precision loss
  const [selectedOutcome, setSelectedOutcome] = useState('approved');
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const [selectedAction, setSelectedAction] = useState('Buy'); // 'Buy' or 'Sell'
  const { selectedCurrency } = useCurrency();
  const [isConfirmModalOpen, setIsConfirmModalOpen] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [currentStep, setCurrentStep] = useState(null);
  const [currentSubstep, setCurrentSubstep] = useState({ step: 1, substep: 0 });
  const [deactivateTimeout, setDeactivateTimeout] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const [connectionError, setConnectionError] = useState(null);
  const [error, setError] = useState(null);
  const [processingStep, setProcessingStep] = useState(null);
  // Use wallet balances passed from parent component
  const balances = walletBalances || {
    sdaiBalance: '0',
    wxdaiBalance: '0',
    nativeBalance: '0'
  };
  const [confirmModalData, setConfirmModalData] = useState(null);
  // Bumped when a trade may have moved the pool, so the preview is quoted
  // again at once rather than on the next change of the amount.
  const [quoteRefreshKey, setQuoteRefreshKey] = useState(0);

  // QuoterV2 live preview state
  const [quoterPreview, setQuoterPreview] = useState({
    isLoading: false,
    amountOut: null,
    currentPrice: null,
    executionPrice: null,
    error: null
  });
  // Id of the latest quote request; a response for an older one is dropped
  const quoteRequestIdRef = useRef(0);
  const [tradeAnywayAcknowledged, setTradeAnywayAcknowledged] = useState(false);
  const publicClient = usePublicClient();
  const walletChainId = useChainId();

  // Use the market's chain (from config/registry) for quoting, not the wallet's chain.
  // The wallet may be on Ethereum while viewing a Gnosis market.
  const chainId = config?.chainId || walletChainId;

  const {
    signer,
    provider,
    connect,
    checkAndSwitchChain,
    checkAndApproveToken
  } = useMetaMask();

  // Calculate percentages for the progress bar
  const approvalAmount = 298.7;
  const rejectionAmount = 201.3;
  const total = approvalAmount + rejectionAmount;
  const approvalPercentage = (approvalAmount / total) * 100;

  const outcomeOptions = {
    approved: {
      text: 'If Approved',
      bgColor: 'bg-futarchyTeal3',
      iconColor: 'text-futarchyTeal9',
      borderColor: 'border-futarchyTeal6'
    },
    reproved: {
      text: 'If Reproved',
      bgColor: 'bg-futarchyOrange3',
      iconColor: 'text-futarchyOrange9',
      borderColor: 'border-futarchyOrange6'
    }
  };

  useEffect(() => {
    if (!choose) return;
    setSelectedOutcome(choose.side);
    setSelectedAction('Buy');
  }, [choose]);

  // Handler for outcome selection (Event Occurs/Doesn't Occur)
  const handleOutcomeSelect = useCallback((outcome) => {
    setSelectedOutcome(outcome);
    setIsDropdownOpen(false);
    console.log('Outcome selected:', outcome === 'approved' ? 'Event Occurs Outcome' : 'Event Doesn\'t Occur Outcome');
  }, []);

  // Handler for amount input
  const handleAmountChange = useCallback((e) => {
    const newAmount = e.target.value;
    setAmount(newAmount);
    setAmountRawWei(null); // Clear raw wei when user types manually (was set by max click)
    setError(null); // Clear any errors when amount changes
    console.log('Amount input updated to:', `$${newAmount} USDC`);
  }, []);

  // Debounced QuoterV2/Swapr SDK preview - for Ethereum (chainId === 1) and Gnosis (chainId === 100)
  useEffect(() => {
    // Wait for the market config: before it loads chainId is the wallet's
    // (mainnet by default), which sent Gnosis markets to Uniswap lookups.
    if (!config?.chainId) return;

    // Only run on Ethereum mainnet or Gnosis Chain
    if (chainId !== 1 && chainId !== 100) {
      setQuoterPreview({ isLoading: false, amountOut: null, error: null });
      return;
    }

    // Validate amount
    if (!amount || parseFloat(amount) <= 0) {
      setQuoterPreview({ isLoading: false, amountOut: null, error: null });
      return;
    }

    // Set loading state immediately (only if we are going to fetch)
    setQuoterPreview(prev => ({ ...prev, isLoading: true }));

    let isActive = true;
    const requestId = ++quoteRequestIdRef.current;
    const isCurrent = () => isActive && requestId === quoteRequestIdRef.current;

    // Debounce: wait 500ms after user stops typing
    const timer = setTimeout(async () => {
      // Resolve tokens and provider outside try so catch can use them for fallback
      const baseTokenConfig = config?.BASE_TOKENS_CONFIG || DEFAULT_BASE_TOKENS_CONFIG;
      const mergeConfig = config?.MERGE_CONFIG || MERGE_CONFIG;

      let tokenIn, tokenOut;
      if (selectedAction === 'Buy') {
        // Buy: currency -> company
        tokenIn = selectedOutcome === 'approved'
          ? mergeConfig.currencyPositions.yes.wrap.wrappedCollateralTokenAddress
          : mergeConfig.currencyPositions.no.wrap.wrappedCollateralTokenAddress;
        tokenOut = selectedOutcome === 'approved'
          ? mergeConfig.companyPositions.yes.wrap.wrappedCollateralTokenAddress
          : mergeConfig.companyPositions.no.wrap.wrappedCollateralTokenAddress;
      } else {
        // Sell: company -> currency
        tokenIn = selectedOutcome === 'approved'
          ? mergeConfig.companyPositions.yes.wrap.wrappedCollateralTokenAddress
          : mergeConfig.companyPositions.no.wrap.wrappedCollateralTokenAddress;
        tokenOut = selectedOutcome === 'approved'
          ? mergeConfig.currencyPositions.yes.wrap.wrappedCollateralTokenAddress
          : mergeConfig.currencyPositions.no.wrap.wrappedCollateralTokenAddress;
      }

      try {
        console.log('[QUOTER SHOWCASE] Fetching quote for amount:', amount);

        // The swap executes through @seer-pm/sdk, so its quote supplies the
        // amounts; the pool quote below still supplies current price, price
        // after and impact. Both run in parallel.
        const seerQuote = (chainId === 1 || chainId === 100)
          ? quoteSeerSwap({
            chainId,
            account,
            tokenIn,
            tokenOut,
            amountInRaw: amountRawWei || undefined,
            amount,
            slippageBps: 50
          }).then((trade) => ({ trade }), (error) => ({ error }))
          : null;

        // Use best available RPC for the current chain
        const { getRpcProvider } = await import('../../../utils/rpcClient');
        const ethersProvider = getRpcProvider(chainId);

        let quoteResult, currentPrice, executionPrice;

        if (chainId === 100) {
          // Gnosis Chain Logic
          if (USING_FUTARCHY_QUOTER) {
            console.log('[QUOTER SHOWCASE] Using FutarchyQuoteHelper (New Logic)');
            const { getSwapQuote } = await import('../../../utils/FutarchyQuoteHelper');

            // Prepare params
            // 1. Proposal Address should be proposalId (if it's an address) or retrieved from config?
            // Usually proposalId IS the address. Let's verify. 
            // Looking at usage: const { config } = useContractConfig(proposalId);

            // 2. isYesPool -> Selected Outcome
            const isYesPool = selectedOutcome === 'approved';

            // 3. isInputCompanyToken -> 'Buy' means Currency->Company? 
            // If Buy: Input is Currency. Company is Output.
            // If Sell: Input is Company. Currency is Output.
            // Helper param: isInputCompanyToken
            const isInputCompanyToken = selectedAction === 'Sell';

            const quoteParams = {
              proposal: proposalId,
              amount: amount,
              isYesPool: isYesPool,
              isInputCompanyToken: isInputCompanyToken,
              slippagePercentage: 0.005 // 0.5% default slippage
            };

            try {
              const quote = await getSwapQuote(quoteParams, ethersProvider);
              if (quote?.partialFill) {
                // The pool stops at its price limit before taking the whole amount
                const partialError = new Error('Pool can only fill part of this amount');
                partialError.partialFill = true;
                throw partialError;
              }
              if (quote) {
                quoteResult = {
                  amountOut: quote.expectedReceive, // String already
                  amountOutFormatted: quote.expectedReceive,
                  minimumReceived: quote.minReceive,
                  priceAfter: quote.priceAfter,
                  currentPrice: quote.currentPoolPrice,
                  amountOutRaw: quote.raw.amountOut // PRESERVE RAW WEI VALUE
                };

                // Helper already handles inversion logic!
                currentPrice = parseFloat(quote.currentPoolPrice);
                executionPrice = parseFloat(quote.executionPrice);

                console.log('[QUOTER SHOWCASE] FutarchyQuoteHelper Result:', quote);
              } else {
                throw new Error('No quote returned');
              }
            } catch (err) {
              console.error('[QUOTER SHOWCASE] Helper failed, falling back to legacy?', err);
              throw err;
            }

          } else {
            // Legacy Gnosis Chain: Use direct Algebra Quoter
            console.log('[QUOTER SHOWCASE] Using direct Algebra Quoter for Gnosis Chain (Legacy)');
            const { getAlgebraQuoteWithSlippage } = await import('../../../utils/algebraQuoter');

            // Get pool address based on outcome
            const poolConfigYes = config?.POOL_CONFIG_YES || POOL_CONFIG_YES;
            const poolConfigNo = config?.POOL_CONFIG_NO || POOL_CONFIG_NO;
            const poolConfig = selectedOutcome === 'approved' ? poolConfigYes : poolConfigNo;
            const poolAddress = poolConfig?.address;

            if (!poolAddress) {
              throw new Error('Pool address not found for selected outcome');
            }

            // Build merge config from metadata for proper token classification
            const metadataMergeConfig = config?.metadata ? {
              companyPositions: {
                yes: { wrap: { wrappedCollateralTokenAddress: config.metadata.companyTokens?.yes?.wrappedCollateralTokenAddress } },
                no: { wrap: { wrappedCollateralTokenAddress: config.metadata.companyTokens?.no?.wrappedCollateralTokenAddress } }
              },
              currencyPositions: {
                yes: { wrap: { wrappedCollateralTokenAddress: config.metadata.currencyTokens?.yes?.wrappedCollateralTokenAddress } },
                no: { wrap: { wrappedCollateralTokenAddress: config.metadata.currencyTokens?.no?.wrappedCollateralTokenAddress } }
              }
            } : null;

            const metadataBaseTokenConfig = config?.metadata ? {
              currency: { address: config.metadata.currencyTokens?.base?.wrappedCollateralTokenAddress },
              company: { address: config.metadata.companyTokens?.base?.wrappedCollateralTokenAddress }
            } : null;

            quoteResult = await getAlgebraQuoteWithSlippage({
              tokenIn,
              tokenOut,
              amountIn: amount,
              poolAddress,
              provider: ethersProvider,
              slippageBps: 50, // 0.5% slippage
              mergeConfig: metadataMergeConfig,
              baseTokenConfig: metadataBaseTokenConfig
            });

            currentPrice = quoteResult.currentPrice;
            executionPrice = parseFloat(quoteResult.displayPrice || quoteResult.executionPrice);

            console.log('[QUOTER SHOWCASE] Algebra direct quote result:', quoteResult);
          }
        } else {
          // Ethereum mainnet: Use Uniswap QuoterV2
          console.log('[QUOTER SHOWCASE] Using Uniswap QuoterV2 for Ethereum');

          // Always fetch pool current price first (needed even if quote fails)
          let poolData;
          try {
            poolData = await getPoolSqrtPrice(tokenIn, tokenOut, 500, ethersProvider, 1);
            currentPrice = sqrtPriceX96ToPrice(poolData.sqrtPriceX96);
          } catch (poolErr) {
            console.warn('[QUOTER SHOWCASE] Could not get pool price:', poolErr.message);
          }

          quoteResult = await getUniswapV3QuoteWithPriceImpact({
            tokenIn,
            tokenOut,
            amountIn: amount,
            fee: 500,
            provider: ethersProvider,
            chainId: 1,
            slippageBps: 50
          });

          console.log('[QUOTER SHOWCASE] Quote result:', quoteResult);

          // If pool price wasn't fetched above (different fee tier), try with the quoter's fee tier
          if (!poolData && quoteResult.feeTier !== 500) {
            poolData = await getPoolSqrtPrice(tokenIn, tokenOut, quoteResult.feeTier, ethersProvider, 1);
            currentPrice = sqrtPriceX96ToPrice(poolData.sqrtPriceX96);
          }

          // Average price actually paid, already in currency per company
          executionPrice = executionPriceFor({
            amountIn: amount,
            amountOut: quoteResult.amountOutFormatted,
            isBuy: selectedAction === 'Buy'
          });
          // Pool spot price after the swap (token1/token0; inverted below)
          quoteResult.priceAfter = sqrtPriceX96ToPrice(quoteResult.sqrtPriceX96After);
        }

        // Determine if we need to invert based on action (Buy/Sell)
        // Goal: Always show prices as "currency per company"
        // Swapr SDK already returns displayPrice in the correct direction
        if (chainId === 1) {
          // Uniswap: Simplify using action
          const isBuy = selectedAction === 'Buy';

          // Pool prices from sqrtPriceX96 are ALWAYS token1/token0
          // For Buy: tokenIn=currency, tokenOut=company
          //   If tokenIn < tokenOut: token0=currency, token1=company → pool=company/currency → INVERT
          //   If tokenOut < tokenIn: token0=company, token1=currency → pool=currency/company → DON'T INVERT
          // For Sell: tokenIn=company, tokenOut=currency
          //   If tokenOut < tokenIn: token0=currency, token1=company → pool=company/currency → INVERT
          //   If tokenIn < tokenOut: token0=company, token1=currency → pool=currency/company → DON'T INVERT
          const shouldInvert = isBuy
            ? (tokenIn.toLowerCase() < tokenOut.toLowerCase())
            : (tokenOut.toLowerCase() < tokenIn.toLowerCase());

          if (shouldInvert) {
            currentPrice = 1 / currentPrice;
            quoteResult.priceAfter = 1 / quoteResult.priceAfter;
          }

          console.log('[QUOTER SHOWCASE] Uniswap Prices:', {
            action: selectedAction,
            tokenIn,
            tokenOut,
            currentPrice,
            executionPrice,
            shouldInvert,
            note: 'Simplified: Buy with tokenIn<tokenOut → invert, Sell with tokenOut<tokenIn → invert'
          });
        } else {
          // For Gnosis with FutarchyHelper, prices are already inverted correctly.
          // For Legacy Gnosis, they are also handled.
          // So we don't need to do anything here except log.
          console.log('[QUOTER SHOWCASE] Gnosis Quote Result:', {
            currentPrice,
            executionPrice,
            method: USING_FUTARCHY_QUOTER ? 'Helper' : 'Legacy'
          });
        }

        if (seerQuote) {
          const { trade, error: seerError } = await seerQuote;
          if (seerError) throw seerError;
          const amountOutFormatted = formatUnits(trade.amountOut, trade.tokenOut.decimals);
          quoteResult = {
            ...quoteResult,
            amountOut: amountOutFormatted,
            amountOutFormatted,
            amountOutRaw: trade.amountOut.toString(),
            minimumReceived: formatUnits(trade.minimumAmountOut(), trade.tokenOut.decimals),
            decimalsOut: trade.tokenOut.decimals,
            swapSpender: trade.approveAddress
          };
          executionPrice = executionPriceFor({ amountIn: amount, amountOut: amountOutFormatted, isBuy: selectedAction === 'Buy' });
        }

        if (isCurrent()) {
          const afterPrice = quoteResult.priceAfter ?? executionPrice;
          const priceImpactPct = Number.isFinite(Number(quoteResult.priceImpactPct ?? quoteResult.priceImpact))
            ? Math.abs(Number(quoteResult.priceImpactPct ?? quoteResult.priceImpact))
            : currentPrice && executionPrice
              ? Math.abs((currentPrice - executionPrice) / currentPrice) * 100
              : null;

          setQuoterPreview({
            isLoading: false,
            quotedAmountIn: amount,
            amountOut: quoteResult.amountOutFormatted || quoteResult.amountOut,
            currentPrice,
            executionPrice,
            priceImpact: quoteResult.priceImpact,
            priceImpactPct,
            slippage: quoteResult.slippage,
            priceAfter: afterPrice,
            minimumReceived: quoteResult.minimumReceived,
            amountOutRaw: quoteResult.amountOutRaw,
            decimalsOut: quoteResult.decimalsOut || 18,
            swapSpender: quoteResult.swapSpender,
            chainId: chainId,
            insufficientLiquidity: false,
            error: null
          });
        }
      } catch (error) {
        if (isCurrent()) {
          console.error('[QUOTER SHOWCASE] Error:', error);
          // A partial fill or a reverted simulation means the pool cannot take
          // this amount; RPC and other failures are reported as they are.
          const { kind, message } = error?.partialFill
            ? { kind: 'partial', message: 'Pool can only fill part of this amount' }
            : describeQuoteError(error);

          // Even when the quoter fails (e.g. no liquidity in sell direction),
          // try to show the current pool price so More Info still works
          let fallbackPrice = null;
          try {
            const { getRpcProvider } = await import('../../../utils/rpcClient');
            const ethersProvider = getRpcProvider(chainId);
            if (chainId === 1) {
              const poolData = await getPoolSqrtPrice(tokenIn, tokenOut, 500, ethersProvider, 1);
              fallbackPrice = sqrtPriceX96ToPrice(poolData.sqrtPriceX96);
              // Apply same inversion logic as the main path
              const isBuy = selectedAction === 'Buy';
              const shouldInvert = isBuy
                ? (tokenIn.toLowerCase() < tokenOut.toLowerCase())
                : (tokenOut.toLowerCase() < tokenIn.toLowerCase());
              if (shouldInvert) fallbackPrice = 1 / fallbackPrice;
            } else if (chainId === 100) {
              // Gnosis: try the Algebra pool
              const { getAlgebraQuoteWithSlippage } = await import('../../../utils/algebraQuoter');
              // Can't get pool price without a full quote on Algebra, skip
            }
          } catch (poolErr) {
            console.warn('[QUOTER SHOWCASE] Could not get fallback pool price:', poolErr.message);
          }

          if (!isCurrent()) return; // a newer quote started while the fallback price loaded

          setQuoterPreview({
            isLoading: false,
            amountOut: null,
            currentPrice: fallbackPrice,
            chainId: chainId,
            insufficientLiquidity: kind === 'partial' || kind === 'reverted',
            error: message
          });
        }
      }
    }, 500); // 500ms debounce

    return () => {
      isActive = false;
      clearTimeout(timer);
    };
  }, [amount, selectedAction, selectedOutcome, chainId, config, quoteRefreshKey]);

  useEffect(() => {
    setTradeAnywayAcknowledged(false);
  }, [amount, selectedAction, selectedOutcome]);

  // Handler for buy/sell selection
  const handleActionSelect = useCallback((action) => {
    setSelectedAction(action);
    console.log('Action selected:', action === 'Buy' ? 'Buy' : 'Sell');
  }, []);

  // Handle max amount click without formatting
  const handleMaxClick = useCallback(() => {
    try {
      let totalAvailable;

      if (selectedAction === 'Buy') {
        // For Buy action, determine max based on selected currency mode
        if (selectedCurrency === getCurrencySymbol()) {
          // Currency mode: Sum position tokens + currency balance
          const outcomeBalance = selectedOutcome === 'approved'
            ? (positions?.currencyYes?.total || '0')
            : (positions?.currencyNo?.total || '0');
          const baseBalance = balances?.currencyBalance || balances?.sdaiBalance || '0';

          const outcomeBN = ethers.utils.parseUnits(outcomeBalance, 18);
          const baseBN = ethers.utils.parseUnits(baseBalance, 18);
          const totalBN = outcomeBN.add(baseBN);
          totalAvailable = ethers.utils.formatUnits(totalBN, 18);
        } else if (selectedCurrency === 'WXDAI') {
          if (redirectToCOW) {
            // When redirectToCOW is true: Show SDAI + position tokens (like currency mode)
            const outcomeBalance = selectedOutcome === 'approved'
              ? (positions?.currencyYes?.total || '0')
              : (positions?.currencyNo?.total || '0');
            const baseBalance = balances?.sdaiBalance || '0';

            const outcomeBN = ethers.utils.parseUnits(outcomeBalance, 18);
            const baseBN = ethers.utils.parseUnits(baseBalance, 18);
            const totalBN = outcomeBN.add(baseBN);
            totalAvailable = ethers.utils.formatUnits(totalBN, 18);
          } else {
            // Original behavior: Use ONLY native xDAI balance (no position tokens)
            totalAvailable = balances?.nativeBalance || '0';
          }
        } else {
          // Fallback mode: Sum position tokens + WXDAI balance
          const outcomeBalance = selectedOutcome === 'approved'
            ? (positions?.currencyYes?.total || '0')
            : (positions?.currencyNo?.total || '0');
          const baseBalance = positions?.wxdai || '0';

          const outcomeBN = ethers.utils.parseUnits(outcomeBalance, 18);
          const baseBN = ethers.utils.parseUnits(baseBalance, 18);
          const totalBN = outcomeBN.add(baseBN);
          totalAvailable = ethers.utils.formatUnits(totalBN, 18);
        }
      } else { // Sell
        // For Sell action: Always sum position tokens + base token balance
        const outcomeBalance = selectedOutcome === 'approved'
          ? (positions?.companyYes?.total || '0')
          : (positions?.companyNo?.total || '0');
        const baseBalance = positions?.faot || '0';

        const outcomeBN = ethers.utils.parseUnits(outcomeBalance, 18);
        const baseBN = ethers.utils.parseUnits(baseBalance, 18);
        const totalBN = outcomeBN.add(baseBN);
        totalAvailable = ethers.utils.formatUnits(totalBN, 18);
      }

      // Set amount to the calculated total AND store raw wei value
      setAmount(totalAvailable);
      // Store raw wei value to avoid precision loss when re-parsing
      // We need to calculate the raw wei value here
      let rawWeiValue = null;
      if (selectedAction === 'Buy') {
        if (selectedCurrency === getCurrencySymbol()) {
          const outcomeBalance = selectedOutcome === 'approved'
            ? (positions?.currencyYes?.total || '0')
            : (positions?.currencyNo?.total || '0');
          const baseBalance = balances?.currencyBalance || balances?.sdaiBalance || '0';
          const outcomeBN = ethers.utils.parseUnits(outcomeBalance, 18);
          const baseBN = ethers.utils.parseUnits(baseBalance, 18);
          rawWeiValue = outcomeBN.add(baseBN).toString();
        } else if (selectedCurrency === 'WXDAI') {
          if (redirectToCOW) {
            const outcomeBalance = selectedOutcome === 'approved'
              ? (positions?.currencyYes?.total || '0')
              : (positions?.currencyNo?.total || '0');
            const baseBalance = balances?.sdaiBalance || '0';
            const outcomeBN = ethers.utils.parseUnits(outcomeBalance, 18);
            const baseBN = ethers.utils.parseUnits(baseBalance, 18);
            rawWeiValue = outcomeBN.add(baseBN).toString();
          } else {
            rawWeiValue = ethers.utils.parseUnits(balances?.nativeBalance || '0', 18).toString();
          }
        } else {
          const outcomeBalance = selectedOutcome === 'approved'
            ? (positions?.currencyYes?.total || '0')
            : (positions?.currencyNo?.total || '0');
          const baseBalance = positions?.wxdai || '0';
          const outcomeBN = ethers.utils.parseUnits(outcomeBalance, 18);
          const baseBN = ethers.utils.parseUnits(baseBalance, 18);
          rawWeiValue = outcomeBN.add(baseBN).toString();
        }
      } else {
        const outcomeBalance = selectedOutcome === 'approved'
          ? (positions?.companyYes?.total || '0')
          : (positions?.companyNo?.total || '0');
        const baseBalance = positions?.faot || '0';
        const outcomeBN = ethers.utils.parseUnits(outcomeBalance, 18);
        const baseBN = ethers.utils.parseUnits(baseBalance, 18);
        rawWeiValue = outcomeBN.add(baseBN).toString();
      }
      setAmountRawWei(rawWeiValue);
    } catch (error) {
      console.error('Error calculating max amount:', error);
      // Fallback to just outcome balance
      const fallbackBalance = selectedAction === 'Buy'
        ? (selectedOutcome === 'approved'
          ? (positions?.currencyYes?.total || '0')
          : (positions?.currencyNo?.total || '0'))
        : (selectedOutcome === 'approved'
          ? (positions?.companyYes?.total || '0')
          : (positions?.companyNo?.total || '0'));
      setAmount(fallbackBalance);
      // Also set raw wei for fallback
      try {
        setAmountRawWei(ethers.utils.parseUnits(fallbackBalance, 18).toString());
      } catch (e) {
        setAmountRawWei(null);
      }
    }
  }, [selectedAction, selectedOutcome, selectedCurrency, positions, balances, redirectToCOW, getCurrencySymbol]);

  // Memoized transaction data object
  const transactionData = useMemo(() => ({
    outcome: selectedOutcome === 'approved' ? 'Event Will Occur' : 'Event Won\'t Occur',
    amount: `${amount} ${getCurrencySymbol()}`,
    action: selectedAction === 'Buy' ? 'Buy' : 'Sell',
    timestamp: new Date().toISOString()
  }), [selectedOutcome, amount, selectedAction, getCurrencySymbol]);

  const handleConfirmClick = () => {
    if (parseFloat(amount) <= 0 || isNaN(parseFloat(amount))) {
      console.error("Invalid amount entered");
      return;
    }
    if (insufficientBalance) {
      console.error('Amount exceeds the available balance');
      return;
    }
    if ((chainId === 1 || chainId === 100) && (quoterPreview.isLoading || quoterPreview.quotedAmountIn !== amount || !quoterPreview.amountOut)) {
      console.error('A current on-chain pool quote is required');
      return;
    }

    console.log("Preparing data for direct ConfirmSwapModal opening");

    // Calculate expected receive amount based on current price
    // Use the new Algebra pool prices for accurate calculation
    let expectedReceiveAmount = '0';
    let receiveToken = '';
    const inputAmount = parseFloat(amount);


    // Use the appropriate price based on the selected outcome
    const currentPrice = selectedOutcome === 'approved' ? prices?.yesPrice : prices?.noPrice;

    // If we have a valid quote preview from the new helper, use it!
    if (USING_FUTARCHY_QUOTER && quoterPreview?.amountOut && !quoterPreview.error) {
      console.log('[Confirm] Using cached quote from FutarchyQuoteHelper');
      expectedReceiveAmount = quoterPreview.amountOut;

      // Both sides of the swap are conditional tokens: a buy pays out
      // YES_/NO_ company tokens and a sell YES_/NO_ currency tokens.
      const outcomePrefix = selectedOutcome === 'approved' ? 'YES_' : 'NO_';
      receiveToken = outcomePrefix + (selectedAction === 'Buy' ? getCompanySymbol() : getCurrencySymbol());
    } else if (chainId !== 1 && chainId !== 100 && currentPrice && currentPrice > 0) {
      // Fallback to legacy calc — spot price estimate with conservative fee deduction
      const APPROX_POOL_FEE = 0.01; // 1% conservative estimate for pool fees
      if (selectedAction === 'Buy') {
        // Buying company token with currency
        const rawExpected = (inputAmount / currentPrice) * (1 - APPROX_POOL_FEE);
        expectedReceiveAmount = formatWith(rawExpected, 'balance');
        receiveToken = (selectedOutcome === 'approved' ? 'YES_' : 'NO_') + getCompanySymbol();
      } else {
        // Selling company token for currency
        const rawExpected = (inputAmount * currentPrice) * (1 - APPROX_POOL_FEE);
        expectedReceiveAmount = formatWith(rawExpected, 'balance');
        receiveToken = getCurrencySymbol();
      }
    }
    console.log("[SHOWCASE] Confirm Data:", {
      USING_FUTARCHY_QUOTER,
      quoterPreview,
      priceAfter: quoterPreview?.priceAfter,
    });

    const directConfirmData = {
      outcome: selectedOutcome === 'approved' ? 'Event Will Occur' : 'Event Won\'t Occur',
      amount: selectedAction === 'Sell'
        ? `${amount} ${getCompanySymbol()}`
        : `${amount} ${getCurrencySymbol()}`,
      action: selectedAction, // This correctly passes 'Buy' or 'Sell'
      timestamp: new Date().toISOString(),
      expectedReceiveAmount,
      receiveToken,
      inputAmountRaw: amount,
      amountInRaw: amountRawWei, // Raw wei value to avoid precision loss (null if user typed manually)
      selectedOutcome,
      // Pass detailed quote data if available
      priceAfter: (USING_FUTARCHY_QUOTER && quoterPreview?.priceAfter) ? quoterPreview.priceAfter : null,
      minimumReceived: (USING_FUTARCHY_QUOTER && quoterPreview?.minimumReceived) ? quoterPreview.minimumReceived : null,
      amountOutRaw: (USING_FUTARCHY_QUOTER && quoterPreview?.amountOutRaw) ? quoterPreview.amountOutRaw : null,
      // Price impact of this trade, already included in the quoted output
      priceImpact: quoterPreview?.priceImpactPct ?? null,

      currentPrice: (USING_FUTARCHY_QUOTER && quoterPreview?.currentPrice) ? quoterPreview.currentPrice : null,
      executionPrice: (USING_FUTARCHY_QUOTER && quoterPreview?.executionPrice) ? quoterPreview.executionPrice : null,
      isApproximate: !(USING_FUTARCHY_QUOTER && quoterPreview?.amountOut && !quoterPreview.error),
      insufficientLiquidity: quoterPreview?.insufficientLiquidity || false,
      outputDecimals: quoterPreview?.decimalsOut || 18,
      swapSpender: quoterPreview?.swapSpender,
      tradeAnywayAcknowledged,
    };
    console.log("Opening ConfirmSwapModal directly with data:", directConfirmData);
    setConfirmModalData(directConfirmData);
    setIsConfirmModalOpen(true);
  };

  // Called by ConfirmSwapModal on every successful swap. The modal stays open
  // on its "complete" state (the user closes it); the balances refresh now
  // rather than on the parent's next poll.
  const handleTransactionComplete = () => {
    refetchBalances?.();
    setQuoteRefreshKey((key) => key + 1);
  };

  const handleConfirmModalClose = () => {
    setIsConfirmModalOpen(false);
    // Safe transactions close the modal without a completion callback
    refetchBalances?.();
    setQuoteRefreshKey((key) => key + 1);
  };

  // Add this effect to handle tab visibility changes
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.hidden && isProcessing) {
        setCurrentStep(null);
        setIsProcessing(false);
        alert("Transaction cancelled: Tab lost focus. Please try again with this tab active.");
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [isProcessing]);

  // Balance fetching is now handled by parent component's useBalanceManager

  // "Available" in the panel: wallet collateral plus the conditional tokens
  // already held for the selected side. value is the exact decimal string
  // (null while unknown) — the Confirm button compares the amount with it.
  const computeAvailableBalance = () => {
    if (!account) return { display: '-', value: null };
    if (!positions || isLoadingBalances) return { display: 'Loading...', value: null }; // Show loading when positions or balances are loading

    // Calculate available balance based on selected outcome and action
    let calculatedValueStr, symbol;

    if (selectedAction === 'Buy') {
      // For Buy action, determine balance based on selected currency mode
      if (selectedCurrency === getCurrencySymbol()) {
        // Currency mode: Sum position tokens + currency balance
        const outcomeBalance = selectedOutcome === 'approved'
          ? (positions?.currencyYes?.total || '0')
          : (positions?.currencyNo?.total || '0');
        const baseBalance = balances?.sdaiBalance || '0';
        symbol = getCurrencySymbol();

        try {
          const outcomeBN = ethers.utils.parseUnits(outcomeBalance, 18);
          const baseBN = ethers.utils.parseUnits(baseBalance, 18);
          const totalBN = outcomeBN.add(baseBN);
          calculatedValueStr = ethers.utils.formatUnits(totalBN, 18);
        } catch (calcError) {
          console.error('Error calculating currency balance:', calcError);
          calculatedValueStr = outcomeBalance || '-';
        }
      } else if (selectedCurrency === 'WXDAI') {
        if (redirectToCOW) {
          // When redirectToCOW is true: Show currency + position tokens (like currency mode)
          const outcomeBalance = selectedOutcome === 'approved'
            ? (positions?.currencyYes?.total || '0')
            : (positions?.currencyNo?.total || '0');
          const baseBalance = balances?.sdaiBalance || '0';
          symbol = getCurrencySymbol();

          try {
            const outcomeBN = ethers.utils.parseUnits(outcomeBalance, 18);
            const baseBN = ethers.utils.parseUnits(baseBalance, 18);
            const totalBN = outcomeBN.add(baseBN);
            calculatedValueStr = ethers.utils.formatUnits(totalBN, 18);
          } catch (calcError) {
            console.error('Error calculating WXDAI redirectToCOW balance:', calcError);
            calculatedValueStr = outcomeBalance || '-';
          }
        } else {
          // Original behavior: Show ONLY native xDAI balance (no position tokens)
          calculatedValueStr = balances?.nativeBalance || '0';
          symbol = 'xDAI';
        }
      } else {
        // Fallback mode: Sum position tokens + WXDAI balance
        const outcomeBalance = selectedOutcome === 'approved'
          ? (positions?.currencyYes?.total || '0')
          : (positions?.currencyNo?.total || '0');
        const baseBalance = positions?.wxdai || '0';
        symbol = 'WXDAI';

        try {
          const outcomeBN = ethers.utils.parseUnits(outcomeBalance, 18);
          const baseBN = ethers.utils.parseUnits(baseBalance, 18);
          const totalBN = outcomeBN.add(baseBN);
          calculatedValueStr = ethers.utils.formatUnits(totalBN, 18);
        } catch (calcError) {
          console.error('Error calculating fallback balance:', calcError);
          calculatedValueStr = outcomeBalance || '-';
        }
      }
    } else { // Sell
      // For Sell action: Always sum position tokens + base token balance
      const outcomeBalance = selectedOutcome === 'approved'
        ? (positions?.companyYes?.total || '0')
        : (positions?.companyNo?.total || '0');
      const baseBalance = positions?.faot || '0'; // Company token balance from positions
      symbol = getCompanySymbol();

      try {
        const outcomeBN = ethers.utils.parseUnits(outcomeBalance, 18);
        const baseBN = ethers.utils.parseUnits(baseBalance, 18);
        const totalBN = outcomeBN.add(baseBN);
        calculatedValueStr = ethers.utils.formatUnits(totalBN, 18);
      } catch (calcError) {
        console.error('Error calculating sell balance:', calcError);
        calculatedValueStr = outcomeBalance || '-';
      }
    }

    // If we don't have a valid calculated value, show dash
    if (!calculatedValueStr || calculatedValueStr === '0' || calculatedValueStr === '0.0') {
      return { display: '-', value: calculatedValueStr === '-' ? null : '0' };
    }

    return { display: `${formatWith(parseFloat(calculatedValueStr), 'balance')} ${symbol}`, value: calculatedValueStr };
  };
  const availableBalance = computeAvailableBalance();
  const insufficientBalance = Boolean(account) && availableBalance.value !== null && exceedsAvailable(amount, availableBalance.value);

  const displayedPriceImpact = Number(quoterPreview.priceImpactPct);
  const hasPriceImpact = Number.isFinite(displayedPriceImpact);
  const priceImpactTooHigh = hasPriceImpact && displayedPriceImpact > 15;
  const quoteUnavailable = (chainId === 1 || chainId === 100) && (quoterPreview.quotedAmountIn !== amount || !quoterPreview.amountOut);

  // "Available" = wallet balance + the selected side's conditional tokens;
  // the breakdown shows both parts so the sum isn't a silent surprise.
  const availableBreakdown = (() => {
    if (!account || !positions || isLoadingBalances) return null;
    const outcomePrefix = selectedOutcome === 'approved' ? 'YES' : 'NO';
    let baseBalance, outcomeBalance = '0', symbol, outcomeSymbol;
    if (selectedAction === 'Buy') {
      const currencyOutcome = (selectedOutcome === 'approved' ? positions?.currencyYes?.total : positions?.currencyNo?.total) || '0';
      outcomeSymbol = `${outcomePrefix}_${getCurrencySymbol()}`;
      if (selectedCurrency === getCurrencySymbol() || (selectedCurrency === 'WXDAI' && redirectToCOW)) {
        baseBalance = balances?.sdaiBalance || '0';
        outcomeBalance = currencyOutcome;
        symbol = getCurrencySymbol();
      } else if (selectedCurrency === 'WXDAI') {
        // Native xDAI only (no position tokens)
        return null;
      } else {
        baseBalance = positions?.wxdai || '0';
        outcomeBalance = currencyOutcome;
        symbol = 'WXDAI';
      }
    } else {
      baseBalance = positions?.faot || '0';
      outcomeBalance = (selectedOutcome === 'approved' ? positions?.companyYes?.total : positions?.companyNo?.total) || '0';
      symbol = getCompanySymbol();
      outcomeSymbol = `${outcomePrefix}_${getCompanySymbol()}`;
    }
    if (!(parseFloat(outcomeBalance) > 0)) return null;
    return `${formatWith(parseFloat(baseBalance), 'balance')} ${symbol} + ${formatWith(parseFloat(outcomeBalance), 'balance')} ${outcomeSymbol}`;
  })();

  // What the trade splits from collateral: the amount minus the side's outcome
  // tokens the wallet already holds. Only the split part leaves the other
  // side's tokens behind, so only it comes back if the other side wins.
  const splitAmount = (() => {
    if (selectedAction === 'Sell' && !SHOWCASE_CHECK_SELL_COLLATERAL) return '0';
    const existingBalance = selectedAction === 'Buy'
      ? (selectedOutcome === 'approved' ? positions?.currencyYes?.total : positions?.currencyNo?.total)
      : (selectedOutcome === 'approved' ? positions?.companyYes?.total : positions?.companyNo?.total);
    try {
      const diffBN = ethers.utils.parseUnits(amount || '0', 18).sub(ethers.utils.parseUnits(existingBalance || '0', 18));
      return diffBN.gt(ethers.constants.Zero) ? ethers.utils.formatUnits(diffBN, 18) : '0';
    } catch (error) {
      console.error('Error calculating needed amount:', error);
      return '0';
    }
  })();

  // The quote: what the trade gets at the quoted route, else an estimate at the pool price.
  // `outcomes` is what each side of the proposal leaves the wallet with.
  const { quoteRows, outcomes } = (() => {
    const quoted = chainId === 1 || chainId === 100;
    const outSymbol = selectedAction === 'Buy' ? getCompanySymbol() : getCurrencySymbol();
    const inSymbol = selectedAction === 'Buy' ? getCurrencySymbol() : getCompanySymbol();
    const sidePrice = Number(selectedOutcome === 'approved' ? prices?.yesPrice : prices?.noPrice);
    const inputAmount = parseFloat(amount) || 0;
    const rows = [['Price', Number.isFinite(sidePrice) && sidePrice > 0 ? `${formatPrice(sidePrice)} ${getCurrencySymbol()}` : '—']];
    let receive = ['—'];
    if (quoted && quoterPreview.isLoading) receive = ['Calculating…'];
    else if (quoted && quoterPreview.insufficientLiquidity) receive = ['Insufficient liquidity', 'text-neg'];
    else if (quoted && quoterPreview.error) receive = [quoterPreview.error, 'text-neg font-sans text-xs'];
    else if (quoted && quoterPreview.amountOut) {
      const out = Number(quoterPreview.amountOut);
      receive = [`${formatTokenAmount(quoterPreview.amountOut)} ${outSymbol}`];
      if (out > 0 && inputAmount > 0) rows.push(['Avg price', `${formatWith(selectedAction === 'Buy' ? inputAmount / out : out / inputAmount, 'price')} ${getCurrencySymbol()}`]);
      const after = quoterPreview.priceAfter || quoterPreview.executionPrice;
      if (after) rows.push(['Price after', formatWith(parseFloat(after), 'price')]);
      if (hasPriceImpact) rows.push(['Price impact', `${displayedPriceImpact < 0.01 ? displayedPriceImpact.toFixed(4) : displayedPriceImpact.toFixed(2)}%`, displayedPriceImpact > 1 ? 'text-neg' : '']);
    } else if (Number.isFinite(sidePrice) && sidePrice > 0) {
      receive = [`${formatTokenAmount(selectedAction === 'Buy' ? inputAmount / sidePrice : inputAmount * sidePrice)} ${outSymbol} (estimate)`];
    }
    const pass = selectedOutcome === 'approved';
    const traded = { label: pass ? 'If it passes' : 'If it fails', dot: pass ? 'bg-pass' : 'bg-fail', value: receive[0], tone: receive[1], caption: 'Receive' };
    const other = { label: pass ? 'If it fails' : 'If it passes', dot: pass ? 'bg-fail' : 'bg-pass', value: `${formatTokenAmount(splitAmount)} ${inSymbol}`, caption: 'Recover' };
    return { quoteRows: rows, outcomes: [traded, other] };
  })();
  // Outcome tokens already held pay part of the trade without a split; that part has nothing to recover
  const heldPart = (parseFloat(amount) || 0) - parseFloat(splitAmount);
  const outcomeTokenSymbol = `${selectedOutcome === 'approved' ? 'YES' : 'NO'}_${selectedAction === 'Buy' ? getCurrencySymbol() : getCompanySymbol()}`;

  return (
    <>
      <section aria-labelledby="sa-trade-h" className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4 rounded-card bg-surface p-6 shadow-elev-1">
        <div className="flex items-center justify-between gap-2">
          <h2 id="sa-trade-h" className="text-lead font-medium">Trade</h2>
          <span className="flex items-center gap-1.5 text-xs text-fg-2">{getCurrencySymbol()} · <ChainDot chainId={Number(chainId) || 100} /></span>
        </div>

        {/* Failures and wallet prompts keep their own notice */}
        {[connectionError, isConnecting && 'Connecting to your wallet…', error].filter(Boolean).map((text) => (
          <p key={text} role="alert" className="flex items-start gap-2 rounded-card bg-surface-2 p-3 text-caption leading-snug text-fg-2">
            <Icon name="info" size={14} className="mt-0.5" /><span>{text}</span>
          </p>
        ))}

        {marketHasClosed ? (
          <p className="flex items-start gap-2 rounded-card bg-surface-2 p-3 text-caption leading-snug">
            <Icon name="check" size={16} className="mt-0.5 text-pass" />
            <span>{resolveMarketStatus(config?.marketInfo).labelWithOutcome}. Trading has ended; winning tokens redeem below.</span>
          </p>
        ) : (
          <>
            <Segmented
              label="Buy or sell"
              block
              value={selectedAction}
              onChange={handleActionSelect}
              options={[{ value: 'Buy', label: 'Buy' }, { value: 'Sell', label: 'Sell' }]}
            />

            <div role="radiogroup" aria-label="Side of the proposal" className="grid gap-2">
              <span className="text-caption font-medium">Outcome</span>
              {[
                ['approved', 'Pass', prices?.yesPrice, 'bg-pass', positions?.companyYes?.total, positions?.currencyYes?.total],
                ['reproved', 'Fail', prices?.noPrice, 'bg-fail', positions?.companyNo?.total, positions?.currencyNo?.total],
              ].map(([side, word, price, dot, company, currency]) => {
                // The wallet's tokens of this side: what selling it spends, what buying it adds to
                const held = account && !isLoadingBalances
                  ? [[company, getCompanySymbol()], [currency, getCurrencySymbol()]].filter(([v]) => parseFloat(v) > 0)
                  : [];
                return (
                  <button
                    key={side}
                    type="button"
                    role="radio"
                    aria-checked={selectedOutcome === side}
                    onClick={() => handleOutcomeSelect(side)}
                    className={cn(
                      'flex min-h-14 cursor-pointer items-center gap-2.5 rounded-card bg-surface-2 px-4 py-2 text-left text-ui transition-shadow duration-150',
                      selectedOutcome === side ? 'bg-violet-soft shadow-[inset_0_0_0_2px_var(--violet)]' : 'hover:shadow-[inset_0_0_0_1px_var(--text-2)]',
                    )}
                  >
                    <i aria-hidden className={cn('size-2 shrink-0 rounded-full', dot)} />
                    <span className="grid min-w-0">
                      <span>{word}</span>
                      {held.length > 0 && (
                        <span className="text-xs text-fg-2">
                          You hold {held.map(([v, symbol], k) => <React.Fragment key={symbol}>{k > 0 && ' · '}<span className="whitespace-nowrap font-mono tabular-nums">{formatWith(parseFloat(v), 'balance')} {symbol}</span></React.Fragment>)}
                        </span>
                      )}
                    </span>
                    <b className="ml-auto shrink-0 font-mono font-normal tabular-nums">
                      {prices?.isLoading ? '…' : Number.isFinite(Number(price)) && price !== null ? formatPrice(Number(price)) : '—'}
                    </b>
                  </button>
                );
              })}
            </div>

            <div className="grid gap-2">
              <label htmlFor="sa-trade-amount" className="text-caption font-medium">Amount</label>
              <div className="flex h-12 items-center gap-2 rounded-card bg-surface-2 px-4 shadow-[inset_0_0_0_1px_var(--input-border)] focus-within:shadow-[inset_0_0_0_2px_var(--focus)]">
                <input
                  id="sa-trade-amount"
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  value={amount}
                  onChange={handleAmountChange}
                  className="h-full w-0 min-w-0 flex-1 bg-transparent font-mono text-body outline-none"
                  placeholder="0.00"
                />
                <span className="text-caption text-fg-2">{selectedAction === 'Buy' ? getCurrencySymbol() : getCompanySymbol()}</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {['10', '50', '100'].map((v) => (
                  <button key={v} type="button" onClick={() => handleAmountChange({ target: { value: v } })} className="h-8 cursor-pointer rounded-full bg-surface-2 px-3 font-mono text-caption hover:bg-surface-3">{v}</button>
                ))}
                <button type="button" disabled={!account} onClick={handleMaxClick} className="h-8 cursor-pointer rounded-full bg-surface-2 px-3 text-caption hover:bg-surface-3 disabled:cursor-not-allowed disabled:opacity-50">Max</button>
              </div>
              <p className="flex justify-between gap-3 text-xs text-fg-2" title={availableBreakdown ? `Wallet + tokens you already hold: ${availableBreakdown}` : undefined}>
                <span>Available</span>
                <span className="font-mono tabular-nums text-fg">{availableBalance.display}</span>
              </p>
              {availableBreakdown && <p className="text-right text-[11px] text-fg-2">{availableBreakdown}</p>}
              {/* GET MORE SDAI - when redirectToCOW is on, in WXDAI mode, buying */}
              {redirectToCOW && selectedCurrency === 'WXDAI' && selectedAction === 'Buy' && (
                <a
                  href={`https://swap.cow.fi/#/${config?.chainId || 100}/swap/_/${config?.BASE_TOKENS_CONFIG?.currency?.address}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="justify-self-end text-xs text-link"
                >
                  Get {getCurrencySymbol()} ↗
                </a>
              )}
            </div>

            <div aria-live="polite" className="grid gap-2">
              <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-card bg-line">
                {outcomes.map(({ label, dot, value, tone, caption }) => (
                  <div key={label} className="grid content-start justify-items-center gap-1 bg-surface-2 p-3 text-center">
                    <dt className="flex items-center gap-2 text-caption text-fg-2"><i aria-hidden className={cn('size-2 shrink-0 rounded-full', dot)} />{label}</dt>
                    <dd className={cn('font-mono tabular-nums', tone)}>{value}</dd>
                    <dd className="text-xs text-fg-2">{caption}</dd>
                  </div>
                ))}
              </dl>
              {heldPart > 0 && (
                <p className="text-xs leading-snug text-fg-2">
                  {formatTokenAmount(heldPart)} of the amount comes from {outcomeTokenSymbol} you hold, which is not split and returns nothing {selectedOutcome === 'approved' ? 'if it fails' : 'if it passes'}.
                </p>
              )}
            </div>
            <dl className="grid gap-2 rounded-card bg-surface-2 p-4 text-caption">
              {quoteRows.map(([label, value, tone]) => (
                <div key={label} className="flex justify-between gap-3">
                  <dt className="text-fg-2">{label}</dt>
                  <dd className={cn('text-right font-mono tabular-nums', tone)}>{value}</dd>
                </div>
              ))}
            </dl>
            {priceImpactTooHigh && (
              <label className="flex cursor-pointer items-start gap-2 text-xs text-neg">
                <input
                  type="checkbox"
                  checked={tradeAnywayAcknowledged}
                  onChange={(event) => setTradeAnywayAcknowledged(event.target.checked)}
                  className="mt-0.5"
                />
                <span>Price impact too high — pool depth insufficient for this size. Trade anyway.</span>
              </label>
            )}

            {account ? (
              <Button
                variant="primary"
                block
                onClick={handleConfirmClick}
                disabled={!amount || parseFloat(amount) <= 0 || marketHasClosed || insufficientBalance || quoterPreview.isLoading || quoteUnavailable || quoterPreview.insufficientLiquidity || (priceImpactTooHigh && !tradeAnywayAcknowledged)}
              >
                {insufficientBalance ? 'Insufficient balance' : quoterPreview.isLoading ? 'Calculating…' : quoterPreview.insufficientLiquidity || quoteUnavailable ? 'Quote unavailable' : priceImpactTooHigh && !tradeAnywayAcknowledged ? 'Acknowledge high impact' : `${selectedAction} ${getCompanySymbol()} conditional on ${selectedOutcome === 'approved' ? 'Pass' : 'Fail'}`}
              </Button>
            ) : (
              <Button variant="primary" block onClick={onConnectWallet}>Connect wallet</Button>
            )}
          </>
        )}
        <p className="text-xs text-fg-2">{getCurrencySymbol()} on <ChainDot chainId={Number(chainId) || 100} className="align-middle" /> · prices are raw pool prices</p>
      </section>

      {isConfirmModalOpen && (
        <ConfirmSwapModal
          onClose={handleConfirmModalClose}
          transactionData={confirmModalData}
          proposalId={proposalId}
          existingBalance={(() => {
            const balance = selectedAction === 'Buy'
              ? (selectedOutcome === 'approved'
                ? positions?.currencyYes?.total
                : positions?.currencyNo?.total)
              : (selectedOutcome === 'approved'
                ? positions?.companyYes?.total
                : positions?.companyNo?.total);

            console.log('Exact balance for swap:', {
              balance,
              action: selectedAction,
              outcome: selectedOutcome,
              positions
            });

            return balance;
          })()}
          additionalCollateralNeeded={splitAmount}
          checkSellCollateral={true}
          onTransactionComplete={handleTransactionComplete}
          onViewPositions={onViewPositions}
        />
      )}
    </>
  );
};

export default ShowcaseSwapComponent;
