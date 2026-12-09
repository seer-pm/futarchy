import { useState } from 'react';
import { formatUnits, parseUnits } from 'viem';
import { useAccount, usePublicClient, useWalletClient } from 'wagmi';
import { useAtomicBatch } from '../../../hooks/useAtomicBatch';
import { useRequiredChain } from '../../../hooks/useChainValidation';
import { useSafeConnection } from '../../../hooks/useSafeConnection';
import { mergeThrough, redeemThrough, splitThrough } from '../../../utils/collateralActions';
import { familyMergePlan, familyRedeemPlan, familySplitPlan } from '../../../utils/proposalFamily';
import { CATEGORICAL_ROUTER_BY_CHAIN } from '../../../utils/proposalOutcomes';
import { describeRedeemError } from '../../../utils/redeemPlan';
import { buttonClass as kitButtonClass } from '@seer-pm/ui-kit';
import { DECIMALS, categoricalPositions, format } from './CategoricalPositionsTable';

const parseAmount = (value) => {
  try {
    const raw = parseUnits(String(value).trim(), DECIMALS);
    return raw > 0n ? raw : null;
  } catch {
    return null;
  }
};

const pill = (active) => `h-8 cursor-pointer rounded-full px-3 text-caption font-medium transition-colors ${active
  ? 'bg-violet text-on-violet'
  : 'bg-surface-2 text-fg hover:bg-surface-3'}`;

const buttonClass = kitButtonClass('primary', { block: true });

/**
 * Split and merge over every outcome of a categorical futarchy market (N
 * answers plus INVALID, and the follow-up questions chained to its answers,
 * utils/proposalFamily.js), and redemption of what won. A split goes down to
 * the market's answers, through every follow-up question; a merge takes them
 * back up. The balances are in the Activity section's Positions tab
 * (CategoricalPositionsTable).
 */
