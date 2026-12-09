import { Fragment, useEffect, useRef, useState } from 'react';
import { formatUnits, parseUnits } from 'viem';
import { useAccount, usePublicClient, useWalletClient } from 'wagmi';
import { useAtomicBatch } from '../../../hooks/useAtomicBatch';
import { useRequiredChain } from '../../../hooks/useChainValidation';
import { useSafeConnection } from '../../../hooks/useSafeConnection';
import { tradeOutcome } from '../../../utils/outcomeTrade';
import { formatWith } from '../../../utils/precisionFormatter';
import { tradeSplitPlan } from '../../../utils/proposalFamily';
import { CATEGORICAL_ROUTER_BY_CHAIN } from '../../../utils/proposalOutcomes';
import { describeRedeemError } from '../../../utils/redeemPlan';
import { quoteSeerSwap } from '../../../utils/seerSwap';
import { describeQuoteError } from '../../../utils/txErrors';
import { Button, ChainDot, Icon, Notice, Segmented, cn } from '@seer-pm/ui-kit';
import { getExplorerTxUrl } from '../../debug/constants/chainConfig';
import { answerColor } from './answerColor';
import { formatPrice as formatAnswerPrice } from '../home/parts';

// Outcome tokens are wrapped with 18 decimals by both futarchy factories.
const DECIMALS = 18;
const SLIPPAGE_OPTIONS_BPS = [50, 100, 300];

// Four significant digits: a company token can be worth 0.02 of the currency.
const formatPrice = (value) => String(Number(value.toPrecision(4)));
const format = (raw) => formatWith(Number(formatUnits(raw ?? 0n, DECIMALS)), 'balance');

const parseAmount = (value) => {
  try {
    const raw = parseUnits(String(value).trim(), DECIMALS);
    return raw > 0n ? raw : null;
  } catch {
    return null;
  }
};

/**
 * Trades in the conditional pool of one answer of a categorical market:
 * buy that answer's company token with its currency token, or sell it. The
 * shortfall of the token spent is split from the collateral first, through
 * every question above the answer when it belongs to a follow-up question
 * (utils/proposalFamily.js).
 */
