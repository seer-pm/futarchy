import { Fragment, useEffect, useRef, useState } from 'react';
import { formatUnits, parseUnits } from 'viem';
import { useAccount, usePublicClient, useWalletClient } from 'wagmi';
import { useAtomicBatch } from '../../../hooks/useAtomicBatch';
import { useRequiredChain } from '../../../hooks/useChainValidation';
import { useSafeConnection } from '../../../hooks/useSafeConnection';
import { CHANCE_TOLERANCE, chancePrice, chanceReference, guidedOutcomes, guidedTrade, withinTolerance } from '../../../utils/guidedTrade';
import { tradeOutcome } from '../../../utils/outcomeTrade';
import { formatWith } from '../../../utils/precisionFormatter';
import { tradeSplitPlan } from '../../../utils/proposalFamily';
import { formatSmallPrice, priceTitle } from '../../../utils/smallPrice';
import { CATEGORICAL_ROUTER_BY_CHAIN } from '../../../utils/proposalOutcomes';
import { describeRedeemError } from '../../../utils/redeemPlan';
import { quoteSeerSwap } from '../../../utils/seerSwap';
import { describeQuoteError } from '../../../utils/txErrors';
import { Button, ChainDot, Icon, Notice, Segmented, cn } from '@seer-pm/ui-kit';
import { getExplorerTxUrl } from '../../debug/constants/chainConfig';
import { answerColor } from './answerColor';
import HolderCard from './HolderCard';
import { formatPrice as formatAnswerPrice } from '../home/parts';

// Outcome tokens are wrapped with 18 decimals by both futarchy factories.
const DECIMALS = 18;
const SLIPPAGE_OPTIONS_BPS = [50, 100, 300];
// The tab the reader last chose, for every categorical market
const TAB_STORAGE_KEY = 'futarchy:categorical-trade-tab';

// Four significant digits: a company token can be worth 0.02 of the currency,
// or 0.000005 (smallPrice.js).
const formatPrice = (value) => (value !== 0 && Math.abs(value) < 0.001 ? formatSmallPrice(value) : String(Number(value.toPrecision(4))));
const toNumber = (raw) => Number(formatUnits(raw ?? 0n, DECIMALS));
const format = (raw) => formatWith(toNumber(raw), 'balance');
const pct = (value) => `${(value * 100).toFixed(Math.abs(value) < 0.1 ? 1 : 0)}%`;
const times = (value) => `${value.toFixed(2)}×`;

/**
 * Whether an answer's prediction pool takes a chance trade: a quote of
 * `reference` (guidedTrade.js chanceReference) averages no more than CHANCE_TOLERANCE worse than the
 * answer's chance; null when the quote fails, which says nothing of the pool.
 */
async function chanceOffered(intent, row, reference, chainId, account) {
  const { tokenIn, tokenOut } = guidedTrade(intent, row);
  try {
    const trade = await quoteSeerSwap({ chainId, account, tokenIn: tokenIn.address, tokenOut: tokenOut.address, amountInRaw: reference, slippageBps: 50 });
    return withinTolerance(intent, chancePrice(intent, reference, trade.amountOut), row.chance);
  } catch {
    return null;
  }
}

// Chance trades are offered for the main question's answers that have a prediction pool.
const hasChancePool = (row) => !!row?.prediction && row.node.parent === null && row.chance > 0;

const parseAmount = (value) => {
  try {
    const raw = parseUnits(String(value).trim(), DECIMALS);
    return raw > 0n ? raw : null;
  } catch {
    return null;
  }
};

/**
 * Trades one answer of a categorical market, in two tabs that share the
 * answer and the amounts:
 *   - Buy/Sell: buy that answer's company token with its currency token in
 *     its conditional pool, or sell it;
 *   - Guided: the same trades, chosen from what the reader expects of the
 *     company token if the answer wins, plus buying or selling the answer's
 *     chance in its prediction pool (utils/guidedTrade.js).
 * The shortfall of the token spent is split from the collateral first,
 * through every question above the answer when it belongs to a follow-up
 * question (utils/proposalFamily.js). Above the panel, a wallet holding the
 * company token gets the best price an answer pays for it (HolderCard.jsx).
 */
