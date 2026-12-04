import { useRouter } from 'next/router';
import { useId, useMemo, useRef, useState } from 'react';
import { ChartZoomControls, chartBoxClass, cn, useChartZoom } from '@seer-pm/ui-kit';
import { RULES, SIGNAL_LINEAR, formatSignal, symlog, unsymlog } from '../../../utils/futarchySignal';
import { formatPrice, niceTicks, proposalLabel, proposalState, usePhone, useWidth } from './parts';
import styles from './home.module.css';

/* Every proposal on one chart: one row per organization, each proposal a dot
   at its signal on a symlog axis (linear inside ±3%, compressed beyond). */

const LO = symlog(-10) - 0.25, HI = symlog(25) + 0.35;
const FIXED_TICKS = [0, 3, -3, 25, 10, -10, 5, -5];

// The fixed marks first, then even steps inside ±3%, at least minGap px apart
function axisTicks(a, b, w, minGap, genGap) {
    let c = FIXED_TICKS;
    const lo = Math.max(unsymlog(a), -SIGNAL_LINEAR), hi = Math.min(unsymlog(b), SIGNAL_LINEAR);
    if (hi > lo) c = c.concat(niceTicks(lo, hi, Math.max(2, Math.floor(((hi - lo) / (b - a)) * w / genGap))));
    const out = [];
    for (const v of c) {
        const x = ((symlog(v) - a) / (b - a)) * w;
        if (x < -0.5 || x > w + 0.5 || out.some(o => Math.abs(o.x - x) < minGap)) continue;
        out.push({ v, x });
    }
    return out.map(o => o.v).sort((x, y) => x - y);
}

const tickLabel = t => (t === 0 ? '0' : `${t > 0 ? '+' : '−'}${+Math.abs(t).toFixed(2)}%`);
const outcomeKey = p => (p.outcome === 'yes' ? 'passed' : p.outcome === 'no' ? 'rejected' : 'open');
const OUTCOME_WORD = { passed: 'Passed', rejected: 'Rejected', open: 'Open or waiting' };
const DOT = { passed: 'fill-pass', rejected: 'fill-fail', open: 'fill-surface stroke-fg-2 [stroke-width:2]' };

/**
 * @param proposals      the points: proposals to plot (already filtered)
 * @param organizations  the rows, in order; each row's band comes from all of its proposals
 * @param head           show the title, summary and source note (the home hides them)
 * @param title          the chart's title
 */