const CategoricalTradePanel = ({ categorical, config, address, selectedKey, onSelect, onConnectWallet }) => {
  const { proposal, pools, balances, resolution, refetch } = categorical;
  const chainId = Number(config?.chainId) || 100;
  const router = CATEGORICAL_ROUTER_BY_CHAIN[chainId];

  // `address` is the page's account (the connected wallet, or ?debugAddress);
  // trades are signed by the connected wallet.
  const { address: account } = useAccount();
  const { data: walletClient } = useWalletClient();
  const publicClient = usePublicClient();
  const isSafeConnection = useSafeConnection();
  const batch = useAtomicBatch();
  const requiredChain = useRequiredChain(config?.chainId);

  const [action, setAction] = useState('buy');
  const [amount, setAmount] = useState('');
  const [slippageBps, setSlippageBps] = useState(SLIPPAGE_OPTIONS_BPS[0]);
  const [quote, setQuote] = useState({ trade: null, quotedAt: 0, loading: false, error: null });
  // done: the last trade's result, shown until closed or the next trade
  const [status, setStatus] = useState({ busy: false, message: null, error: null, done: null });
  const doneRef = useRef(null);

  const row = pools?.find((pool) => pool.key === selectedKey) ?? pools?.[0] ?? null;
  const isBuy = action === 'buy';
  const side = isBuy ? 'currency' : 'company';
  const tokenIn = row && row[side];
  const tokenOut = row && (isBuy ? row.company : row.currency);
  const symbols = {
    company: config?.BASE_TOKENS_CONFIG?.company?.symbol || proposal.invalid.company.name?.replace(/^INVALID_/, ''),
    currency: config?.BASE_TOKENS_CONFIG?.currency?.symbol || proposal.invalid.currency.name?.replace(/^INVALID_/, ''),
  };
  const collateralSymbol = isBuy ? symbols.currency : symbols.company;

  const amountRaw = parseAmount(amount);
  const plan = row ? tradeSplitPlan(row, side, amountRaw ?? 0n, balances) : { steps: [], available: 0n };
  const maxAmount = plan.available;
  // The collateral split first, when the splits reach it.
  const split = plan.steps.length > 0 && plan.steps[0].node.parent === null ? plan.steps[0].amount : 0n;
  const splitsChained = plan.steps.some((step) => step.node.parent !== null);

  useEffect(() => {
    setQuote({ trade: null, quotedAt: 0, loading: false, error: null });
    if (!row?.conditional || amountRaw === null) return undefined;
    let cancelled = false;
    const timer = setTimeout(() => {
      setQuote((previous) => ({ ...previous, loading: true }));
      quoteSeerSwap({ chainId, account: address, tokenIn: tokenIn.address, tokenOut: tokenOut.address, amountInRaw: amountRaw, slippageBps })
        .then((trade) => { if (!cancelled) setQuote({ trade, quotedAt: Date.now(), loading: false, error: null }); })
        .catch((error) => { if (!cancelled) setQuote({ trade: null, quotedAt: 0, loading: false, error: describeQuoteError(error) }); });
    }, 500);
    return () => { cancelled = true; clearTimeout(timer); };
    // amountRaw is a new bigint on every render; amount is the stable input.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [row?.key, row?.conditional?.address, action, amount, slippageBps, chainId, address]);

  // The side panel scrolls by itself, so the result may land below its fold
  useEffect(() => {
    if (status.done) doneRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [status.done]);

  if (resolution?.resolved) return null;

  // Price of the company token in currency tokens, both for buys and sells.
  const tradePrice = quote.trade && amountRaw
    ? (isBuy
      ? Number(formatUnits(amountRaw, DECIMALS)) / Number(formatUnits(quote.trade.amountOut, DECIMALS))
      : Number(formatUnits(quote.trade.amountOut, DECIMALS)) / Number(formatUnits(amountRaw, DECIMALS)))
    : null;
  const poolPrice = row?.conditional?.price ?? null;
  const impact = tradePrice !== null && poolPrice ? Math.abs(tradePrice - poolPrice) / poolPrice : null;

  const blocker = !row ? null
    : !row.conditional ? `${row.label} has no ${row.company.name} / ${row.currency.name} pool yet.`
      : plan.steps.length > 0 && !router ? 'Splitting is not available: the categorical futarchy router is not deployed on this chain yet.'
        : null;
  const canTrade = !blocker && !status.busy && quote.trade && !quote.loading && amountRaw !== null && amountRaw <= maxAmount;

  const handleTrade = async () => {
    if (!walletClient || !account) {
      onConnectWallet?.();
      return;
    }
    if (requiredChain.isWrongChain) {
      setStatus({ busy: false, message: null, error: `This market is on ${requiredChain.requiredChainName}. Switch your wallet to it to continue.` });
      return;
    }
    const label = `${isBuy ? 'Buy' : 'Sell'} ${row.company.name}`;
    const report = (message) => setStatus({ busy: true, message, error: null });
    report(`${label}…`);
    try {
      const { hash, amountOut } = await tradeOutcome({
        publicClient, walletClient, account, router, leaf: row, side, collateralSymbol,
        tokenIn: tokenIn.address, tokenOut: tokenOut.address, amountIn: amountRaw,
        trade: quote.trade, quotedAt: quote.quotedAt, slippageBps,
        isSafe: isSafeConnection(walletClient),
        batch,
        onStep: (step, splitStep) => {
          if (step === 'batch') report(`${plan.steps.length > 0 ? 'Splitting and swapping' : 'Swapping'} ${tokenIn.name} for ${tokenOut.name} in one transaction…`);
          if (step === 'split') report(`Splitting ${format(splitStep.amount)} ${splitStep.sourceToken.name || collateralSymbol} into outcome tokens…`);
          if (step === 'approval') report(`Approving ${tokenIn.name}…`);
          if (step === 'swap') report(`Swapping ${tokenIn.name} for ${tokenOut.name}…`);
        },
      });
      setStatus({ busy: false, message: null, error: null, done: { isBuy, answer: row.label, amountIn: amountRaw, amountOut, hash } });
      setAmount('');
      refetch();
    } catch (error) {
      setStatus({ busy: false, message: null, error: describeRedeemError(error) });
      refetch();
    }
  };

  return (
    <section aria-labelledby="pp-cat-trade" className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4 rounded-card bg-surface p-6 shadow-elev-1 wrap-anywhere">
      <div className="flex items-center justify-between gap-2">
        <h2 id="pp-cat-trade" className="text-lead font-medium">Trade</h2>
        <span className="flex items-center gap-1.5 text-xs text-fg-2">{config?.BASE_TOKENS_CONFIG?.currency?.symbol} · <ChainDot chainId={chainId} /></span>
      </div>
      {!pools ? (
        <div aria-busy="true" aria-label="Loading pools" className="h-64 animate-pulse rounded-card bg-surface-2" />
      ) : (
        <>
          <Segmented
            label="Buy or sell"
            block
            value={action}
            onChange={setAction}
            options={[{ value: 'buy', label: 'Buy' }, { value: 'sell', label: 'Sell' }]}
          />

          <div role="radiogroup" aria-label="Answer" className="grid gap-2">
            <span className="text-caption font-medium">Answer</span>
            {pools.map((pool, i) => {
              // The wallet's tokens of this answer: what selling it spends, what buying it adds to
              const held = address && balances
                ? [[pool.company, symbols.company], [pool.currency, symbols.currency]]
                  .map(([token, symbol]) => [balances.get(token.address.toLowerCase()) ?? 0n, symbol])
                  .filter(([raw]) => raw > 0n)
                : [];
              return (
                <button
                  key={pool.key}
                  type="button"
                  role="radio"
                  aria-checked={pool.key === row.key}
                  onClick={() => onSelect?.(pool.key)}
                  className={cn(
                    'flex min-h-12 cursor-pointer items-center gap-2.5 rounded-card bg-surface-2 px-4 py-2 text-left text-ui transition-shadow duration-150',
                    pool.key === row.key ? 'bg-violet-soft shadow-[inset_0_0_0_2px_var(--violet)]' : 'hover:shadow-[inset_0_0_0_1px_var(--text-2)]',
                  )}
                >
                  <i aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: answerColor(i) }} />
                  <span className="grid min-w-0">
                    <span className="truncate">{pool.label}</span>
                    {held.length > 0 && (
                      <span className="text-xs text-fg-2">
                        You hold {held.map(([raw, symbol], k) => <Fragment key={symbol}>{k > 0 && ' · '}<span className="whitespace-nowrap font-mono tabular-nums">{format(raw)} {symbol}</span></Fragment>)}
                      </span>
                    )}
                  </span>
                  <b className="ml-auto shrink-0 font-mono font-normal tabular-nums">{pool.conditional?.price != null ? formatAnswerPrice(pool.conditional.price) : '—'}</b>
                </button>
              );
            })}
          </div>

          <div className="grid gap-2">
            <label htmlFor="pp-cat-amount" className="text-caption font-medium">Amount</label>
            <div className="flex h-12 items-center gap-2 rounded-card bg-surface-2 px-4 shadow-[inset_0_0_0_1px_var(--input-border)] focus-within:shadow-[inset_0_0_0_2px_var(--focus)]">
              <input
                id="pp-cat-amount"
                inputMode="decimal"
                autoComplete="off"
                placeholder="0.00"
                value={amount}
                onChange={(event) => setAmount(event.target.value)}
                className="h-full w-0 min-w-0 flex-1 bg-transparent font-mono text-body outline-none"
              />
              <span className="max-w-[45%] truncate text-caption text-fg-2" title={tokenIn.name}>{collateralSymbol}</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {address && (
                <button type="button" onClick={() => setAmount(formatUnits(maxAmount, DECIMALS))} className="h-8 cursor-pointer rounded-full bg-surface-2 px-3 text-caption hover:bg-surface-3">
                  Max {format(maxAmount)}
                </button>
              )}
              <span className="ml-auto text-xs text-fg-2">Slippage</span>
              {SLIPPAGE_OPTIONS_BPS.map((bps) => (
                <button
                  key={bps}
                  type="button"
                  aria-pressed={bps === slippageBps}
                  onClick={() => setSlippageBps(bps)}
                  className={cn('h-8 cursor-pointer rounded-full px-3 font-mono text-caption', bps === slippageBps ? 'bg-violet text-on-violet' : 'bg-surface-2 hover:bg-surface-3')}
                >
                  {bps / 100}%
                </button>
              ))}
            </div>
          </div>

          {blocker ? (
            <p className="rounded-card bg-surface-2 p-4 text-caption text-fg-2">{blocker}</p>
          ) : amountRaw !== null && (
            <div aria-live="polite" className="grid gap-2">
              {quote.trade && !quote.error && (
                // What each resolution leaves the wallet with: the answer's tokens if it wins; otherwise
                // the collateral split for the trade, which every other answer and Invalid give back.
                <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-card bg-line">
                  {[
                    [`If ${row.label} wins`, answerColor(pools.indexOf(row)), `${format(quote.trade.amountOut)} ${isBuy ? symbols.company : symbols.currency}`, 'Receive'],
                    ['If another answer wins', 'var(--text-2)', `${format(split)} ${collateralSymbol}`, 'Recover'],
                  ].map(([label, color, value, caption]) => (
                    <div key={caption} className="grid grid-rows-[1fr_auto_auto] justify-items-center gap-1 bg-surface-2 p-3 text-center">
                      <dt className="self-end text-caption text-fg-2"><i aria-hidden className="mr-2 inline-block size-2 rounded-full align-middle" style={{ background: color }} />{label}</dt>
                      <dd className="font-mono tabular-nums">{value}</dd>
                      <dd className="text-xs text-fg-2">{caption}</dd>
                    </div>
                  ))}
                </dl>
              )}
              {quote.trade && !quote.error && amountRaw > split && (
                <p className="text-xs leading-snug text-fg-2">
                  {format(amountRaw - split)} of the amount comes from outcome tokens you hold, which are not split from {collateralSymbol} and may return nothing if another answer wins.
                </p>
              )}
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2 rounded-card bg-surface-2 p-4 text-caption [&_dd]:text-right [&_dd]:font-mono [&_dd]:tabular-nums [&_dt]:text-fg-2">
                {quote.loading && !quote.trade ? <dt className="col-span-2">Getting a quote…</dt> : quote.error ? (
                  <dt className="col-span-2 text-neg!">{quote.error}</dt>
                ) : quote.trade && (
                  <>
                    <dt>Minimum</dt>
                    <dd>
                      {format(quote.trade.minimumAmountOut())} {isBuy ? symbols.company : symbols.currency}
                      <span className="block font-sans text-xs text-fg-2">conditional on {row.label} winning</span>
                    </dd>
                    <dt>Price</dt>
                    <dd>{formatPrice(tradePrice)} {symbols.currency}</dd>
                    {impact !== null && (
                      <>
                        <dt>Price impact</dt>
                        <dd className={impact > 0.05 ? 'text-neg' : ''}>{(impact * 100).toFixed(2)}%</dd>
                      </>
                    )}
                  </>
                )}
                {splitsChained && (
                  <dt className="col-span-2">The split continues into the follow-up question&apos;s answers.</dt>
                )}
                {amountRaw > maxAmount && address && <dt className="col-span-2 text-neg!">Not enough {tokenIn.name} or {collateralSymbol}.</dt>}
              </dl>
            </div>
          )}

          <Button variant="primary" block disabled={!!address && !canTrade} onClick={handleTrade}>
            {!address ? 'Connect wallet' : `${isBuy ? 'Buy' : 'Sell'} ${symbols.company} conditional on ${row.label}`}
          </Button>

          {/* Stays mounted so screen readers announce each step and the result */}
          <p role="status" className={cn('text-xs text-fg-2 empty:hidden', status.done && 'sr-only')}>{status.message || (status.done ? 'Trade done.' : null)}</p>
          {status.error && <Notice tone="neg" title="Trade failed">{status.error}</Notice>}
          {status.done && (() => {
            const { isBuy: bought, answer, amountIn, amountOut, hash } = status.done;
            const [company, currency] = bought ? [amountOut, amountIn] : [amountIn, amountOut];
            // amountOut is null when the receipt could not be read
            const known = amountOut !== null && amountOut > 0n;
            const price = known ? Number(formatUnits(currency, DECIMALS)) / Number(formatUnits(company, DECIMALS)) : null;
            return (
              <div ref={doneRef} className="relative">
                <Notice tone="pos" title="Trade done" className="pr-10">
                  <p>
                    You {bought ? 'bought' : 'sold'} {(known || !bought) && `${format(company)} `}{symbols.company} conditional on {answer}
                    {known && <span className="block text-xs text-fg-2">{bought ? 'for' : 'and received'} {format(currency)} {symbols.currency} · price {formatPrice(price)} {symbols.currency}</span>}
                  </p>
                  <span className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
                    <button type="button" onClick={() => document.getElementById('pp-cat-positions')?.scrollIntoView({ block: 'start', behavior: 'smooth' })} className="font-medium text-link hover:underline">
                      View your positions
                    </button>
                    <a href={getExplorerTxUrl(chainId, hash)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-link no-underline hover:underline">
                      View transaction <Icon name="external-link" size={12} />
                    </a>
                  </span>
                </Notice>
                <button type="button" aria-label="Close" onClick={() => setStatus((s) => ({ ...s, done: null }))} className="absolute top-2 right-2 grid size-8 place-items-center rounded-full text-fg-2 hover:bg-pos-soft hover:text-fg">
                  <Icon name="x" size={14} />
                </button>
              </div>
            );
          })()}
        </>
      )}
    </section>
  );
};

export default CategoricalTradePanel;
