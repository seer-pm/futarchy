import { cn, Icon } from '@seer-pm/ui-kit';
import { formatUnits } from 'viem';
import { formatLiquidity, formatVolume, normalizeTokenAmount } from '../page/Formatter';

const LIQUIDITY_NOTE = 'The pools at market value: an answer\'s tokens count at its chance of winning, in full once it has won. Liquidity far from the price does not absorb trades: check the price impact before sizing a trade.';

// YES/NO rows read as pass and fail, in their colours
const toneOf = (label) => (/^YES\b/.test(label) ? 'text-pass' : /^NO\b/.test(label) ? 'text-fail' : 'text-fg');
const wordOf = (label) => label.replace(/^YES\b/, 'Pass').replace(/^NO\b/, 'Fail');

/**
 * One figure with its breakdown, shown on hover and on keyboard focus.
 * Below lg the breakdown hangs from the header's meta line (positioned), so it
 * stays inside the column wherever the figure wraps to.
 * @param rows  [{ label, value }] in the units format takes
 * @param details  the breakdown itself, instead of rows and note
 */
function Stat({ label, total, unit, rows = [], note, details, format, loading, unavailable }) {
    let value;
    if (loading) value = <span aria-busy="true" className="inline-block h-3 w-12 animate-pulse rounded-sm bg-surface-3 align-middle" />;
    else if (unavailable) value = <span title="The market data service did not respond">unavailable</span>;
    else value = <b className="font-mono font-normal text-fg tabular-nums">{total === null ? '—' : format(total)}{unit && total !== null ? ` ${unit}` : ''}</b>;
    const content = details ?? ((rows.length > 0 || note) && total !== null && (
        <>
            {rows.map((r, i) => (
                <span key={`${r.label}-${i}`} className="flex justify-between gap-6">
                    <span>{wordOf(r.label)}</span>
                    <span className={cn('font-mono tabular-nums', toneOf(r.label))}>{format(r.value)}</span>
                </span>
            ))}
            {note && <span className={cn('whitespace-normal leading-snug', rows.length && 'mt-1 border-t border-line pt-2')}>{note}</span>}
        </>
    ));
    const shown = !loading && !unavailable && content;
    return (
        <span className="group inline-flex items-center gap-1.5 lg:relative">
            <span>{label}</span>
            {shown ? (
                // The info icon says the figure has a breakdown, on touch screens too
                <button type="button" className="inline-flex cursor-help items-center gap-1 rounded-sm">
                    {value}
                    <Icon name="info" size={14} className="text-fg-2 transition-colors group-hover:text-fg group-focus-within:text-fg" />
                </button>
            ) : value}
            {shown && (
                <span role="tooltip" className={cn('pointer-events-none invisible absolute top-full left-0 z-40 mt-2 grid w-max max-w-full gap-1 rounded-card bg-surface p-3 text-xs text-fg-2 opacity-0 shadow-elev-1 transition-opacity duration-150 group-focus-within:visible group-focus-within:opacity-100 group-hover:visible group-hover:opacity-100', details ? 'lg:max-w-96' : 'lg:max-w-72')}>
                    {content}
                </span>
            )}
        </span>
    );
}

const tokens = (amount, symbol) => `${formatVolume(amount)} ${symbol}`;

/**
 * Seer's breakdown of a market's liquidity: the open interest, the volume and
 * what each answer's pool holds, in its own tokens.
 */
function LiquidityDetails({ openInterest, volume, breakdown, currency, company }) {
    const heading = 'mt-1 text-fg first:mt-0';
    return (
        <>
            <span className={heading}>Open interest</span>
            <span className="font-mono tabular-nums">
                {openInterest
                    ? `${tokens(Number(formatUnits(openInterest.currency, 18)), currency)} + ${tokens(Number(formatUnits(openInterest.company, 18)), company)}`
                    : '—'}
            </span>
            <span className={heading}>Volume</span>
            <span className="font-mono tabular-nums">{volume === null ? '—' : `${tokens(volume, currency)} traded`}</span>
            <span className={heading}>Liquidity</span>
            {breakdown.map((row) => (
                <span key={row.label} className="flex justify-between gap-6">
                    <span className={toneOf(row.label)}>{wordOf(row.label)}</span>
                    <span className="font-mono tabular-nums">{tokens(row.currency, currency)} / {tokens(row.company, company)}</span>
                </span>
            ))}
            <span className="mt-1 whitespace-normal border-t border-line pt-2 leading-snug">{LIQUIDITY_NOTE}</span>
        </>
    );
}

/**
 * Volume and liquidity of the market, for the header's meta line. A pass/fail
 * market's volume sums its YES and NO pools (usePoolData; amounts are
 * normalised unless they come from the indexer), a categorical one's comes
 * from useCategoricalMarket totals, per answer. Liquidity is
 * useProposalLiquidity for both.
 */
export default function MarketStats({ pool, categorical, liquidity, currency, company }) {
    if (categorical.isCategoricalPending) return null;
    let volume;
    if (categorical.isCategorical) {
        const t = categorical.totals;
        volume = {
            total: t ? t.volume : null,
            rows: (t?.breakdown ?? []).map(row => ({ label: row.label, value: row.volume })),
            loading: t === null,
            unavailable: false,
        };
    } else {
        const { poolData, poolDataLoading, poolDataError } = pool;
        const normalize = poolData?.source !== 'subgraph';
        const yes = poolData?.yesPool?.volume ?? null;
        const no = poolData?.noPool?.volume ?? null;
        const n = v => (normalize ? normalizeTokenAmount(v) : Number(v) || 0);
        volume = {
            total: yes === null && no === null ? null : n(yes) + n(no),
            rows: [{ label: 'YES', value: yes }, { label: 'NO', value: no }],
            loading: poolDataLoading,
            unavailable: !!poolDataError,
        };
    }
    const { liquidity: pools, openInterest } = liquidity;
    return (
        <>
            <Stat label="Volume" unit={currency} total={volume.total} rows={volume.rows} format={formatVolume} loading={volume.loading} unavailable={volume.unavailable} />
            <Stat
                label="Liquidity"
                unit={currency}
                total={pools ? pools.total : null}
                details={pools && (
                    <LiquidityDetails openInterest={openInterest} volume={volume.total} breakdown={pools.breakdown} currency={currency} company={company} />
                )}
                format={formatLiquidity}
                loading={liquidity.loading}
                unavailable={liquidity.error}
            />
        </>
    );
}
