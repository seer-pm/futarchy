import { cn } from '@seer-pm/ui-kit';
import { formatSignal, RULES } from '../../../../utils/futarchySignal';
import { HOW_LINK } from '../../../site/QuietLinks';
import { formatDate, formatPrice, signalTone } from '../../home/parts';

/* The read of a pass/fail proposal: the gap in large type, the TWAP gap of
   its window, and an axis that puts both against the rule's neutral band. */

const AXIS = 3;
const TONE_TEXT = { pass: 'text-pass', fail: 'text-fail', flat: 'text-fg' };
const TONE_BG = { pass: 'bg-pass', fail: 'bg-fail', flat: 'bg-fg' };

export function hoursText(seconds) {
    const h = Math.round(seconds / 3600);
    return h >= 48 && h % 24 === 0 ? `${h / 24}-day` : `${h}-hour`;
}

export function ruleWord(rule) {
    if (rule.type === 'advisory_three_way_band') return `Advice with a ±${rule.band % 1 ? rule.band.toFixed(1) : rule.band}% neutral band`;
    return rule.type ? RULES[rule.type] : 'No rule recorded';
}

export function HowRuleLink() {
    return <a href={HOW_LINK.href} target="_blank" rel="noopener noreferrer" className="whitespace-nowrap text-btn-2-fg no-underline hover:underline">How the rule works →</a>;
}

/**
 * @param gap     { value, caption, note, mark } the gap the page leads with;
 *   mark labels it on the axis, null to leave it to the TWAP marker
 * @param twap    { phase, value, source, startUnix, endUnix, error }
 * @param rule    utils/futarchySignal ruleOf
 */
export default function SignalReadout({ gap, twap, rule }) {
    const tone = signalTone(gap.value, rule.band);
    return (
        <section aria-label="The signal" className="grid grid-cols-1 rounded-panel bg-surface shadow-elev-1 lg:grid-cols-2">
            <div className="p-6">
                <p className="text-caption text-fg-2">{gap.caption}</p>
                <p className={cn('mt-2 font-mono text-[3rem] leading-none tracking-[-0.02em] tabular-nums md:text-[4rem]', TONE_TEXT[tone])}>
                    {gap.value === null ? '—' : formatSignal(gap.value)}
                </p>
                <p className="mt-3 text-caption leading-snug text-fg-2">{gap.note}</p>
            </div>
            <div className="p-6 shadow-[inset_0_1px_0_var(--border)] lg:shadow-[inset_1px_0_0_var(--border)]">
                <TwapBox twap={twap} />
                <p className="mt-3 text-caption text-fg-2">{ruleWord(rule)} · <HowRuleLink /></p>
            </div>
            <div className="px-6 pb-6 lg:col-span-2">
                <BandAxis gap={gap.mark ? gap.value : null} mark={gap.mark} twap={twap.value} rule={rule} tone={tone} />
            </div>
        </section>
    );
}

function TwapBox({ twap }) {
    const window = twap.endUnix ? `, ${hoursText(twap.endUnix - twap.startUnix)} window` : '';
    let body;
    if (twap.phase === 'none') body = <p className="mt-2 text-ui text-fg-2">— no TWAP for this proposal</p>;
    else if (twap.phase === 'waiting') body = <p className="mt-2 text-ui text-fg-2">Opens {formatDate(twap.startUnix)}</p>;
    else if (twap.value !== null) {
        body = (
            <>
                <p className="mt-2 font-mono text-[2rem] leading-tight tabular-nums">{formatSignal(twap.value, 3)}</p>
                <p className="mt-1 text-xs text-fg-2">
                    {twap.phase === 'active' ? `So far; the window closes ${formatDate(twap.endUnix)}. ` : ''}
                    {twap.source === 'candles' ? 'From hourly candle closes; the pool oracle no longer holds this window.' : 'Read from the pools on chain.'}
                </p>
            </>
        );
    } else if (twap.error) body = <p className="mt-2 text-ui text-fg-2">— the TWAP could not be read</p>;
    else body = <p aria-busy="true" className="mt-2 h-10 w-40 animate-pulse rounded-row bg-surface-2" />;
    return (
        <>
            <p className="text-caption text-fg-2">TWAP gap{window}</p>
            {body}
        </>
    );
}

const x = v => ((Math.max(-AXIS, Math.min(AXIS, v)) + AXIS) / (2 * AXIS)) * 100;

/** −3% to +3%: the neutral band (or zero), the gap (labelled mark) and the TWAP */
export function BandAxis({ gap, mark, twap, rule, tone }) {
    const band = rule.type === 'advisory_three_way_band' ? rule.band : 0;
    const label = [
        gap !== null && `Gap ${formatSignal(gap)}`,
        twap !== null && `TWAP gap ${formatSignal(twap, 3)}`,
        band && `neutral band ±${band}%`,
    ].filter(Boolean).join(', ');
    const ticks = [];
    for (let t = -AXIS; t <= AXIS; t++) ticks.push(t);
    return (
        <div role="img" aria-label={label || 'No prices'} className="relative mx-3 h-[84px] text-[11px] text-fg-2 tabular-nums">
            <span className="absolute inset-x-0 top-9 h-px bg-chart-axis" />
            {band ? (
                <span className="absolute top-3 h-6 rounded-t bg-surface-3" style={{ left: `${x(-band)}%`, width: `${x(band) - x(-band)}%` }}>
                    <span className="absolute top-1 left-1.5">neutral</span>
                </span>
            ) : (
                <span className="absolute top-3 h-6 w-px bg-fg-2" style={{ left: '50%' }} />
            )}
            {ticks.map(t => (
                <span key={t} className="absolute top-[42px] -translate-x-1/2" style={{ left: `${x(t)}%` }}>
                    {t === 0 ? '0' : `${t > 0 ? '+' : '−'}${Math.abs(t)}%`}
                </span>
            ))}
            {gap !== null && (
                <span className={cn('absolute top-3.5 -ml-px h-[22px] w-0.5', TONE_BG[tone])} style={{ left: `${x(gap)}%` }}>
                    <span className="absolute bottom-full left-1/2 -translate-x-1/2 font-medium whitespace-nowrap text-fg">{mark}</span>
                </span>
            )}
            {twap !== null && (
                <span className="absolute top-[31px] -ml-[5px] size-2.5 rounded-full bg-surface shadow-[inset_0_0_0_2px_var(--text)]" style={{ left: `${x(twap)}%` }}>
                    <span className="absolute top-[26px] left-1/2 -translate-x-1/2">TWAP</span>
                </span>
            )}
            <span className="absolute bottom-0 left-0">← fail side</span>
            <span className="absolute right-0 bottom-0">pass side →</span>
        </div>
    );
}

/** "Pass 91.24 sDAI · fail 90.34 sDAI · live pool prices" */
export function pricesNote(pass, fail, unit, how) {
    if (pass === null || fail === null) return how;
    return `Pass ${formatPrice(pass)} ${unit} · fail ${formatPrice(fail)} ${unit} · ${how}`;
}