const CategoricalTradePanel = ({ categorical, config, address, selectedKey, onSelect, onConnectWallet, onViewPositions }) => {
  const { proposal, pools, balances, resolution, spot, refetch } = categorical;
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

  // Guided until the reader chooses; the choice is remembered
  const [tab, setTab] = useState('guided');
  const [action, setAction] = useState('buy');
  const [intent, setIntent] = useState('buyPnk');
  // One amount per collateral: the company token for selling it, the currency token otherwise
  const [amounts, setAmounts] = useState({ company: '', currency: '' });
  const [slippageBps, setSlippageBps] = useState(SLIPPAGE_OPTIONS_BPS[0]);
  const [quote, setQuote] = useState({ trade: null, quotedAt: 0, loading: false, error: null });
  // Per answer key: {pools, reference, checking, buyChance, sellChance} (chanceOffered, null until known).
  // pools, reference: what the last check ran with, so a refetch or a new
  // reference checks again while the last result stays shown
  const [chanceChecks, setChanceChecks] = useState({});
  // done: the last trade's result, shown until closed or the next trade
  const [status, setStatus] = useState({ busy: false, message: null, error: null, done: null });
  const doneRef = useRef(null);
  const amountRef = useRef(null);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(TAB_STORAGE_KEY);
      if (saved === 'guided' || saved === 'buysell') setTab(saved);
    } catch {
      // Storage blocked: Guided it is
    }
  }, []);

  const row = pools?.find((pool) => pool.key === selectedKey) ?? pools?.[0] ?? null;
  const guided = tab === 'guided';
  const check = row ? chanceChecks[row.key] : undefined;
  // Neither chance trade is known yet: first check running, or every check so far failed to quote
  const chancePending = hasChancePool(row) && typeof check?.buyChance !== 'boolean' && typeof check?.sellChance !== 'boolean';
  // A chance option shows once the pool takes the reference trade, not while it is checked
  const chanceShown = (k) => hasChancePool(row) && check?.[k] === true;
  const kind = !guided ? (action === 'buy' ? 'buyPnk' : 'sellPnk') : intent;
  const isChance = kind.endsWith('Chance');
  // A chance chosen for an answer whose pool cannot take it is not swapped for another trade
  const chanceUnavailable = guided && isChance && !chanceShown(kind);
  const isBuy = kind === 'buyPnk' || kind === 'buyChance';
  const trade = row ? guidedTrade(kind, row) : null;
  const side = trade?.split ?? 'currency';
  const tokenIn = trade?.tokenIn;
  const tokenOut = trade?.tokenOut;
  const symbols = {
    company: config?.BASE_TOKENS_CONFIG?.company?.symbol || proposal.invalid.company.name?.replace(/^INVALID_/, ''),
    currency: config?.BASE_TOKENS_CONFIG?.currency?.symbol || proposal.invalid.currency.name?.replace(/^INVALID_/, ''),
  };
  // The chance check's trade: about $30 of the collateral, whatever it is
  const reference = chanceReference(spot?.currencyUsd, symbols.currency);
  const unit = trade?.unit ?? 'currency';
  const collateralSymbol = symbols[unit];
  const tokenInName = tokenIn?.name || collateralSymbol;
  const tokenOutName = tokenOut?.name || symbols.currency;
  const amount = amounts[unit];
  const setAmount = (value) => setAmounts((previous) => ({ ...previous, [unit]: value }));

  const amountRaw = parseAmount(amount);
  const plan = !row ? { steps: [], available: 0n }
    : trade.split ? tradeSplitPlan(row, side, amountRaw ?? 0n, balances)
      : { steps: [], available: balances?.get(tokenIn.address.toLowerCase()) ?? 0n };
  const maxAmount = plan.available;
  // The collateral split first, when the splits reach it.
  const split = plan.steps.length > 0 && plan.steps[0].node.parent === null ? plan.steps[0].amount : 0n;
  const splitsChained = plan.steps.some((step) => step.node.parent !== null);

  // Check the selected answer's prediction pool for both chance trades, again after a refetch;
  // the last result stays until the new one is in, and a quote that fails keeps it
  useEffect(() => {
    if (!guided || !hasChancePool(row) || (check?.pools === pools && check?.reference === reference)) return undefined;
    const key = row.key;
    let cancelled = false;
    setChanceChecks((previous) => ({ ...previous, [key]: { buyChance: null, sellChance: null, ...previous[key], pools, reference, checking: true } }));
    Promise.all(['buyChance', 'sellChance'].map((k) => chanceOffered(k, row, reference, chainId, address)))
      .then(([buyChance, sellChance]) => {
        if (cancelled) return;
        setChanceChecks((previous) => ({ ...previous, [key]: {
          pools, reference, checking: false, buyChance: buyChance ?? previous[key].buyChance, sellChance: sellChance ?? previous[key].sellChance,
        } }));
      });
    return () => {
      // A check left unfinished runs again the next time the answer is shown
      cancelled = true;
      setChanceChecks((previous) => (previous[key]?.checking ? { ...previous, [key]: { ...previous[key], pools: null, checking: false } } : previous));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [guided, row?.key, pools, String(reference), chainId]);

  useEffect(() => {
    setQuote({ trade: null, quotedAt: 0, loading: false, error: null });
    const pooled = isChance ? chanceShown(kind) : row?.conditional;
    if (!pooled || amountRaw === null) return undefined;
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
  }, [row?.key, row?.conditional?.address, kind, amount, slippageBps, chainId, address, isChance && chanceShown(kind)]);

  // The side panel scrolls by itself, so the result may land below its fold
  useEffect(() => {
    if (status.done) doneRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [status.done]);

  if (resolution?.resolved) return null;

  // Price of the company token in currency tokens, both for buys and sells;
  // for a chance trade, the collateral paid or received per answer token.
  const tradePrice = quote.trade && amountRaw
    ? (isBuy
      ? toNumber(amountRaw) / toNumber(quote.trade.amountOut)
      : toNumber(quote.trade.amountOut) / toNumber(amountRaw))
    : null;
  const poolPrice = isChance ? row?.chance ?? null : row?.conditional?.price ?? null;
  const impact = tradePrice !== null && poolPrice ? Math.abs(tradePrice - poolPrice) / poolPrice : null;
  // The company token's price if the answer wins, against today's
  const spotMultiple = spot && tradePrice !== null && !isChance ? tradePrice / spot.price : null;
  // The quoter may route a chance trade elsewhere than the checked pool: the quote itself has to pass too
  const chanceQuoteWorse = isChance && quote.trade && tradePrice !== null && !withinTolerance(kind, tradePrice, row.chance);

  const blocker = !row ? null
    : chanceUnavailable ? (!hasChancePool(row)
      ? (row.node.parent !== null
        ? `Chance trades are offered only for the main question's answers. Choose another option.`
        : `${row.label} has no ${row.currency.name} / ${symbols.currency} prediction pool. Choose another option.`)
      : check?.[kind] !== false ? `Checking ${row.label}'s prediction pool…`
      : `${row.label}'s prediction pool is too thin: a ${format(reference)} ${symbols.currency} trade would pay more than ${pct(CHANCE_TOLERANCE)} worse than the ${pct(row.chance ?? 0)} chance. Choose another option.`)
      : !isChance && !row.conditional ? `${row.label} has no ${row.company.name} / ${row.currency.name} pool yet.`
        : plan.steps.length > 0 && !router ? 'Splitting is not available: the categorical futarchy router is not deployed on this chain yet.'
          : null;
  const canTrade = !blocker && !status.busy && quote.trade && !quote.loading && !chanceQuoteWorse && amountRaw !== null && amountRaw <= maxAmount;

  const switchTab = (next) => {
    if (next === tab) return;
    // The trade direction carries over between Buy/Sell and the company token's intents
    if (next === 'buysell' && (kind === 'buyPnk' || kind === 'sellPnk')) setAction(kind === 'buyPnk' ? 'buy' : 'sell');
    if (next === 'guided') setIntent(action === 'buy' ? 'buyPnk' : 'sellPnk');
    setTab(next);
    try {
      window.localStorage.setItem(TAB_STORAGE_KEY, next);
    } catch {
      // Storage blocked: the choice lasts for this page
    }
  };

  // From the holder card: fill the sale in, in the Guided tab, for the reader to review
  const setUpSale = (key, amountIn) => {
    setTab('guided');
    setIntent('sellPnk');
    onSelect?.(key);
    setAmounts((previous) => ({ ...previous, company: formatUnits(amountIn, DECIMALS) }));
    // The form sits below the card, often past the fold of the page or of the
    // side panel. Next frame: from Buy/Sell, the Guided form renders taller
    requestAnimationFrame(() => amountRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
  };

  const LABELS = {
    buyPnk: `Buy ${symbols.company} if ${row?.label} wins`,
    sellPnk: `Sell ${symbols.company} if ${row?.label} wins`,
    buyChance: `Buy ${row?.label}'s chance`,
    sellChance: `Sell ${row?.label}'s chance`,
  };

  const handleTrade = async () => {
    if (!walletClient || !account) {
      onConnectWallet?.();
      return;
    }
    if (requiredChain.isWrongChain) {
      setStatus({ busy: false, message: null, error: `This market is on ${requiredChain.requiredChainName}. Switch your wallet to it to continue.` });
      return;
    }
    const label = isChance ? LABELS[kind] : `${isBuy ? 'Buy' : 'Sell'} ${row.company.name}`;
    const report = (message) => setStatus({ busy: true, message, error: null });
    report(`${label}…`);
    try {
      const { hash, amountOut } = await tradeOutcome({
        publicClient, walletClient, account, router, leaf: trade.split ? row : null, side, collateralSymbol,
        tokenIn: tokenIn.address, tokenOut: tokenOut.address, amountIn: amountRaw,
        trade: quote.trade, quotedAt: quote.quotedAt, slippageBps,
        isSafe: isSafeConnection(walletClient),
        batch,
        onStep: (step, splitStep) => {
          if (step === 'batch') report(`${plan.steps.length > 0 ? 'Splitting and swapping' : 'Swapping'} ${tokenInName} for ${tokenOutName} in one transaction…`);
          if (step === 'split') report(`Splitting ${format(splitStep.amount)} ${splitStep.sourceToken.name || collateralSymbol} into outcome tokens…`);
          if (step === 'approval') report(`Approving ${tokenInName}…`);
          if (step === 'swap') report(`Swapping ${tokenInName} for ${tokenOutName}…`);
        },
      });
      setStatus({ busy: false, message: null, error: null, done: { kind, answer: row.label, amountIn: amountRaw, amountOut, hash, inName: tokenInName, outName: tokenOutName } });
      setAmount('');
      refetch();
    } catch (error) {
      setStatus({ busy: false, message: null, error: describeRedeemError(error) });
      refetch();
    }
  };

  const outUnit = kind === 'buyPnk' ? 'company' : 'currency';
  const answerIndex = pools ? pools.indexOf(row) : 0;

  // What each resolution leaves the wallet with (guidedOutcomes): Buy/Sell shows
  // the answer winning and another winning, Guided adds Invalid and compares with today.
  const cells = (() => {
    if (!quote.trade || quote.error || amountRaw === null || blocker) return null;
    const out = quote.trade.amountOut;
    const { win, other, invalid } = guidedOutcomes(kind, { amountIn: amountRaw, amountOut: out, heldIn: amountRaw - split });
    const [a, o] = [toNumber(amountRaw), toNumber(out)];
    const value = ({ amount: raw, unit: u }) => `${format(raw)} ${symbols[u]}`;
    const winCell = [`If ${row.label} wins`, answerColor(answerIndex), value(win)];
    const otherLabel = 'If another answer wins';
    if (!guided) {
      return [
        [...winCell, spotMultiple !== null ? `Receive · price ${times(spotMultiple)} today` : 'Receive'],
        [otherLabel, 'var(--text-2)', value(other), 'Recover'],
      ];
    }
    let winCaption;
    let winTone = '';
    let otherCaption = other.amount === amountRaw ? `Your ${collateralSymbol} back` : other.amount > 0n ? `Only the ${collateralSymbol} split` : 'Your tokens pay nothing';
    let otherTone = other.amount < amountRaw ? 'text-neg' : '';
    if (kind === 'sellPnk') {
      winCaption = spot ? `${times(o / (a * spot.price))} today's value` : 'Receive';
      winTone = spot && o / (a * spot.price) > 1.05 ? 'text-pos' : '';
    } else if (kind === 'buyPnk') {
      winCaption = spot ? `${formatWith(a / spot.price, 'balance')} if bought today` : 'Receive';
      winTone = spot && o < (a / spot.price) * 0.9 ? 'text-neg' : '';
    } else if (kind === 'buyChance') {
      [winCaption, winTone] = [`${times(o / a)} your ${format(amountRaw)}`, 'text-pos'];
      [otherCaption, otherTone] = [`You lose ${format(amountRaw)}`, 'text-neg'];
    } else {
      [winCaption, winTone] = [`You lose ${format(amountRaw > out ? amountRaw - out : 0n)}`, 'text-neg'];
      // Answer tokens already held are not split: only the sale and the new split come back
      [otherCaption, otherTone] = split === amountRaw
        ? [`+${format(out)} on your ${format(amountRaw)}`, 'text-pos']
        : [`${format(out)} from the sale + ${format(split)} split`, ''];
    }
    return [
      [...winCell, winCaption, winTone],
      [otherLabel, 'var(--text-2)', value(other), otherCaption, otherTone],
      ['If Invalid', 'var(--text-2)', value(invalid), otherCaption, otherTone],
    ];
  })();

  // Guided: what the trade means, against today's price or the answer's chance
  const guidance = (() => {
    if (!guided || !cells || tradePrice === null) return null;
    const X = row.label;
    if (kind === 'sellPnk' && spotMultiple !== null) {
      if (spotMultiple > 1.05) return <>The market pays <b className="font-medium text-fg">{times(spotMultiple)}</b> today&apos;s price for {symbols.company} if {X} wins. You come out ahead unless {symbols.company} rises more than {pct(spotMultiple - 1)} if {X} wins.{split > 0n && <> The {format(split)} {symbols.company} split stays locked until the question resolves.</>}</>;
      if (spotMultiple < 0.95) return <>The market pays less than today&apos;s price for {symbols.company} if {X} wins ({times(spotMultiple)}). Selling here pays off only if {symbols.company} falls further than that if {X} wins.</>;
      return <>The market pays about today&apos;s price for {symbols.company} if {X} wins, so selling here gains little.</>;
    }
    if (kind === 'buyPnk' && spotMultiple !== null) {
      return <>{symbols.company} if {X} wins costs <b className="font-medium text-fg">{times(spotMultiple)}</b> today&apos;s price. You come out ahead only if {symbols.company} ends up worth more than that if {X} wins.</>;
    }
    if (kind === 'buyChance') return <>You pay an average of {pct(tradePrice)} for each {symbols.currency} {X} would pay out. Worth it if you think {X}&apos;s chance is higher than {pct(tradePrice)}. Invalid pays nothing.</>;
    if (kind === 'sellChance') return <>You sell {X}&apos;s chance at {pct(tradePrice)}. Worth it if you think it is lower than that.{split > 0n && <> The {format(split)} {symbols.currency} split stays locked until the question resolves.</>}</>;
    return null;
  })();

  const intentOption = (value, title, caption) => (
    <button
      key={value}
      type="button"
      role="radio"
      aria-checked={kind === value}
      onClick={() => setIntent(value)}
      className={cn(
        'grid min-w-0 cursor-pointer content-start gap-0.5 rounded-card bg-surface-2 px-3 py-2.5 text-left transition-shadow duration-150',
        kind === value ? 'bg-violet-soft shadow-[inset_0_0_0_2px_var(--violet)]' : 'hover:shadow-[inset_0_0_0_1px_var(--text-2)]',
      )}
    >
      <span className="text-ui leading-snug">{title}</span>
      <span className="text-xs text-fg-2">{caption}</span>
    </button>
  );
  const chanceCaption = (verb) => `${verb} the ${pct(row.chance)} chance`;

  return (
    <>
      {address && pools && (
        <HolderCard
          proposal={proposal}
          pools={pools}
          balances={balances}
          spot={spot}
          symbols={symbols}
          chainId={chainId}
          address={address}
          onSetUp={setUpSale}
        />
      )}
      <section aria-labelledby="pp-cat-trade" className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4 rounded-card bg-surface p-6 shadow-elev-1 wrap-anywhere">
        <div className="flex items-center justify-between gap-2">
          <h2 id="pp-cat-trade" className="text-lead font-medium">Trade</h2>
          <span className="flex items-center gap-1.5 text-xs text-fg-2">{config?.BASE_TOKENS_CONFIG?.currency?.symbol} · <ChainDot chainId={chainId} /></span>
        </div>
        {!pools ? (
          <div aria-busy="true" aria-label="Loading pools" className="h-64 animate-pulse rounded-card bg-surface-2" />
        ) : (
          <>
            <div role="tablist" aria-label="Trade mode" className="-mt-1 grid grid-cols-2 border-b border-line">
              {[['guided', 'Guided'], ['buysell', 'Buy/Sell']].map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  role="tab"
                  aria-selected={tab === value}
                  onClick={() => switchTab(value)}
                  className={cn(
                    '-mb-px h-10 cursor-pointer border-b-2 text-ui transition-colors duration-150',
                    tab === value ? 'border-violet font-medium text-fg' : 'border-transparent text-fg-2 hover:text-fg',
                  )}
                >
                  {label}
                </button>
              ))}
            </div>

            {!guided && (
              <Segmented
                label="Buy or sell"
                block
                value={action}
                onChange={setAction}
                options={[{ value: 'buy', label: 'Buy' }, { value: 'sell', label: 'Sell' }]}
              />
            )}

            <div role="radiogroup" aria-label="Answer" className="grid gap-2">
              <span className="text-caption font-medium">Answer</span>
              {pools.map((pool, i) => {
                // The wallet's tokens of this answer: what selling it spends, what buying it adds to
                const held = address && balances
                  ? [[pool.company, symbols.company], [pool.currency, symbols.currency]]
                    .map(([token, symbol]) => [balances.get(token.address.toLowerCase()) ?? 0n, symbol])
                    .filter(([raw]) => raw > 0n)
                  : [];
                const price = pool.conditional?.price ?? null;
                const premium = spot && price !== null ? price / spot.price - 1 : null;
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
                    {guided && isChance ? (
                      <span className="ml-auto shrink-0 text-right font-mono tabular-nums">
                        {pool.chance != null ? pct(pool.chance) : '—'}
                        <span className="block font-sans text-xs text-fg-2">chance</span>
                      </span>
                    ) : (
                      <span className="ml-auto shrink-0 text-right">
                        <b className="font-mono font-normal tabular-nums" title={price !== null ? String(price) : undefined}>{price !== null ? formatAnswerPrice(price) : '—'}</b>
                        {premium !== null && (
                          <span className={cn('block text-xs', premium > 0.1 ? 'text-pos' : 'text-fg-2')}>
                            {premium >= 0 ? '+' : '−'}{pct(Math.abs(premium))} vs today
                          </span>
                        )}
                      </span>
                    )}
                  </button>
                );
              })}
              {spot && (
                <p className="text-xs text-fg-2">
                  {symbols.company} today: <span className="font-mono tabular-nums" title={String(spot.price)}>{formatAnswerPrice(spot.price)}</span> {symbols.currency} · {spot.source === 'GeckoTerminal' ? 'GeckoTerminal' : 'on-chain pool'}
                </p>
              )}
            </div>

            {guided && (
              <div className="grid gap-2">
                <span className="text-caption font-medium">What do you think?</span>
                <div role="radiogroup" aria-label="What do you think?" className="grid grid-cols-2 gap-2">
                  <span className="col-span-2 text-xs text-fg-2">If {row.label} wins, {symbols.company} will be worth…</span>
                  {intentOption('buyPnk', 'More than the market says', `Buy ${symbols.company} if ${row.label} wins`)}
                  {intentOption('sellPnk', 'Less than the market says', `Sell ${symbols.company} if ${row.label} wins`)}
                  {(chanceShown('buyChance') || chanceShown('sellChance')) && (
                    <span className="col-span-2 mt-1 text-xs text-fg-2">Will {row.label} win?</span>
                  )}
                  {chancePending && !isChance && (
                    <span className="col-span-2 mt-1 text-xs text-fg-2">Checking {row.label}&apos;s prediction pool…</span>
                  )}
                  {chanceShown('buyChance') && intentOption('buyChance', row.label, chanceCaption('Buy'))}
                  {chanceShown('sellChance') && intentOption('sellChance', 'Another answer', chanceCaption('Sell'))}
                </div>
                <p className="text-xs leading-snug text-fg-2">
                  Want {row.label} to win? Trading here does not pick the answer. It shows what the market expects {symbols.company} to be worth under each one, and pays only if you are right about that.
                </p>
              </div>
            )}

            <div ref={amountRef} className="grid gap-2">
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
                <span className="max-w-[45%] truncate text-caption text-fg-2" title={tokenInName}>{collateralSymbol}</span>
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
                {cells && (
                  // Three cells: the answer winning spans the top row, the others share the second
                  <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-card bg-line">
                    {cells.map(([label, color, value, caption, tone], i) => (
                      <div key={label} className={cn('grid grid-rows-[1fr_auto_auto] justify-items-center gap-1 bg-surface-2 p-3 text-center', cells.length === 3 && i === 0 && 'col-span-2')}>
                        <dt className="self-end text-caption text-fg-2"><i aria-hidden className="mr-2 inline-block size-2 rounded-full align-middle" style={{ background: color }} />{label}</dt>
                        <dd className={cn('font-mono tabular-nums', tone)}>{value}</dd>
                        <dd className="text-xs text-fg-2">{caption}</dd>
                      </div>
                    ))}
                  </dl>
                )}
                {cells && trade.split && amountRaw > split && (
                  <p className="text-xs leading-snug text-fg-2">
                    {format(amountRaw - split)} of the amount comes from outcome tokens you hold, which are not split from {collateralSymbol} and may return nothing if another answer wins.
                  </p>
                )}
                {guidance && <p className="text-xs leading-snug text-fg-2">{guidance}</p>}
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2 rounded-card bg-surface-2 p-4 text-caption [&_dd]:text-right [&_dd]:font-mono [&_dd]:tabular-nums [&_dt]:text-fg-2">
                  {quote.loading && !quote.trade ? <dt className="col-span-2">Getting a quote…</dt> : quote.error ? (
                      <dt className="col-span-2 text-neg!">{quote.error}</dt>
                    ) : quote.trade && (
                      <>
                        <dt>Minimum</dt>
                        <dd>
                          {format(quote.trade.minimumAmountOut())} {symbols[outUnit]}
                          {kind !== 'sellChance' && <span className="block font-sans text-xs text-fg-2">conditional on {row.label} winning</span>}
                        </dd>
                        <dt>{isChance ? 'Average price' : 'Price'}</dt>
                        <dd>
                          {isChance ? pct(tradePrice) : <span title={priceTitle(tradePrice)}>{formatPrice(tradePrice)} {symbols.currency}</span>}
                          {isChance && <span className="block font-sans text-xs text-fg-2">chance {pct(row.chance)}</span>}
                        </dd>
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
                  {chanceQuoteWorse && (
                    <dt className="col-span-2 text-neg!">
                      This trade averages {pct(tradePrice)}, more than {pct(CHANCE_TOLERANCE)} worse than the displayed {pct(row.chance)} chance. Try a smaller amount.
                    </dt>
                  )}
                  {amountRaw !== null && amountRaw > plan.available && address && <dt className="col-span-2 text-neg!">Not enough {tokenInName === collateralSymbol ? collateralSymbol : `${tokenInName} or ${collateralSymbol}`}.</dt>}
                </dl>
              </div>
            )}

            <Button variant="primary" block disabled={!!address && !canTrade} onClick={handleTrade}>
              {!address ? 'Connect wallet' : guided ? LABELS[kind] : `${isBuy ? 'Buy' : 'Sell'} ${symbols.company} conditional on ${row.label}`}
            </Button>

            {/* Stays mounted so screen readers announce each step and the result */}
            <p role="status" className={cn('text-xs text-fg-2 empty:hidden', status.done && 'sr-only')}>{status.message || (status.done ? 'Trade done.' : null)}</p>
            {status.error && <Notice tone="neg" title="Trade failed">{status.error}</Notice>}
            {status.done && (() => {
              const { kind: doneKind, answer, amountIn, amountOut, hash, inName, outName } = status.done;
              // amountOut is null when the receipt could not be read
              const known = amountOut !== null && amountOut > 0n;
              let summary;
              if (doneKind === 'buyChance' || doneKind === 'sellChance') {
                summary = (
                  <p>
                    You {doneKind === 'buyChance' ? 'bought' : 'sold'} {answer}&apos;s chance
                    <span className="block text-xs text-fg-2">{format(amountIn)} {inName}{known && ` for ${format(amountOut)} ${outName}`}</span>
                  </p>
                );
              } else {
                const bought = doneKind === 'buyPnk';
                const [company, currency] = bought ? [amountOut, amountIn] : [amountIn, amountOut];
                const price = known ? toNumber(currency) / toNumber(company) : null;
                summary = (
                  <p>
                    {/* What the trade gave is the answer's token: it pays only if the answer wins */}
                    You {bought ? 'bought' : 'sold'} {(known || !bought) && `${format(company)} `}{symbols.company} {bought ? `if ${answer} wins` : `conditional on ${answer}`}
                    {known && (
                      <span className="block text-xs text-fg-2">
                        {bought ? 'for' : 'and received'} {format(currency)} {symbols.currency}{!bought && ` if ${answer} wins`} · price <span title={priceTitle(price)}>{formatPrice(price)}</span> {symbols.currency}
                      </span>
                    )}
                  </p>
                );
              }
              return (
                <div ref={doneRef} className="relative">
                  <Notice tone="pos" title="Trade done" className="pr-10">
                    {summary}
                    <span className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
                      <button type="button" onClick={onViewPositions} className="font-medium text-link hover:underline">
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
    </>
  );
};

export default CategoricalTradePanel;
