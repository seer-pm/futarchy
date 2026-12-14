import { Badge, MoreArrow, cn, moreLinkClass } from '@seer-pm/ui-kit';
import { useEffect, useRef, useState } from 'react';
import { formatSignal, SIGNAL_LINEAR } from '../../../utils/futarchySignal';
import { formatSmallPrice, priceTitle } from '../../../utils/smallPrice';

/**
 * What the page calls a proposal: its code, else for a categorical one its
 * organization, else the start of its title
 */
export function proposalLabel(p, max = 18) {
    if (p.code) return p.code;
    if (p.answers) return p.orgName;
    const t = (p.event || p.title).replace(/^if\s+/i, '').replace(/\?$/, '');
    return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

const STATE = {
    yes: { word: 'Passed', tone: 'pass' },
    no: { word: 'Rejected', tone: 'fail' },
    invalid: { word: 'Invalid', tone: 'neutral' },
    awaiting_resolution: { word: 'Closed, awaiting answer', tone: 'neutral' },
    active: { word: 'Open', tone: 'violet' },
    resolved: { word: 'Resolved', tone: 'neutral' },
};

export function proposalState(p) {
    return (p.state === 'resolved' && STATE[p.outcome]) || STATE[p.state] || STATE.resolved;
}

/** A failed load, with a retry */
export function LoadError({ what, onRetry }) {
    return (
        <div role="alert" className="rounded-card bg-surface p-6 text-body">
            <p className="mb-3">{what} could not be loaded.</p>
            <button type="button" onClick={() => onRetry()} className={cn(moreLinkClass, 'cursor-pointer')}>Try again <MoreArrow /></button>
        </div>
    );
}

export function StateBadge({ proposal }) {
    const s = proposalState(proposal);
    return <Badge tone={s.tone}>{s.word}</Badge>;
}

/** Tone of a signal: flat within 0.005% or inside the rule's band */
export function signalTone(value, band = 0) {
    if (value === null || value === undefined || Math.abs(value) < 0.005 || (band && Math.abs(value) <= band)) return 'flat';
    return value > 0 ? 'pass' : 'fail';
}

const TONE_TEXT = { pass: 'text-pass', fail: 'text-fail', flat: 'text-fg' };

/** The signal in large mono with a caption under it */
export function SignalValue({ proposal, caption, className }) {
    const v = proposal.signal?.value ?? null;
    return (
        <span className={cn('inline-grid justify-items-end leading-[1.1]', className)}>
            <b className={cn('font-mono text-lead font-medium tabular-nums', TONE_TEXT[signalTone(v, proposal.rule.band)])}>{formatSignal(v)}</b>
            <small className="text-xs text-fg-2">{caption ?? (proposal.signal ? `${proposal.signal.source}, pass minus fail` : '')}</small>
        </span>
    );
}

// Height of one answer row in AnswerPrices, which its fork's branches end on
const ANSWER_ROW = 20;

/**
 * A categorical proposal's answers and the price of the token if each wins,
 * highest first. With `fork` (its width), the answers' fork comes first and
 * each branch ends on its answer's row.
 */
export function AnswerPrices({ proposal: p, max = 4, fork, className }) {
    const shown = p.answers.slice(0, max), more = p.answers.length - shown.length;
    return (
        <span className={cn('flex min-w-0 items-start gap-3', className)}>
            {fork && <AnswerFork answers={shown} width={fork} row={ANSWER_ROW} />}
            <span className="grid min-w-0 flex-1 text-caption">
                {shown.map(a => (
                    <span key={a.label} style={{ height: ANSWER_ROW }} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3">
                        <span className="truncate">{a.label}</span>
                        <span className="font-mono tabular-nums" title={priceTitle(a.price)}>{formatPrice(a.price)}</span>
                    </span>
                ))}
                {more > 0 && <span className="text-xs text-fg-2">and {more} more</span>}
            </span>
        </span>
    );
}

/**
 * ForkGlyph for a categorical proposal: the trunk forks into one branch per
 * answer, `row` px apart, in the order given (highest price first). The
 * highest price is violet; an answer without a price is a faint dashed branch.
 */
export function AnswerFork({ answers, width = 96, row = 8, className }) {
    const h = Math.max(answers.length * row, 8), mid = h / 2;
    const priced = (a) => Number.isFinite(a.price) && a.price > 0;
    const x0 = width * 0.32, xc = width * 0.55, x1 = width - 4;
    // Drawn bottom up, so the top answer is painted last
    const branches = answers.map((a, i) => ({
        y: i * row + row / 2,
        tone: !priced(a) ? 'none' : i === 0 ? 'top' : 'other',
    })).reverse();
    const stroke = { top: 'stroke-violet', other: 'stroke-fg-2', none: 'stroke-fg-3' };
    return (
        <svg viewBox={`0 0 ${width} ${h}`} width={width} height={h} aria-hidden className={cn('shrink-0 overflow-visible', className)}>
            <g fill="none" strokeWidth={2} strokeLinecap="round">
                <path d={`M2 ${mid}H${x0}`} className="stroke-fg-2" />
                {branches.map((b, i) => (
                    <path key={i} d={`M${x0} ${mid}C${xc} ${mid} ${xc} ${b.y} ${x1} ${b.y}`} className={stroke[b.tone]} strokeDasharray={b.tone === 'none' ? '2 3' : undefined} />
                ))}
            </g>
            {branches.filter(b => b.tone !== 'none').map((b, i) => (
                <circle key={i} cx={x1} cy={b.y} r={2.5} className={b.tone === 'top' ? 'fill-violet' : 'fill-fg-2'} />
            ))}
        </svg>
    );
}

/**
 * The signature in small: a trunk that forks into pass (blue) and fail (pink).
 * The spread grows with the gap up to 3%, so a level proposal reads level.
 */
export function ForkGlyph({ value, band = 0, width = 96, className }) {
    const h = 32, mid = 16;
    const tone = signalTone(value, band);
    const s = value === null || value === undefined ? 0 : Math.min(1, Math.abs(value) / SIGNAL_LINEAR);
    const o = tone === 'flat' && (value === null || value === undefined || Math.abs(value) < 0.005) ? 0 : 3 + s * 10;
    const up = mid - o, dn = mid + o;
    const py = value < 0 ? dn : up, ny = value < 0 ? up : dn;
    const x0 = width * 0.32, xc = width * 0.55, x1 = width - 4;
    return (
        <svg viewBox={`0 0 ${width} ${h}`} width={width} height={h} aria-hidden className={cn('shrink-0 overflow-visible', className)}>
            <g fill="none" strokeWidth={2} strokeLinecap="round">
                <path d={`M2 ${mid}H${x0}`} className="stroke-fg-2" />
                <path d={`M${x0} ${mid}C${xc} ${mid} ${xc} ${py} ${x1} ${py}`} className="stroke-pass" />
                <path d={`M${x0} ${mid}C${xc} ${mid} ${xc} ${ny} ${x1} ${ny}`} className="stroke-fail" />
            </g>
            <circle cx={x1} cy={py} r={2.5} className="fill-pass" />
            <circle cx={x1} cy={ny} r={2.5} className="fill-fail" />
        </svg>
    );
}

/** Prices under 1 (PNK in sDAI) need four decimals to show a gap */
export function formatPrice(v) {
    if (v === null || v === undefined || !Number.isFinite(v)) return '—';
    // Four decimals would show a price under 0.001 as 0.0000 or one digit, such as PNK in wstETH
    if (v !== 0 && Math.abs(v) < 0.001) return formatSmallPrice(v);
    return v.toLocaleString('en-US', { minimumFractionDigits: v < 1 ? 4 : 2, maximumFractionDigits: v < 1 ? 4 : 2 });
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "24 Oct 2026, 11:59 UTC", or "24 Oct 2026" with time: false, from Unix seconds */
export function formatDate(unix, { time = true } = {}) {
    if (!Number.isFinite(unix)) return '—';
    const d = new Date(unix * 1000);
    const day = `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
    return time ? `${day}, ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} UTC` : day;
}

/** "24 Oct" (UTC) */
export function formatDayMonth(unix) {
    const d = new Date(unix * 1000);
    return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

/** About `count` evenly spaced round values (1, 2, 2.5, 5 × 10ⁿ) from lo to hi */
export function niceTicks(lo, hi, count) {
    const raw = (hi - lo) / Math.max(1, count);
    if (!(raw > 0)) return [lo];
    const mag = 10 ** Math.floor(Math.log10(raw)), f = raw / mag;
    const step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * mag;
    const out = [];
    for (let t = Math.ceil(lo / step) * step; t <= hi + step / 1e6; t += step) out.push(+t.toFixed(10));
    return out;
}

/** True once the element is half in view (or fills half the viewport); stays true */
export function useInViewOnce() {
    // A callback ref, so an element that mounts after the first render is still observed
    const [el, ref] = useState(null);
    const [seen, setSeen] = useState(false);
    useEffect(() => {
        if (!el || seen) return;
        if (!window.IntersectionObserver || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
            setSeen(true);
            return;
        }
        const io = new IntersectionObserver((entries) => {
            for (const e of entries) {
                if (!e.isIntersecting) continue;
                if (e.intersectionRatio < 0.5 && e.intersectionRect.height < window.innerHeight * 0.5) continue;
                io.disconnect();
                setSeen(true);
            }
        }, { threshold: [0, 0.1, 0.2, 0.3, 0.4, 0.5] });
        io.observe(el);
        return () => io.disconnect();
    }, [el, seen]);
    return [ref, seen];
}

/** Width of an element, kept current */
export function useWidth(fallback = 720) {
    const ref = useRef(null);
    const [width, setWidth] = useState(fallback);
    useEffect(() => {
        const el = ref.current;
        if (!el) return;
        setWidth(el.clientWidth || fallback);
        const ro = new ResizeObserver(() => {
            setWidth(w => (Math.abs((el.clientWidth || fallback) - w) > 4 ? el.clientWidth || fallback : w));
        });
        ro.observe(el);
        return () => ro.disconnect();
    }, [fallback]);
    return [ref, width];
}

/** Below 768px */
export function usePhone() {
    const [phone, setPhone] = useState(false);
    useEffect(() => {
        const mq = window.matchMedia('(max-width: 767px)');
        const on = () => setPhone(mq.matches);
        on();
        mq.addEventListener('change', on);
        return () => mq.removeEventListener('change', on);
    }, []);
    return phone;
}