const CategoricalSplitMergePanel = ({ categorical, config, address, onConnectWallet }) => {
  const { family, resolution, balances, isLoadingBalances, balanceError, refetch } = categorical;
  const chainId = Number(config?.chainId) || 100;
  const router = CATEGORICAL_ROUTER_BY_CHAIN[chainId];

  const { address: account } = useAccount();
  const { data: walletClient } = useWalletClient();
  const publicClient = usePublicClient();
  const isSafeConnection = useSafeConnection();
  const batch = useAtomicBatch();
  const requiredChain = useRequiredChain(config?.chainId);

  const [action, setAction] = useState('split');
  const [side, setSide] = useState('company');
  const [amount, setAmount] = useState('');
  const [status, setStatus] = useState({ busy: false, message: null, error: null });

  const { answerCount, winner, symbols, collateral, balanceOf, mergeable } = categoricalPositions(categorical, config);
  const maxAmount = action === 'split' ? balanceOf(collateral[side]) : mergeable?.[side] ?? 0n;
  const amountRaw = parseAmount(amount);
  const amountValid = amountRaw !== null && amountRaw <= maxAmount;

  const run = async (label, send) => {
    if (!walletClient || !account) {
      onConnectWallet?.();
      return;
    }
    if (requiredChain.isWrongChain) {
      setStatus({ busy: false, message: null, error: `This market is on ${requiredChain.requiredChainName}. Switch your wallet to it to continue.` });
      return;
    }
    setStatus({ busy: true, message: `${label}…`, error: null });
    try {
      await send({ isSafe: isSafeConnection(walletClient), report: (message) => setStatus({ busy: true, message, error: null }) });
      setStatus({ busy: false, message: `${label} done.`, error: null });
      setAmount('');
      refetch();
    } catch (error) {
      setStatus({ busy: false, message: null, error: describeRedeemError(error) });
    }
  };

  const common = { publicClient, walletClient, account, router, batch };
  const redeeming = !!(resolution?.resolved || resolution?.pending);

  const handleSplit = () => run(`Split ${amount} ${symbols[side]}`, ({ isSafe, report }) => {
    const steps = familySplitPlan(family, side, amountRaw);
    return splitThrough({
      ...common, isSafe, steps, symbol: symbols[side],
      onStep: (step, index) => {
        if (step === 'batch') report(`Approving and splitting ${symbols[side]} in one transaction…`);
        if (step === 'split') report(steps.length > 1
          ? `Splitting into the answers of question ${index + 1} of ${steps.length}…`
          : `Splitting ${symbols[side]} into ${answerCount} outcome tokens…`);
      },
    });
  });

  const handleMerge = () => run(`Merge ${amount} ${symbols[side]}`, ({ isSafe, report }) => {
    const steps = familyMergePlan(family, side, amountRaw, balances);
    return mergeThrough({
      ...common, isSafe, steps,
      onStep: (step, index) => {
        if (step === 'batch') report(`Approving the outcome tokens and merging into ${symbols[side]} in one transaction…`);
        if (step === 'merge') report(steps.length > 1 ? `Merging question ${steps.length - index} of ${steps.length}…` : `Merging into ${symbols[side]}…`);
      },
    });
  });

  // Deepest question first: its winning tokens pay the answer above it.
  const redeemSteps = resolution ? familyRedeemPlan(resolution, balances) : [];
  const redeemTotal = redeemSteps.length > 0 ? redeemSteps[redeemSteps.length - 1].amounts : null;
  const redeemsCollateral = redeemSteps.length > 0 && redeemSteps[redeemSteps.length - 1].node.parent === null;
  const handleRedeem = () => run(`Redeem ${winner?.label ?? 'winnings'}`, ({ isSafe, report }) => redeemThrough({
    ...common, isSafe,
    steps: redeemSteps.map((redeem) => ({
      proposal: redeem.proposal, company: redeem.company.address, currency: redeem.currency.address, amounts: redeem.amounts,
    })),
    onStep: (step, index) => {
      const of = redeemSteps.length > 1 ? ` (${index + 1} of ${redeemSteps.length})` : '';
      if (step === 'batch') report('Approving and redeeming the winning tokens in one transaction…');
      if (step === 'approval') report(`Approving the winning tokens${of}…`);
      if (step === 'redeem') report(`Redeeming${of}…`);
    },
  }));

  let body;
  if (!router) {
    body = (
      <p className="text-xs text-fg-2">
        Split, merge and redeem are not available: the categorical futarchy router is not deployed on this chain yet.
      </p>
    );
  } else if (!address) {
    body = (
      <button type="button" onClick={onConnectWallet} className={kitButtonClass('secondary', { small: true })}>Connect wallet</button>
    );
  } else if (!balances) {
    body = balanceError ? (
      <p className="text-xs text-fg-2">
        Couldn&apos;t load balances: {balanceError}{' '}
        <button type="button" onClick={refetch} className="cursor-pointer font-medium text-link hover:underline">Try again</button>
      </p>
    ) : isLoadingBalances && <div aria-busy="true" aria-label="Loading balances" className="h-24 animate-pulse rounded-card bg-surface-2" />;
  } else if (redeeming) {
    body = (
      <div className="flex flex-col gap-2">
        {resolution.resolved ? (
          <p className="text-sm text-fg">
            Resolved: <span className="font-semibold">{winner?.label ?? 'unknown'}</span>
          </p>
        ) : (
          <p className="text-sm text-fg">
            <span className="font-semibold">{resolution.paid.map(({ node, index }) => node.proposal.outcomes[index]?.label ?? 'Invalid').join(' \u2192 ')}</span>
            {' '}won. Its follow-up question is not resolved yet: its tokens can be redeemed once it is.
          </p>
        )}
        {redeemTotal ? (
          <button className={buttonClass} disabled={status.busy} onClick={handleRedeem}>
            Redeem {format(redeemTotal.company)} {redeemsCollateral ? symbols.company : redeemSteps[redeemSteps.length - 1].company.name}
            {' + '}{format(redeemTotal.currency)} {redeemsCollateral ? symbols.currency : redeemSteps[redeemSteps.length - 1].currency.name}
          </button>
        ) : (
          <p className="text-xs text-fg-2">You hold no {winner?.label ?? 'winning'} tokens to redeem.</p>
        )}
      </div>
    );
  } else {
    body = (
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <div className="flex gap-1">
            <button className={pill(action === 'split')} onClick={() => setAction('split')}>Split</button>
            <button className={pill(action === 'merge')} onClick={() => setAction('merge')}>Merge</button>
          </div>
          <div className="flex gap-1">
            <button className={pill(side === 'company')} onClick={() => setSide('company')}>{symbols.company}</button>
            <button className={pill(side === 'currency')} onClick={() => setSide('currency')}>{symbols.currency}</button>
          </div>
        </div>
        <div className="flex items-center gap-2 h-12 rounded-card bg-surface-2 px-4 shadow-[inset_0_0_0_1px_var(--input-border)] focus-within:shadow-[inset_0_0_0_2px_var(--focus)]">
          <input
            aria-label={`Amount of ${symbols[side]} to ${action}`}
            inputMode="decimal"
            placeholder="0.0"
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
            className="w-0 flex-1 min-w-0 bg-transparent text-sm text-fg outline-none font-mono"
          />
          {/* What can be split is the wallet's collateral; what can be merged, the smallest outcome balance */}
          <button
            className="cursor-pointer text-xs font-medium text-fg-2 hover:text-fg"
            title={action === 'split' ? `${symbols[side]} in your wallet` : `${symbols[side]} you can merge back`}
            onClick={() => setAmount(formatUnits(maxAmount, DECIMALS))}
          >
            Max {format(maxAmount)}
          </button>
        </div>
        <button
          className={buttonClass}
          disabled={status.busy || !amountValid}
          onClick={action === 'split' ? handleSplit : handleMerge}
        >
          {action === 'split'
            ? `Split ${symbols[side]} into ${answerCount} outcome tokens`
            : `Merge ${answerCount} outcome tokens into ${symbols[side]}`}
        </button>
      </div>
    );
  }

  return (
    <section aria-labelledby="pp-cat-split" className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4 rounded-card bg-surface p-6 shadow-elev-1 wrap-anywhere">
      <div className="grid gap-1">
        <h2 id="pp-cat-split" className="text-lead font-medium">{redeeming ? 'Redeem' : 'Split and merge'}</h2>
        {!redeeming && (
          <p className="text-xs text-fg-2">
            Split turns {symbols.company} or {symbols.currency} into one token of every outcome, Invalid included; merge turns them back.
          </p>
        )}
      </div>
      {body}
      {(status.message || status.error) && (
        <p role="status" className={`text-xs ${status.error ? 'text-neg' : 'text-fg-2'}`}>
          {status.error || status.message}
        </p>
      )}
    </section>
  );
};

export default CategoricalSplitMergePanel;
