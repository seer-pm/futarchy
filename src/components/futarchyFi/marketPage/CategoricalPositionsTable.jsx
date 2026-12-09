import { formatUnits } from 'viem';
import { buttonClass } from '@seer-pm/ui-kit';
import { formatWith } from '../../../utils/precisionFormatter';
import { familyLeaves, familyMergeable, familySlots } from '../../../utils/proposalFamily';

// Outcome tokens are wrapped with 18 decimals by both futarchy factories.
export const DECIMALS = 18;

export const format = (raw) => formatWith(Number(formatUnits(raw ?? 0n, DECIMALS)), 'balance');

/**
 * What the positions table (Activity) and the split, merge and redeem card
 * (side panel) both read from a categorical market (useCategoricalMarket).
 */
export function categoricalPositions(categorical, config) {
  const { proposal, family, resolution, balances } = categorical;
  // The market's answers in the order the outcomes show them, then the answers
  // follow-up questions split again, then every question's INVALID: each
  // question has its own INVALID tokens, named after the question past the first.
  const slots = familySlots(family);
  const byKey = new Map(slots.map((slot) => [slot.key, slot]));
  const invalids = slots.filter((slot) => slot.isInvalid);
  const rows = [
    ...familyLeaves(family).map((leaf) => byKey.get(leaf.key)),
    ...slots.filter((slot) => slot.chained),
    ...invalids.map((slot, i) => (i === 0 ? slot : { ...slot, label: `Invalid (question ${i + 1})` })),
  ];
  const balanceOf = (token) => balances?.get(token.toLowerCase()) ?? 0n;
  return {
    rows,
    balanceOf,
    // What a split gives: the market's answers and every question's INVALID.
    answerCount: familyLeaves(family).length + invalids.length,
    winner: resolution?.winner ?? null,
    symbols: {
      company: config?.BASE_TOKENS_CONFIG?.company?.symbol || proposal.invalid.company.name?.replace(/^INVALID_/, ''),
      currency: config?.BASE_TOKENS_CONFIG?.currency?.symbol || proposal.invalid.currency.name?.replace(/^INVALID_/, ''),
    },
    collateral: { company: proposal.companyToken, currency: proposal.currencyToken },
    mergeable: balances
      ? { company: familyMergeable(family, balances, 'company'), currency: familyMergeable(family, balances, 'currency') }
      : null,
  };
}

/**
 * The Positions tab of a categorical market: the balance of every outcome
 * token (N answers plus INVALID, and the follow-up questions chained to its
 * answers, utils/proposalFamily.js), what merges back, and the wallet's
 * collateral. Split, merge and redeem are in CategoricalSplitMergePanel.
 */
const CategoricalPositionsTable = ({ categorical, config, address, onConnectWallet }) => {
  const { proposal, family, balances, isLoadingBalances, balanceError, refetch } = categorical;
  const { rows, balanceOf, winner, symbols, collateral, mergeable } = categoricalPositions(categorical, config);
  // An answer a follow-up question splits again, such as "Other", is not an
  // outcome of the market, and a follow-up question's INVALID is one more
  // INVALID: both are shown only while the wallet holds their tokens.
  const visibleRows = rows.filter((row) => !(row.chained || (row.isInvalid && row.node.parent))
    || balanceOf(row.company.address) > 0n || balanceOf(row.currency.address) > 0n);
  const questions = family.root.children.size > 0;

  let body;
  if (!address) {
    body = (
      <div className="flex flex-col items-center gap-3 py-4">
        <p className="text-sm text-fg-2">Connect a wallet to see your positions</p>
        <button type="button" onClick={onConnectWallet} className={buttonClass('secondary', { small: true })}>Connect wallet</button>
      </div>
    );
  } else if (balanceError && !balances) {
    body = (
      <div className="flex flex-col items-center gap-3 py-4 text-center">
        <p className="text-sm font-semibold text-fg">Couldn&apos;t load balances</p>
        <p className="text-xs text-fg-2">{balanceError}</p>
        <button type="button" onClick={refetch} className={buttonClass('secondary', { small: true })}>Try again</button>
      </div>
    );
  } else if (!balances) {
    body = isLoadingBalances
      ? <div aria-busy="true" aria-label="Loading balances" className="h-40 animate-pulse rounded-card bg-surface-2" />
      : null;
  } else {
    body = (
      <>
        <table className="w-full text-caption tabular-nums">
          <thead>
            <tr className="text-xs text-fg-2">
              <th className="pb-2 text-left font-medium">
                Outcome
                <span className="ml-2 font-normal">
                  {questions ? `${familyLeaves(family).length} outcomes` : `${proposal.outcomes.length} + Invalid`}
                </span>
              </th>
              <th className="pb-2 text-right font-medium">{symbols.company}</th>
              <th className="pb-2 text-right font-medium">{symbols.currency}</th>
            </tr>
          </thead>
          <tbody>
            {visibleRows.map((row) => {
              const won = winner?.key === row.key;
              return (
                <tr
                  key={row.key}
                  className={`border-t border-line ${row.isInvalid || row.chained ? 'text-fg-2' : 'text-fg'} ${won ? 'bg-pass-soft' : ''}`}
                >
                  <td className="py-2 pr-2">
                    <span
                      className={row.isInvalid ? 'italic' : 'font-medium'}
                      title={row.chained ? 'A follow-up question splits these tokens into its answers' : undefined}
                    >
                      {row.label}{row.chained && ' \u2192'}
                    </span>
                    {won && <span className="ml-2 rounded-sm bg-pass-soft px-1.5 py-0.5 text-[10px] font-semibold text-pass">Won</span>}
                  </td>
                  <td className="py-2 text-right tabular-nums" title={row.company.name || undefined}>{format(balanceOf(row.company.address))}</td>
                  <td className="py-2 text-right tabular-nums" title={row.currency.name || undefined}>{format(balanceOf(row.currency.address))}</td>
                </tr>
              );
            })}
            <tr className="border-t border-line text-xs text-fg-2">
              <td className="pt-2" title="Merging takes the same amount of every outcome token, Invalid included">Mergeable</td>
              <td className="pt-2 text-right tabular-nums">{format(mergeable.company)}</td>
              <td className="pt-2 text-right tabular-nums">{format(mergeable.currency)}</td>
            </tr>
            <tr className="text-xs text-fg-2">
              <td className="pt-1">Wallet</td>
              <td className="pt-1 text-right tabular-nums">{format(balanceOf(collateral.company))}</td>
              <td className="pt-1 text-right tabular-nums">{format(balanceOf(collateral.currency))}</td>
            </tr>
          </tbody>
        </table>

        <p className="text-xs text-fg-2">
          Invalid tokens pay your collateral back if Reality answers Invalid, which undoes every trade. They have
          no pool: keep them, merging needs them.
          {visibleRows.some((row) => row.chained) && ' Answers marked \u2192 are split again by a follow-up question into answers listed above.'}
        </p>
      </>
    );
  }

  return (
    <div className="grid min-w-0 gap-4 rounded-card bg-surface p-6 shadow-elev-1 wrap-anywhere">
      {body}
    </div>
  );
};

export default CategoricalPositionsTable;
