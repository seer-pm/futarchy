import { Badge, cn } from '@seer-pm/ui-kit';
import { formatSignal, gapPct } from '../../../../utils/futarchySignal';
import { formatDate, formatPrice } from '../../home/parts';
import { priceTitle } from '../../../../utils/smallPrice';
import { answerColor } from '../answerColor';
import { hoursText } from './SignalReadout';

const percent = (v) => `${(v * 100).toFixed(1)}%`;

/** Indices of the highest value, when one answer holds it alone */
function leaderOf(values) {
    const ranked = values.map((v, i) => [v, i]).filter(([v]) => Number.isFinite(v)).sort((a, b) => b[0] - a[0]);
    if (ranked.length < 2 || ranked[0][0] - ranked[1][0] <= ranked[0][0] * 1e-6) return null;
    return { index: ranked[0][1], lead: gapPct(ranked[0][0], ranked[1][0]) };
}

/**
 * The read of a categorical proposal, where pass minus fail has no meaning:
 * the company token's price if each answer wins, its chance, and the TWAP of
 * each answer's pool. The answer priced highest is the one the market
 * expects best for the token. A row chooses the answer to trade.
 *
 * @param twap  useOnChainTwap over the answers' conditional pools, in pools order
 */
export default function AnswersReadout({ pools, resolution, token, currency, twap, selectedKey, onSelect }) {
    const prices = (pools || []).map(row => row.conditional?.price ?? null);
    const priceLeader = leaderOf(prices);
    const twapLeader = twap.prices ? leaderOf(twap.prices) : null;
    const winnerKey = resolution?.winner?.key ?? null;
    const hasTwap = twap.phase === 'active' || twap.phase === 'ended';

    return (
        <section aria-label="The answers" className="rounded-panel bg-surface shadow-elev-1">
            <div className="flex flex-wrap items-baseline justify-between gap-2 px-6 pt-6">
                <p className="text-caption text-fg-2">{token} price if each answer wins, in {currency}</p>
                {twap.phase !== 'none' && (
                    <p className="text-caption text-fg-2">
                        {twap.phase === 'waiting'
                            ? `TWAP window opens ${formatDate(twap.startUnix)}`
                            : `TWAP over a ${hoursText(twap.endUnix - twap.startUnix)} window${twap.phase === 'active' ? ', so far' : ''}`}
                    </p>
                )}
            </div>
            {!pools ? (
                <div aria-busy="true" className="m-6 h-40 animate-pulse rounded-card bg-surface-2" />
            ) : (
                <ul className="grid gap-1 p-3">
                    {pools.map((row, i) => {
                        const selected = row.key === selectedKey;
                        const price = prices[i];
                        const tw = twap.prices?.[i] ?? null;
                        return (
                            <li key={row.key}>
                                <button
                                    type="button"
                                    aria-pressed={selected}
                                    onClick={() => onSelect?.(row.key)}
                                    className={cn(
                                        'grid w-full cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 rounded-card px-3 py-3 text-left transition-shadow duration-150 xl:grid-cols-[minmax(0,1fr)_8rem_6rem_9rem]',
                                        selected ? 'bg-surface-2 shadow-[inset_0_0_0_2px_var(--violet)]' : 'hover:bg-surface-2',
                                    )}
                                >
                                    <span className="flex min-w-0 flex-wrap items-center gap-2 text-ui font-medium">
                                        <i aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: answerColor(i) }} />
                                        <span className="truncate">{row.label}</span>
                                        {winnerKey === row.key && <Badge tone="pass">Won</Badge>}
                                        {!resolution?.resolved && priceLeader?.index === i && <Badge tone="violet">Highest {token} price</Badge>}
                                    </span>
                                    <span className="text-right font-mono text-lead tabular-nums" title={price === null ? undefined : String(price)}>
                                        {price === null ? <span className="text-ui text-fg-2">No pool</span> : formatPrice(price)}
                                    </span>
                                    <span className="text-caption text-fg-2 xl:text-right">
                                        {row.chance === null ? 'No prediction pool' : `Chance ${percent(row.chance)}`}
                                    </span>
                                    <span className="text-right font-mono text-caption tabular-nums text-fg-2">
                                        {hasTwap && (tw === null ? '—' : <>TWAP <span className={cn(twapLeader?.index === i && 'text-fg')} title={priceTitle(tw)}>{formatPrice(tw)}</span></>)}
                                    </span>
                                </button>
                            </li>
                        );
                    })}
                </ul>
            )}
            <p className="border-t border-line px-6 py-4 text-caption text-fg-2">
                {twapLeader
                    ? <>“{pools[twapLeader.index].label}” leads the TWAP by {formatSignal(twapLeader.lead, 3)} · </>
                    : hasTwap && twap.error ? <>The TWAP could not be read · </> : null}
                Invalid has no market: an Invalid answer undoes every trade
            </p>
        </section>
    );
}
