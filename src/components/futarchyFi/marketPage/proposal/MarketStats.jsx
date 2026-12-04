import { cn } from '@seer-pm/ui-kit';
import { formatLiquidity, formatVolume, normalizeTokenAmount } from '../page/Formatter';

const TVL_NOTE = 'Value locked in the pools across all price ranges. Liquidity parked far from the price does not absorb trades, so this is not tradable depth: check the price impact in the trade panel before sizing a trade.';
const CATEGORICAL_TVL_NOTE = 'Value locked in the conditional pool of each answer, its company token valued at the pool price. Prediction pools are not counted.';

// YES/NO rows read as pass and fail, in their colours
const toneOf = (label) => (/^YES\b/.test(label) ? 'text-pass' : /^NO\b/.test(label) ? 'text-fail' : 'text-fg');
const wordOf = (label) => label.replace(/^YES\b/, 'Pass').replace(/^NO\b/, 'Fail');

/**
 * One figure with its breakdown, shown on hover and on keyboard focus.
 * Below lg the breakdown hangs from the header's meta line (positioned), so it
 * stays inside the column wherever the figure wraps to.
 * @param rows  [{ label, value }] in the units format takes
 */
function Stat({ label, total, unit, rows, note, format, loading, unavailable }) {
    let value;
    if (loading) value = <span aria-busy="true" className="inline-block h-3 w-12 animate-pulse rounded-sm bg-surface-3 align-middle" />;
    else if (unavailable) value = <span title="The market data service did not respond">unavailable</span>;
    else value = <b className="font-mono font-normal text-fg tabular-nums">{total === null ? '—' : format(total)}{unit && total !== null ? ` ${unit}` : ''}</b>;
    const details = !loading && !unavailable && total !== null && (rows.length > 0 || note);
    return (
        <span className="group inline-flex items-center gap-1.5 lg:relative">
            <span>{label}</span>
            {details ? (
                <button type="button" className="cursor-help rounded-sm underline decoration-line decoration-dotted underline-offset-4">
                    {value}
                </button>
            ) : value}
            {details && (
                <span role="tooltip" className="pointer-events-none invisible absolute top-full left-0 z-40 mt-2 grid w-max max-w-full gap-1 lg:max-w-72 rounded-card bg-surface p-3 text-xs text-fg-2 opacity-0 shadow-elev-1 transition-opacity duration-150 group-focus-within:visible group-focus-within:opacity-100 group-hover:visible group-hover:opacity-100">
                    {rows.map((r, i) => (
                        <span key={`${r.label}-${i}`} className="flex justify-between gap-6">
                            <span>{wordOf(r.label)}</span>
                            <span className={cn('font-mono tabular-nums', toneOf(r.label))}>{format(r.value)}</span>
                        </span>
                    ))}
                    {note && <span className={cn('whitespace-normal leading-snug', rows.length && 'mt-1 border-t border-line pt-2')}>{note}</span>}
                </span>
            )}
        </span>
    );
}

/**
 * Volume and TVL of the market, for the header's meta line.
 * A pass/fail market sums its YES and NO pools (usePoolData; amounts are
 * normalised unless they come from the indexer); a categorical one reads
 * useCategoricalMarket totals, per answer.
 */
export default function MarketStats({ pool, liquiditySummary, categorical, currency }) {
    if (categorical.isCategoricalPending) return null;
    if (categorical.isCategorical) {
        const t = categorical.totals;
        const rows = (field) => (t?.breakdown ?? []).map(row => ({ label: row.label, value: row[field] }));
        return (
            <>
                <Stat label="Volume" unit={currency} total={t ? t.volume : null} rows={rows('volume')} format={formatVolume} loading={t === null} />
                <Stat label="TVL" unit={currency} total={t ? t.tvl : null} rows={rows('tvl')} note={CATEGORICAL_TVL_NOTE} format={formatLiquidity} loading={t === null} />
            </>
        );
    }
    const { poolData, poolDataLoading, poolDataError } = pool;
    const normalize = poolData?.source !== 'subgraph';
    const sum = (a, b) => {
        if ((a === null || a === undefined) && (b === null || b === undefined)) return null;
        const n = v => (normalize ? normalizeTokenAmount(v) : Number(v) || 0);
        return n(a) + n(b);
    };
    const yesVolume = poolData?.yesPool?.volume ?? null;
    const noVolume = poolData?.noPool?.volume ?? null;
    return (
        <>
            <Stat
                label="Volume"
                unit={currency}
                total={sum(yesVolume, noVolume)}
                rows={[{ label: 'YES', value: yesVolume }, { label: 'NO', value: noVolume }]}
                format={formatVolume}
                loading={poolDataLoading}
                unavailable={!!poolDataError}
            />
            {/* Reserves across all ranges are TVL, not tradable depth near the price */}
            <Stat
                label="TVL"
                unit={currency}
                total={sum(liquiditySummary.yes?.total, liquiditySummary.no?.total)}
                rows={liquiditySummary.breakdown ?? []}
                note={TVL_NOTE}
                format={formatLiquidity}
                loading={poolDataLoading}
                unavailable={!!poolDataError}
            />
        </>
    );
}
