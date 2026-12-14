import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ChartTip, ChartZoomControls, chartBoxClass, cn, useChartZoom } from '@seer-pm/ui-kit';
import { candleSeries, formatSignal, gapSeries } from '../../../utils/futarchySignal';
import { formatDate, formatDayMonth, formatPrice, niceTicks, usePhone, useWidth } from './parts';
import { priceTitle } from '../../../utils/smallPrice';
import styles from './home.module.css';

/* One proposal's pass and fail prices, hourly. Top: both prices over the
   zoomed range, the TWAP window shaded. Bottom: the gap against the rule's
   band over the whole range; it shades the zoomed window and brushes a new one. */

const HOUR = 3600, DAY = 86400;
const TSTEPS = [HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR, DAY, 2 * DAY, 7 * DAY, 14 * DAY, 28 * DAY];
const pad2 = n => String(n).padStart(2, '0');

// UTC-aligned time ticks at least gapPx apart; hours below a day, with the date on midnight ticks
function timeTicks(a, b, w, gapPx) {
    const st = TSTEPS.find(s => (w * s) / (b - a) >= gapPx) || TSTEPS[TSTEPS.length - 1];
    const out = [];
    for (let t = Math.ceil(a / st) * st; t <= b; t += st) {
        const h = new Date(t * 1000).getUTCHours();
        out.push({ t, l: st >= DAY || !h ? formatDayMonth(t) : `${pad2(h)}:00` });
    }
    // Without a midnight tick the first one carries the date
    if (st < DAY && out.length && !out.some(k => !new Date(k.t * 1000).getUTCHours())) out[0].l = `${formatDayMonth(out[0].t)}, ${out[0].l}`;
    return out;
}

// The price holding at t: the last point at or before it
function holding(arr, t) {
    let v = null;
    for (const q of arr) { if (q[0] <= t) v = q[1]; else break; }
    return v === null ? arr[0][1] : v;
}

// Points inside [a, b], plus the one holding at a and the first after b
function visible(arr, a, b) {
    const out = [];
    for (let i = 0; i < arr.length; i++) {
        const t = arr[i][0];
        if (t >= a && t <= b) out.push(arr[i]);
        else if (t < a && (i + 1 >= arr.length || arr[i + 1][0] >= a)) out.push(arr[i]);
        else if (t > b) { out.push(arr[i]); break; }
    }
    return out;
}

// Candles exist only for hours with a swap, so each price holds until the next one
function stepPath(arr, fx, fy) {
    return arr.map((q, i) => (i ? `H${fx(q[0]).toFixed(1)}V${fy(q[1]).toFixed(1)}` : `M${fx(q[0]).toFixed(1)} ${fy(q[1]).toFixed(1)}`)).join('');
}

const tick = 'fill-chart-axis';