export default function SignalChart({ proposals, organizations, playing, head = false, title = 'Pass price minus fail price, by organization' }) {
    const uid = useId().replace(/:/g, '');
    const router = useRouter();
    const phone = usePhone();
    const [boxRef, W] = useWidth(1000);
    const [focus, setFocus] = useState(0);
    const [tip, setTip] = useState(null);
    const geo = useRef({ L: 0, R: 0 });
    const zoom = useChartZoom({ x0: LO, x1: HI, minSpan: 0.2, plot: () => ({ left: geo.current.L, right: geo.current.R }) });

    const rows = useMemo(() => organizations.map(o => o.name), [organizations]);

    const LBL = phone ? 0 : 128, ML = LBL + 8, MR = phone ? 8 : 16, AXH = 34, RH = phone ? 76 : 72, HEAD = phone ? 18 : 0;
    geo.current = { L: ML, R: W - MR };
    const [a, b] = zoom.domain;
    const px = v => ML + ((symlog(v) - a) / (b - a)) * (W - ML - MR);
    const bottom = rows.length * RH, H = bottom + AXH + 6;

    const layout = useMemo(() => {
        const pts = [], bands = [], empty = [];
        organizations.forEach((o, ri) => {
            const y0 = ri * RH, cy = y0 + HEAD + (RH - HEAD) / 2;
            const own = proposals.filter(p => p.orgName === o.name);
            const band = o.proposals.reduce((m, p) => Math.max(m, p.rule.band), 0);
            if (band) bands.push({ y0, band });
            if (!own.length) empty.push(cy);
            const mine = own
                .filter(p => p.signal)
                .map(p => ({ p, x: px(p.signal.value), y: cy, row: ri }))
                .filter(q => q.x >= ML - 4 && q.x <= W - MR + 4)
                .sort((q1, q2) => q1.x - q2.x);
            // Dodge: points within 13px share the row at −14 / 0 / +14
            mine.forEach((q, i) => {
                for (const l of [0, -14, 14]) {
                    if (!mine.slice(0, i).some(o => Math.abs(o.x - q.x) < 13 && o.y === cy + l)) { q.y = cy + l; break; }
                }
            });
            pts.push(...mine);
        });

        // Labels: the code beside every point, first free side wins
        const boxes = pts.map(q => { const h = q.p.against ? 11 : 8; return { x0: q.x - h, x1: q.x + h, y0: q.y - h, y1: q.y + h }; });
        const free = bx => bx.x0 >= (phone ? 0 : ML) && bx.x1 <= W && !boxes.some(o => bx.x0 < o.x1 && bx.x1 > o.x0 && bx.y0 < o.y1 && bx.y1 > o.y0);
        const place = (q, text, cands, cls, charW) => {
            const w = text.length * charW + 2;
            for (const [x, y, anchor] of cands) {
                const x0 = anchor === 'start' ? x : anchor === 'end' ? x - w : x - w / 2;
                const bx = { x0, x1: x0 + w, y0: y - 11, y1: y + 2 };
                if (bx.x1 <= W - (cls === 'note' ? MR : 0) && free(bx)) { boxes.push(bx); return { x, y, anchor, text, cls }; }
            }
            return cls === 'note' ? { x: cands[1][0], y: cands[1][1], anchor: cands[1][2], text, cls } : null;
        };
        const labels = [];
        for (const q of pts) {
            const g = q.p.against ? 14 : 10, { x, y } = q;
            const l = place(q, proposalLabel(q.p, 14), [[x + g, y + 4, 'start'], [x - g, y + 4, 'end'], [x, y - g - 1, 'middle'], [x, y + g + 9, 'middle'], [x + g, y - 12, 'start'], [x + g, y + 20, 'start'], [x - g, y - 12, 'end'], [x - g, y + 20, 'end']], 'label', 7.3);
            if (l) labels.push(l);
            if (q.p.against) {
                const note = `${q.p.outcome === 'no' ? 'rejected' : 'passed'}${phone ? '' : ` at ${formatSignal(q.p.signal.value)}`}`;
                labels.push(place(q, note, [[x + 14, y + 20, 'start'], [x - 14, y + 20, 'end'], [x, y + 26, 'middle'], [x - 14, y - 10, 'end'], [x + 14, y - 10, 'start']], 'note', 6.2));
            }
        }
        const order = pts.slice().sort((p1, p2) => p1.row - p2.row || p1.x - p2.x);
        return { order, bands, labels, empty };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [proposals, organizations, W, a, b, phone]);

    const { order } = layout;
    const at = Math.min(focus, Math.max(0, order.length - 1));
    const ticks = axisTicks(a, b, W - ML - MR, phone ? 40 : 44, phone ? 60 : 80);
    const zx = px(0);

    const showTip = (i) => { if (!phone) setTip(i); };
    const go = (q) => router.push(q.p.href);
    const onKey = (e) => {
        const n = order.length, cur = order[at];
        let j = null;
        if (e.key === 'ArrowRight') j = Math.min(n - 1, at + 1);
        else if (e.key === 'ArrowLeft') j = Math.max(0, at - 1);
        else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            // Nearest point by x in the next row that has one
            const dir = e.key === 'ArrowDown' ? 1 : -1;
            for (let r = cur.row + dir; r >= 0 && r < rows.length && j === null; r += dir) {
                order.forEach((q, i) => { if (q.row === r && (j === null || Math.abs(q.x - cur.x) < Math.abs(order[j].x - cur.x))) j = i; });
            }
            if (j === null) j = at;
        } else if (e.key === 'Home') j = 0;
        else if (e.key === 'End') j = n - 1;
        else if (e.key === 'Escape') { setTip(null); return; }
        if (j === null) return;
        e.preventDefault();
        setFocus(j);
        showTip(j);
        boxRef.current?.querySelector(`[data-i="${j}"]`)?.focus();
    };

    return (
        <figure className="m-0 rounded-card bg-surface px-3 pt-4 pb-3 shadow-elev-1 md:px-5 md:pt-5 md:pb-4" aria-labelledby={`${uid}-t`}>
            <figcaption id={`${uid}-t`} className={head ? 'mb-3 grid gap-1' : 'sr-only'}>
                <span className="text-body font-medium text-fg max-md:text-ui">{title}</span>
                {head && <span className="text-caption text-fg-2">Right of zero: the token priced higher if the proposal passed.</span>}
            </figcaption>
            <ul className="mb-3 flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-fg-2">
                <LegendDot cls={DOT.passed}>Passed</LegendDot>
                <LegendDot cls={DOT.rejected}>Rejected</LegendDot>
                <LegendDot cls={DOT.open} r={4.5}>Open or waiting</LegendDot>
                <li className="inline-flex items-center gap-1.5">
                    <svg width="22" height="14" aria-hidden><rect x="0" y="1" width="22" height="12" rx="2" className="fill-[color-mix(in_srgb,var(--chart-1)_7%,transparent)] stroke-[color-mix(in_srgb,var(--chart-1)_30%,transparent)] [stroke-dasharray:3_3]" /></svg>
                    Neutral band (band rules)
                </li>
                <li className="inline-flex items-center gap-1.5">
                    <svg width="18" height="18" aria-hidden><circle cx="9" cy="9" r="7" className="fill-none stroke-fg [stroke-width:1.5]" /></svg>
                    DAO went against a TWAP signal of 1% or more
                </li>
            </ul>
            <div ref={(el) => { boxRef.current = el; zoom.boxRef.current = el; }} tabIndex={-1} className={cn(chartBoxClass(zoom), 'pt-9')}>
                <ChartZoomControls zoom={zoom} />
                <svg viewBox={`0 0 ${W} ${H}`} width="100%" height={H} className={cn('block overflow-visible font-sans tabular-nums', playing ? styles.playing : styles.waiting)}>
                    <defs><clipPath id={`${uid}-c`}><rect x={ML} y={0} width={Math.max(0, W - MR - ML)} height={bottom} /></clipPath></defs>
                    <g clipPath={`url(#${uid}-c)`}>
                        <rect className="fill-surface-2 opacity-70" x={Math.min(ML, px(-25))} y={0} width={Math.max(0, px(-SIGNAL_LINEAR) - Math.min(ML, px(-25)))} height={bottom} />
                        <rect className="fill-surface-2 opacity-70" x={px(SIGNAL_LINEAR)} y={0} width={Math.max(0, Math.max(W - MR, px(50)) - px(SIGNAL_LINEAR))} height={bottom} />
                        {layout.bands.map(({ y0, band }) => (
                            <rect key={y0} x={px(-band)} y={y0 + HEAD + 6} width={px(band) - px(-band)} height={RH - HEAD - 12} rx={3}
                                className="fill-[color-mix(in_srgb,var(--chart-1)_7%,transparent)] stroke-[color-mix(in_srgb,var(--chart-1)_30%,transparent)] [stroke-dasharray:3_3]">
                                <title>{`Neutral band ±${band}%`}</title>
                            </rect>
                        ))}
                        <line x1={zx} x2={zx} y1={0} y2={bottom} className="stroke-fg-3" />
                    </g>
                    {rows.map((org, ri) => (
                        <g key={org}>
                            {ri > 0 && <line x1={phone ? ML : 0} x2={W - MR} y1={ri * RH} y2={ri * RH} className="stroke-line" />}
                            <text x={phone ? ML : 0} y={phone ? ri * RH + 14 : ri * RH + RH / 2 + 4} className="fill-fg text-[13px] font-medium">{org}</text>
                        </g>
                    ))}
                    {ticks.map(t => (
                        <g key={t}>
                            <line x1={px(t)} x2={px(t)} y1={bottom} y2={bottom + 5} className="stroke-fg-3" />
                            <text x={px(t)} y={bottom + 18} textAnchor="middle" className="fill-fg-2 text-xs">{tickLabel(t)}</text>
                        </g>
                    ))}
                    <text x={W - MR} y={H - 2} textAnchor="end" className="fill-fg-2 text-xs font-medium">
                        {phone ? 'Pass minus fail, % of the higher price' : 'Pass price minus fail price, as a share of the higher one →'}
                    </text>
                    <g role="group" aria-label="Proposals by signal">
                        {order.map((q, i) => {
                            const k = outcomeKey(q.p);
                            return (
                                <a
                                    key={q.p.id}
                                    href={q.p.href}
                                    data-i={i}
                                    tabIndex={i === at ? 0 : -1}
                                    aria-label={`${proposalLabel(q.p, 40)}, ${q.p.orgName}. Signal ${formatSignal(q.p.signal.value)} from ${q.p.signal.source}. ${OUTCOME_WORD[k]}.${q.p.against ? ' The DAO went against the signal.' : ''}`}
                                    className="group/pt cursor-pointer outline-none"
                                    onClick={(e) => { e.preventDefault(); go(q); }}
                                    onKeyDown={onKey}
                                    onPointerEnter={() => showTip(i)}
                                    onPointerLeave={() => setTip(t => (t === i && document.activeElement?.dataset?.i !== String(i) ? null : t))}
                                    onFocus={() => { setFocus(i); showTip(i); }}
                                    onBlur={() => setTip(null)}
                                >
                                    <g className={styles.pop} style={{ '--i': i }}>
                                        <circle cx={q.x} cy={q.y} r={q.p.against ? 14 : 11} className="fill-none stroke-transparent [stroke-width:2] group-hover/pt:stroke-fg-3 group-focus-visible/pt:stroke-violet" />
                                        {q.p.against && <circle cx={q.x} cy={q.y} r={10} className="fill-none stroke-fg [stroke-width:1.5]" />}
                                        <circle cx={q.x} cy={q.y} r={8} className="fill-surface" />
                                        <circle cx={q.x} cy={q.y} r={k === 'open' ? 5 : 6} className={DOT[k]} />
                                    </g>
                                </a>
                            );
                        })}
                    </g>
                    {layout.empty.map(cy => (
                        <text key={cy} x={W - MR} y={cy + 4} textAnchor="end" className="fill-fg-2 text-xs">none match the filters</text>
                    ))}
                    {layout.labels.map((l, i) => (
                        <text key={i} x={l.x} y={l.y} textAnchor={l.anchor}
                            className={cn('pointer-events-none text-xs [paint-order:stroke] stroke-surface [stroke-width:3px] [stroke-linejoin:round]', l.cls === 'label' ? 'fill-fg font-mono' : 'fill-fg-2')}>
                            {l.text}
                        </text>
                    ))}
                </svg>
                {tip !== null && order[tip] && <PointTip q={order[tip]} width={W} top={order[tip].y + 36} />}
            </div>
            {head && (
                <p className="mt-3 text-xs text-fg-2">
                    Signal: the TWAP gap once the proposal&apos;s TWAP window has ended, else the gap between the last pool prices; (pass − fail) ÷ the higher price. Compressed beyond ±3%.
                </p>
            )}
        </figure>
    );
}

