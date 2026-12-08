import { Icon, cn } from '@seer-pm/ui-kit';

const Spinner = ({ className }) => (
    <svg aria-hidden className={cn('animate-spin motion-reduce:animate-none', className)} viewBox="0 0 24 24" fill="none">
        <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2.5" opacity="0.2" />
        <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
    </svg>
);

const STATE_WORD = { done: 'done', active: 'in progress', waiting: 'waiting' };

/**
 * The wallet steps of a transaction flow (approve, split, swap, ...), each
 * with its substeps. Each modal decides the states; this only draws them.
 * @param steps  [{ key, title, state, substeps: [{ key, text, state }] }],
 *               state one of 'done' | 'active' | 'waiting'
 */
export default function TxSteps({ steps, className }) {
    return (
        <ol aria-label="Transaction steps" className={cn('grid gap-4', className)}>
            {steps.map((step, i) => (
                <li key={step.key ?? i} className="grid grid-cols-[24px_minmax(0,1fr)] gap-x-3 gap-y-2">
                    <span
                        aria-hidden
                        className={cn(
                            'grid size-6 place-items-center rounded-full font-mono text-xs',
                            step.state === 'done' && 'bg-pos-soft text-pos',
                            step.state === 'active' && 'text-btn-2-fg',
                            step.state === 'waiting' && 'text-fg-2 ring-1 ring-line ring-inset'
                        )}
                    >
                        {step.state === 'done' ? <Icon name="check" size={14} /> : step.state === 'active' ? <Spinner className="size-6" /> : i + 1}
                    </span>
                    <p className={cn('self-center text-ui', step.state === 'waiting' ? 'text-fg-2' : 'font-medium text-fg')}>
                        {step.title}
                        <span className="sr-only">, {STATE_WORD[step.state]}</span>
                    </p>
                    {step.substeps?.length > 0 && (
                        <ul className="col-start-2 grid gap-1.5">
                            {step.substeps.map((sub, j) => (
                                <li key={sub.key ?? j} className={cn('flex items-center gap-2 text-caption', sub.state === 'waiting' ? 'text-fg-3' : sub.state === 'active' ? 'text-fg' : 'text-fg-2')}>
                                    <span aria-hidden className="grid size-4 shrink-0 place-items-center">
                                        {sub.state === 'done' ? <Icon name="check" size={14} className="text-pos" />
                                            : sub.state === 'active' ? <Spinner className="size-3.5 text-btn-2-fg" />
                                                : <i className="size-1.5 rounded-full bg-current" />}
                                    </span>
                                    {sub.text}
                                    <span className="sr-only">, {STATE_WORD[sub.state]}</span>
                                </li>
                            ))}
                        </ul>
                    )}
                </li>
            ))}
        </ol>
    );
}