export default function TwoFutures({ proposal: p, candles }) {
    const uid = useId().replace(/:/g, '');
    const phone = usePhone();
    const [boxRef, W0] = useWidth(720);
    const W = Math.max(280, W0);
    const yes = useMemo(() => candleSeries(candles.yes), [candles]);
    const no = useMemo(() => candleSeries(candles.no), [candles]);
    const gap = useMemo(() => gapSeries(yes, no), [yes, no]);
    const x0 = Math.min(yes[0][0], no[0][0]);
    const x1 = Math.max(yes[yes.length - 1][0], no[no.length - 1][0]);
    const [ft, setFt] = useState(gap.length ? gap[gap.length - 1][0] : x1);
    const [tip, setTip] = useState(null);
    const [live, setLive] = useState(null);
    const brush = useRef(null);
    const ovRef = useRef(null);

    const L = 8, R = W - (phone ? 64 : 80), T = 40, PB = T + (phone ? 170 : 200), Hm = PB + 26;
    const OT = 22, OH = phone ? 72 : 88, Ho = OT + OH + 24;
    const zoom = useChartZoom({ x0, x1, minSpan: 6 * HOUR, plot: () => ({ left: L, right: R }) });
    const [a, b] = zoom.domain;
    const isZoomed = d => d[1] - d[0] < (x1 - x0) * 0.999;

    // ⌘/Ctrl + wheel over the overview zooms around the hour under the pointer
    const wheel = useRef(null);
    wheel.current = (e) => {
        if (!(e.ctrlKey || e.metaKey)) return;
        e.preventDefault();
        e.stopPropagation();
        const t = ovTime(e), f = Math.exp(e.deltaY * 0.01);
        zoom.set(t - (t - a) * f, t + (b - t) * f);
    };
    useEffect(() => {
        const el = ovRef.current;
        if (!el) return;
        const on = e => wheel.current(e);
        el.addEventListener('wheel', on, { passive: false });
        return () => el.removeEventListener('wheel', on);
    }, []);

    if (!gap.length) return null;

    const band = p.rule.band;
    const gaps = gap.map(q => Math.abs(q[1])).sort((u, v) => u - v);
    const gmax = Math.max(band * 1.6, gaps[gaps.length - 1 - Math.floor(gaps.length * 0.005)] * 1.15, 0.5);
    const tw = p.twapWindow;
    const px = t => L + ((t - a) / (b - a)) * (R - L);
    const po = t => L + ((t - x0) / (x1 - x0)) * (R - L);

    const vy = visible(yes, a, b), vn = visible(no, a, b);
    const ys = vy.concat(vn).filter(q => q[0] >= a && q[0] <= b).map(q => q[1]);
    ys.push(holding(yes, a), holding(no, a));
    ys.sort((u, v) => u - v);
    // The 0.5–99.5% range: a lone outlier hour runs off the plot instead of flattening it
    const cut = Math.floor(ys.length * 0.005);
    let ymin = ys[cut], ymax = ys[ys.length - 1 - cut];
    const ypad = (ymax - ymin) * 0.08 || Math.abs(ymax) * 0.002 || 1;
    ymin -= ypad; ymax += ypad;
    const py = v => PB - ((v - ymin) / (ymax - ymin)) * (PB - T);
    const yTicks = niceTicks(ymin, ymax, 3).filter(t => t >= ymin && t <= ymax);
    const step = yTicks.length > 1 ? yTicks[1] - yTicks[0] : 1;
    const yd = step >= 1 ? 0 : step >= 0.1 ? 1 : step >= 0.01 ? 2 : 4;

    const at = (t) => { const y = holding(yes, t), n = holding(no, t); return { y, n, g: ((y - n) / Math.max(y, n)) * 100 }; };
    const idxAt = (t) => { let j = 0; gap.forEach((q, i) => { if (q[0] <= t) j = i; }); return j; };
    const fv = at(ft);

    const gmid = OT + OH / 2;
    const pg = v => gmid - (v / gmax) * (OH / 2 - 6);
    const win = live || zoom.domain;

    const ka = tw ? Math.max(L, px(tw.startUnix)) : 0, kb = tw ? Math.min(R, px(tw.endUnix)) : 0;
    let lastEnd = -Infinity;
    const xTicks = timeTicks(a, b, R - L, phone ? 46 : 72).map((k) => {
        const x = px(k.t), hw = k.l.length * 3.4, lx = Math.max(L + hw, Math.min(R - hw, x));
        // A label that would touch the last kept one drops; its tick stays
        const show = lx - hw >= lastEnd + 8;
        if (show) lastEnd = lx + hw;
        return { ...k, x, lx, show };
    });

    // The hour under a pointer x on the scale lo..hi
    const pick = (x, lo, hi) => Math.max(x0, Math.min(x1, Math.round((lo + ((x - L) / (R - L)) * (hi - lo)) / HOUR) * HOUR));
    const ovTime = e => x0 + ((e.clientX - ovRef.current.getBoundingClientRect().left - L) / (R - L)) * (x1 - x0);
    const hover = (e, el, lo, hi) => {
        const r = el.getBoundingClientRect(), box = boxRef.current.getBoundingClientRect();
        setFt(pick(e.clientX - r.left, lo, hi));
        setTip({ x: e.clientX - box.left, y: e.clientY - box.top });
    };

    const onKey = (e) => {
        // Arrows step from candle to candle; Shift steps ten
        const k = e.key, n = e.shiftKey ? 10 : 1, i = idxAt(ft), on = gap[i][0] === ft;
        let j = null;
        if (k === 'ArrowRight' || k === 'ArrowUp') j = i + n;
        else if (k === 'ArrowLeft' || k === 'ArrowDown') j = on ? i - n : i - n + 1;
        else if (k === 'Home') j = 0;
        else if (k === 'End') j = gap.length - 1;
        if (j === null) return;
        e.preventDefault();
        const t = gap[Math.max(0, Math.min(gap.length - 1, j))][0];
        setFt(t);
        setTip(null);
        // Keeps the focused hour inside the zoomed window
        const sp = b - a;
        if (t < a) zoom.set(t - sp * 0.1, t + sp * 0.9);
        else if (t > b) zoom.set(t - sp * 0.9, t + sp * 0.1);
    };

    // Overview: drag across it to choose a window, drag the window to move it, tap to centre the window there
    const clampDom = (na, nb) => {
        const span = Math.max(6 * HOUR, Math.min(x1 - x0, nb - na)), c = (na + nb) / 2;
        na = c - span / 2; nb = c + span / 2;
        if (na < x0) { nb += x0 - na; na = x0; }
        if (nb > x1) { na -= nb - x1; nb = x1; }
        return [Math.max(x0, na), Math.min(x1, nb)];
    };
    const ovDown = (e) => {
        if (e.button > 0) return;
        const t = ovTime(e), d = zoom.domain;
        brush.current = { id: e.pointerId, x: e.clientX, t0: t, a: d[0], b: d[1], move: isZoomed(d) && t >= d[0] && t <= d[1], moved: false };
        e.currentTarget.setPointerCapture(e.pointerId);
        setTip(null);
    };
    const ovMove = (e) => {
        const br = brush.current;
        if (!br) { if (!zoom.dragging) hover(e, e.currentTarget, x0, x1); return; }
        if (e.pointerId !== br.id || (!br.moved && Math.abs(e.clientX - br.x) < 4)) return;
        const t = Math.max(x0, Math.min(x1, ovTime(e)));
        br.moved = true;
        const next = br.move ? clampDom(br.a + t - br.t0, br.b + t - br.t0) : clampDom(Math.min(br.t0, t), Math.max(br.t0, t));
        setLive(next);
        zoom.set(next[0], next[1]);
    };
    const ovEnd = (e) => {
        const br = brush.current;
        if (!br || e.pointerId !== br.id) return;
        brush.current = null;
        if (!br.moved && e.type === 'pointerup' && isZoomed(zoom.domain) && !br.move) {
            const sp = b - a;
            zoom.set(br.t0 - sp / 2, br.t0 + sp / 2);
        } else if (live) zoom.set(live[0], live[1]);
        setLive(null);
    };

    const valueText = `${formatDate(ft)}: pass ${formatPrice(fv.y)}, fail ${formatPrice(fv.n)}, gap ${formatSignal(fv.g, 3)}`;
    const cx = px(ft), fo = po(ft);

    return (
        <div ref={(el) => { boxRef.current = el; zoom.boxRef.current = el; }} tabIndex={-1} className={cn(chartBoxClass(zoom), styles.wipe)} style={{ '--wipe-dur': '1000ms' }}>
            <ChartZoomControls zoom={zoom} />
            <div
                tabIndex={0}
                role="slider"
                aria-label={`${p.code || 'Proposal'} pass and fail prices${p.currency ? `, ${p.currency}` : ''}, hourly`}
                aria-valuemin={1}
                aria-valuemax={gap.length}
                aria-valuenow={idxAt(ft) + 1}
                aria-valuetext={valueText}
                className="rounded-[6px] outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
                onKeyDown={onKey}
                onPointerMove={(e) => { if (zoom.dragging) { setTip(null); return; } hover(e, e.currentTarget, a, b); }}
                onPointerLeave={() => setTip(null)}
            >
                <svg viewBox={`0 0 ${W} ${Hm}`} width="100%" height={Hm} aria-hidden className="block overflow-visible font-sans text-xs tabular-nums">
                    <defs><clipPath id={`${uid}-c`}><rect x={L} y={T} width={R - L} height={PB - T} /></clipPath></defs>
                    {yTicks.map(t => (
                        <g key={t}>
                            <line x1={L} x2={R} y1={py(t)} y2={py(t)} className="stroke-chart-grid" />
                            <text x={R + 6} y={py(t) + 4} className={tick}>{t.toLocaleString('en-US', { minimumFractionDigits: yd, maximumFractionDigits: yd })}</text>
                        </g>
                    ))}
                    {tw && kb > ka && (
                        <>
                            <rect x={ka} y={T - 24} width={kb - ka} height={PB - T + 24} className="fill-accent-soft" />
                            {kb - ka > 84 && ka < R - 110 && <text x={ka + 6} y={T - 8} className="fill-fg-2 text-[11px]">TWAP window</text>}
                        </>
                    )}
                    <g clipPath={`url(#${uid}-c)`} fill="none" strokeLinejoin="round" strokeLinecap="round">
                        <path d={stepPath(vy, px, py)} className="stroke-pass [stroke-width:2.5]" />
                        <path d={stepPath(vn, px, py)} className="stroke-fail [stroke-width:2.5]" />
                        {ft >= a && ft <= b && (
                            <>
                                <line x1={cx} x2={cx} y1={T} y2={PB} className="stroke-fg-3 [stroke-dasharray:3_3]" />
                                <circle cx={cx} cy={py(fv.y)} r={4} className="fill-pass stroke-surface [stroke-width:2]" />
                                <circle cx={cx} cy={py(fv.n)} r={4} className="fill-fail stroke-surface [stroke-width:2]" />
                            </>
                        )}
                    </g>
                    <line x1={L} x2={R} y1={PB} y2={PB} className="stroke-chart-grid" />
                    {xTicks.map(k => (
                        <g key={k.t}>
                            <line x1={k.x} x2={k.x} y1={PB} y2={PB + 4} className="stroke-chart-axis" />
                            {k.show && <text x={k.lx} y={PB + 18} textAnchor="middle" className={tick}>{k.l}</text>}
                        </g>
                    ))}
                </svg>
            </div>
            <div
                ref={ovRef}
                data-chart-own-pointer
                className={cn('mt-2 cursor-crosshair select-none', brush.current?.move && 'cursor-grabbing')}
                onPointerDown={ovDown}
                onPointerMove={ovMove}
                onPointerUp={ovEnd}
                onPointerCancel={ovEnd}
                onPointerLeave={() => { if (!brush.current) setTip(null); }}
            >
                <svg viewBox={`0 0 ${W} ${Ho}`} width="100%" height={Ho} aria-hidden className="block overflow-visible font-sans text-xs tabular-nums">
                    <text x={L} y={12} className="fill-fg-2">Gap, pass minus fail{band ? ` · neutral band ±${band}%` : ''}</text>
                    <rect x={L} y={OT} width={R - L} height={OH} className="fill-transparent" />
                    {/* The window may run past the last candle: keep its shade inside the plot */}
                    {tw && <rect x={Math.max(L, po(tw.startUnix))} y={OT} width={Math.max(0, Math.min(R, po(tw.endUnix)) - Math.max(L, po(tw.startUnix)))} height={OH} className="fill-accent-soft" />}
                    {band > 0 && (
                        <>
                            <rect x={L} width={R - L} y={pg(band)} height={pg(-band) - pg(band)} className="fill-surface-3" />
                            <text x={R + 6} y={pg(band) + 4} className={tick}>+{band}%</text>
                            <text x={R + 6} y={pg(-band) + 4} className={tick}>−{band}%</text>
                        </>
                    )}
                    <line x1={L} x2={R} y1={gmid} y2={gmid} className="stroke-chart-axis" />
                    <text x={R + 6} y={gmid + 4} className={tick}>0</text>
                    <defs><clipPath id={`${uid}-o`}><rect x={L} y={OT} width={R - L} height={OH} /></clipPath></defs>
                    <path d={stepPath(gap, po, pg)} clipPath={`url(#${uid}-o)`} fill="none" strokeLinejoin="round" className="stroke-fg [stroke-width:1.5]" />
                    {isZoomed(win) && (
                        <>
                            <rect x={L} y={OT} width={Math.max(0, po(win[0]) - L)} height={OH} className="pointer-events-none fill-[color-mix(in_srgb,var(--surface)_64%,transparent)]" />
                            <rect x={po(win[1])} y={OT} width={Math.max(0, R - po(win[1]))} height={OH} className="pointer-events-none fill-[color-mix(in_srgb,var(--surface)_64%,transparent)]" />
                            <rect x={po(win[0])} y={OT + 0.5} width={Math.max(2, po(win[1]) - po(win[0]))} height={OH - 1} rx={3} className="cursor-grab fill-transparent stroke-fg-2 [stroke-width:1.5]" />
                        </>
                    )}
                    <line x1={fo} x2={fo} y1={OT} y2={OT + OH} className="stroke-fg-3 [stroke-dasharray:3_3]" />
                    <circle cx={fo} cy={pg(fv.g)} r={4} className="fill-fg" />
                    {[x0, (x0 + x1) / 2, x1].map((t, i) => (
                        <text key={i} x={po(t)} y={Ho - 4} textAnchor={i === 0 ? 'start' : i === 2 ? 'end' : 'middle'} className={tick}>{formatDate(t, { time: false })}</text>
                    ))}
                </svg>
            </div>
            <p aria-hidden className={cn('mt-2 flex flex-wrap gap-x-4 gap-y-2 font-mono text-caption tabular-nums', styles.fade)} style={{ '--fade-delay': '1000ms' }}>
                <span>{formatDate(ft)}</span>
                <span className="text-pass" title={priceTitle(fv.y)}>Pass {formatPrice(fv.y)}</span>
                <span className="text-fail" title={priceTitle(fv.n)}>Fail {formatPrice(fv.n)}</span>
                <span>Gap {formatSignal(fv.g, 3)}</span>
            </p>
            {tip && !zoom.dragging && (
                <ChartTip x={tip.x} y={tip.y}>
                    <span className="text-fg-2">{formatDate(ft)}</span>
                    <span className="text-pass">Pass <b className="font-medium">{formatPrice(fv.y)}</b></span>
                    <span className="text-fail">Fail <b className="font-medium">{formatPrice(fv.n)}</b></span>
                    <span>Gap <b className="font-medium">{formatSignal(fv.g, 3)}</b></span>
                </ChartTip>
            )}
        </div>
    );
}