function LegendDot({ cls, r = 5, children }) {
    return (
        <li className="inline-flex items-center gap-1.5">
            <svg width="14" height="14" aria-hidden><circle cx="7" cy="7" r={r} className={cls} /></svg>
            {children}
        </li>
    );
}

// The point's details above it (below when there is no room), kept inside the plot
function PointTip({ q, width, top }) {
    const p = q.p, tw = Math.min(320, width), k = outcomeKey(p);
    const left = Math.max(0, Math.min(width - tw, q.x - tw / 2));
    const unit = p.currency ? ` ${p.currency}` : '';
    const above = top > 200;
    return (
        <div role="tooltip" style={{ left, width: tw, ...(above ? { bottom: `calc(100% - ${top - 16}px)` } : { top: top + 16 }) }}
            className="pointer-events-none absolute z-[5] rounded-card bg-surface-2 px-4 py-3 text-caption text-fg shadow-[var(--elev-1),0_8px_24px_oklch(0_0_0/.18)]">
            <p><b className="mr-1 font-mono font-medium">{proposalLabel(p, 40)}</b>{p.title}</p>
            <dl className="my-3 grid grid-cols-2 gap-x-3 gap-y-1.5">
                <div><dt className="text-xs text-fg-2">Pass</dt><dd className="tabular-nums">{formatPrice(p.pass)}{unit}</dd></div>
                <div><dt className="text-xs text-fg-2">Fail</dt><dd className="tabular-nums">{formatPrice(p.fail)}{unit}</dd></div>
                <div><dt className="text-xs text-fg-2">Signal</dt><dd className="tabular-nums">{formatSignal(p.signal.value)} <small className="text-fg-2">{p.signal.source}</small></dd></div>
                <div><dt className="text-xs text-fg-2">Rule</dt><dd>{RULES[p.rule.type] || 'No rule recorded'}</dd></div>
                <div><dt className="text-xs text-fg-2">Outcome</dt><dd>{k === 'open' ? proposalState(p).word : OUTCOME_WORD[k]}</dd></div>
            </dl>
            {p.against && <p className="mb-2 text-xs text-fg-2">The DAO went the other way from the market’s signal.</p>}
            <p className="flex items-center justify-between gap-3 text-xs text-fg-2"><span>{p.orgName}</span><span>Click to open →</span></p>
        </div>
    );
}
