import { Fragment, useEffect, useState } from 'react';
import { formatUnits } from 'viem';
import { formatWith } from '../../../utils/precisionFormatter';
import { tradeSplitPlan } from '../../../utils/proposalFamily';
import { quoteSeerSwap } from '../../../utils/seerSwap';
import { Button } from '@seer-pm/ui-kit';

const DECIMALS = 18;
// The card shows when an answer pays at least this much over spot.
const HOLDER_MIN_MULTIPLE = 1.1;

const toNumber = (raw) => Number(formatUnits(raw ?? 0n, DECIMALS));
const format = (raw) => formatWith(toNumber(raw), 'balance');
const pct = (value) => `${(value * 100).toFixed(Math.abs(value) < 0.1 ? 1 : 0)}%`;

/**
 * For a wallet holding the company token: the answer whose conditional pool
 * pays the most for all of it, when that beats today's price by
 * HOLDER_MIN_MULTIPLE. "Set up this sale" fills the Guided tab with it.
 */
export default function HolderCard({ proposal, pools, balances, spot, symbols, chainId, address, onSetUp }) {
  const held = balances?.get(proposal.companyToken.toLowerCase()) ?? 0n;
  const [best, setBest] = useState(null);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    setBest(null);
    if (held === 0n || !spot || !pools) return undefined;
    let cancelled = false;
    const tradable = pools.filter((row) => row.conditional);
    Promise.all(tradable.map((row) => quoteSeerSwap({
      chainId, account: address, tokenIn: row.company.address, tokenOut: row.currency.address, amountInRaw: held, slippageBps: 50,
    }).then((trade) => ({ row, amountOut: trade.amountOut })).catch(() => null)))
      .then((quotes) => {
        if (cancelled) return;
        const found = quotes.filter(Boolean).sort((a, b) => (b.amountOut > a.amountOut ? 1 : -1))[0];
        setBest(found ?? null);
      });
    return () => { cancelled = true; };
    // pools change identity on every refetch; the answers' prices and the balance decide the quotes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [held, spot?.price, pools?.map((row) => `${row.key}:${row.conditional?.price}`).join(), chainId, address]);

  if (dismissed || !best || !spot) return null;
  const today = toNumber(held) * spot.price;
  const multiple = toNumber(best.amountOut) / today;
  if (!(multiple >= HOLDER_MIN_MULTIPLE)) return null;
  const answer = best.row.label;
  // The sale spends the answer's company token the wallet already holds first; only the rest is split
  const plan = tradeSplitPlan(best.row, 'company', held, balances);
  const split = plan.steps.length > 0 && plan.steps[0].node.parent === null ? plan.steps[0].amount : 0n;
  return (
    <section aria-label={`Offer for your ${symbols.company}`} className="grid min-w-0 gap-3 rounded-card bg-surface p-5 shadow-elev-1 wrap-anywhere">
      <span className="text-xs text-fg-2">For your wallet</span>
      <p className="text-ui">The market pays <b className="font-medium">{multiple.toFixed(2)}×</b> for your {symbols.company} if {answer} wins</p>
      {/* Labels wrap on the left, values stay on one line on the right */}
      <dl className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-2 text-caption">
        {[
          ['You hold', `${format(held)} ${symbols.company}`, `${formatWith(today, 'balance')} ${symbols.currency} today`],
          [`If ${answer} wins`, `${format(best.amountOut)} ${symbols.currency}`],
          ['If another answer or Invalid', `${format(split)} ${symbols.company} back`],
        ].map(([term, value, note]) => (
          <Fragment key={term}>
            <dt className="text-fg-2">{term}</dt>
            <dd className="whitespace-nowrap text-right font-mono tabular-nums">
              {value}
              {note && <span className="block font-sans text-xs text-fg-2">{note}</span>}
            </dd>
          </Fragment>
        ))}
      </dl>
      {split < held && (
        <p className="text-xs leading-snug text-fg-2">
          {format(held - split)} of it comes from {best.row.company.name} you already hold, which is not split from {symbols.company} and returns nothing if another answer wins.
        </p>
      )}
      <p className="text-xs leading-snug text-fg-2">
        {split > 0n && <>The {format(split)} {symbols.company} split stays locked until the question resolves. </>}If {answer} wins and {symbols.company} rises more than {pct(multiple - 1)}, keeping it would have paid more.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" onClick={() => onSetUp(best.row.key, held)}>Set up this sale</Button>
        <Button variant="ghost" onClick={() => setDismissed(true)}>Not now</Button>
      </div>
    </section>
  );
}
