import Link from 'next/link';
import { ChainDot, Icon, SectionHeader } from '@seer-pm/ui-kit';
import { formatSignal } from '../../../utils/futarchySignal';
import { AnswerFork, ForkGlyph, formatPrice, proposalLabel } from './parts';
import { priceTitle } from '../../../utils/smallPrice';

/** Every visible organization, most proposals first; each row opens its milestones */
export default function OrganizationList({ organizations }) {
    return (
        <section aria-labelledby="home-orgs">
            <SectionHeader id="home-orgs" title="Organizations" />
            <ul className="grid gap-2">
                {organizations.map(o => <OrganizationRow key={o.id} org={o} />)}
            </ul>
        </section>
    );
}

function OrganizationRow({ org: o }) {
    const n = o.proposals.length, last = o.proposals[0];
    return (
        <li>
            <Link
                href={o.href}
                className="grid min-h-[72px] grid-cols-[minmax(0,1fr)_24px] items-center gap-x-3 gap-y-2 rounded-card bg-surface px-4 py-3 text-fg no-underline shadow-[inset_0_0_0_1px_transparent] transition-[background-color,box-shadow] duration-150 hover:bg-surface-2 hover:shadow-[inset_0_0_0_1px_var(--border)] md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_24px] md:gap-x-4 lg:grid-cols-[minmax(0,1.4fr)_140px_minmax(0,1fr)_minmax(0,1fr)_24px]"
            >
                <span className="grid gap-0.5">
                    <b className="text-body font-medium">{o.name}</b>
                    {o.token && (
                        <span className="text-caption text-fg-2">{o.token}{o.currency ? ` priced in ${o.currency}` : ''}</span>
                    )}
                </span>
                <ChainDot chainId={o.chainId} className="text-caption text-fg-2 md:col-start-1 md:row-start-2 lg:col-start-auto lg:row-start-auto" />
                <span className="flex items-baseline gap-2 md:col-start-2 md:row-start-1 lg:col-start-auto lg:row-start-auto">
                    <b className="font-mono text-lead font-medium">{n}</b>
                    <span className="text-caption text-fg-2">
                        {n === 1 ? 'proposal' : 'proposals'}{n ? ` · ${o.passed} passed · ${o.rejected} rejected` : ''}
                    </span>
                </span>
                <span className="flex min-w-0 items-center gap-2 font-mono text-caption md:col-start-2 md:row-start-2 lg:col-start-auto lg:row-start-auto">
                    {last?.answers ? (
                        // A categorical proposal: its answers, and the leading one with its price
                        <>
                            <AnswerFork answers={last.answers} width={72} row={Math.max(4, Math.min(8, 32 / last.answers.length))} />
                            <span className="truncate">
                                <b className="font-sans font-medium">{last.answers[0].label}</b> <span title={priceTitle(last.answers[0].price)}>{formatPrice(last.answers[0].price)}</span>
                            </span>
                        </>
                    ) : last ? (
                        <>
                            <ForkGlyph value={last.signal?.value ?? null} band={last.rule.band} width={72} />
                            <span className="truncate">
                                <b className="font-medium">{proposalLabel(last)}</b> {formatSignal(last.signal?.value ?? null)}
                            </span>
                        </>
                    ) : (
                        <span className="font-sans text-fg-2">No proposals yet</span>
                    )}
                </span>
                <span aria-hidden className="col-start-2 row-span-4 row-start-1 grid place-items-center text-fg-2 md:col-start-3 md:row-span-2 lg:col-start-auto lg:row-span-1 lg:row-start-auto">
                    <Icon name="chevron-right" />
                </span>
            </Link>
        </li>
    );
}
