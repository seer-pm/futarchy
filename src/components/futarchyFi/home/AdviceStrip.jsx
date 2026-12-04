import Link from 'next/link';
import { cn } from '@seer-pm/ui-kit';
import { formatDate, proposalLabel } from './parts';
import styles from './home.module.css';

/**
 * Resolved proposals whose rule gave advice, oldest first: which branch the
 * market advised (highlighted) and which one the DAO took (the dot).
 * Splits, where the two differ, are outlined.
 */
export function adviceItems(proposals) {
    return proposals
        .filter(p => p.state === 'resolved' && (p.outcome === 'yes' || p.outcome === 'no') && p.advice)
        .sort((a, b) => (a.closeTime || 0) - (b.closeTime || 0))
        .map(p => {
            const took = p.outcome === 'yes' ? 'pass' : 'fail';
            return { p, took, split: p.advice !== 'neither' && p.advice !== took };
        });
}

export default function AdviceStrip({ items, playing }) {
    const last = items.length - 1;
    return (
        <>
            <ul aria-hidden className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-2">
                <li className="inline-flex items-center gap-1.5">
                    <svg width="22" height="10"><path d="M1 5H21" className="stroke-btn-2-fg [stroke-width:2.5] [stroke-linecap:round]" /></svg>
                    Market advised
                </li>
                <li className="inline-flex items-center gap-1.5">
                    <svg width="10" height="10"><circle cx="5" cy="5" r="3.5" className="fill-fg" /></svg>
                    DAO decided
                </li>
            </ul>
            <ol className={cn('grid grid-cols-4 gap-2 lg:grid-cols-8', playing ? styles.playing : styles.waiting)}>
                {items.map(({ p, took, split }, i) => {
                    // Dots land as each glyph finishes; the splits land 300 ms after the last one
                    const dotAt = split ? last * 80 + 700 : i * 80 + 400;
                    const label = proposalLabel(p);
                    const date = p.closeTime ? formatDate(p.closeTime, { time: false }) : '';
                    return (
                        <li key={p.id}>
                            <Link
                                href={p.href}
                                aria-label={`${label}${date ? `, ${date}` : ''}: market advised ${p.advice === 'neither' ? 'neither side' : p.advice}; the DAO ${took === 'pass' ? 'passed it' : 'rejected it'}.`}
                                className={cn(
                                    'grid h-full justify-items-start gap-1 rounded-card bg-surface p-3 text-fg no-underline transition-shadow duration-150 md:px-4',
                                    split ? 'shadow-[inset_0_0_0_1.5px_var(--btn-2-fg)]' : 'shadow-[inset_0_0_0_1px_transparent] hover:shadow-[inset_0_0_0_1px_var(--text-2)]',
                                )}
                            >
                                <AdviceGlyph advice={p.advice} took={took} i={i} dotAt={dotAt} />
                                <b className="font-mono text-caption font-medium">{label}</b>
                                <span className={cn('text-xs', took === 'pass' ? 'text-pass' : 'text-fail')}>{took === 'pass' ? 'Passed' : 'Rejected'}</span>
                            </Link>
                        </li>
                    );
                })}
            </ol>
        </>
    );
}

function AdviceGlyph({ advice, took, i, dotAt }) {
    const branch = b => (advice === b ? 'stroke-btn-2-fg [stroke-width:2.5]' : 'stroke-fg-3 [stroke-width:2]');
    return (
        <svg viewBox="0 0 48 32" aria-hidden className={cn('mb-1 h-auto w-12 md:w-16', styles.wipe)} style={{ '--wipe-delay': `${i * 80}ms` }}>
            <g fill="none" strokeLinecap="round">
                <path d="M2 16H16" className="stroke-fg-2 [stroke-width:2]" />
                <path d="M16 16C28 16 28 6 44 6" className={branch('pass')} />
                <path d="M16 16C28 16 28 26 44 26" className={branch('fail')} />
            </g>
            <circle cx="44" cy={took === 'pass' ? 6 : 26} r="3.5" className={cn('fill-fg stroke-surface [stroke-width:1.5]', styles.dot)} style={{ '--dd': `${dotAt}ms` }} />
        </svg>
    );
}
