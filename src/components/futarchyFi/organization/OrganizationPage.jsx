import Link from 'next/link';
import { useState } from 'react';
import { useAccount } from 'wagmi';
import { AppShell, Breadcrumbs, Button, ChainDot, MoreArrow, PageTitle, cn, moreLinkClass } from '@seer-pm/ui-kit';
import OrganizationManagerModal from '../../debug/OrganizationManagerModal';
import { useSiteHeader } from '../../site/siteHeader';
import SignalChart from '../home/SignalChart';
import { AnswerPrices, ForkGlyph, LoadError, SignalValue, StateBadge, formatDate, formatPrice, proposalLabel } from '../home/parts';
import { priceTitle } from '../../../utils/smallPrice';
import { useFutarchyHome } from '../home/useFutarchyHome';
import { getFlmPathForOrg } from '../../../utils/flm';

const sameAddress = (a, b) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

// The description's first sentence, as the page's lead
function firstSentence(s) {
    const m = /^.*?[.!?](?=\s+[A-Z“"]|$)/.exec((s || '').trim());
    return (m ? m[0] : s || '').trim();
}

/**
 * One organization: its signals on one chart, then a card per proposal.
 * @param orgRef  the organization's address, or its name (legacy links);
 *   null while the route resolves
 */
export default function OrganizationPage({ orgRef }) {
    const { data, isLoading, error, refetch } = useFutarchyHome();
    const header = useSiteHeader();
    const { address } = useAccount();
    const [managing, setManaging] = useState(false);

    const org = orgRef && data?.organizations.find(o => sameAddress(o.id, orgRef) || o.name.toLowerCase() === orgRef.toLowerCase());
    const crumbs = [{ label: 'Organizations', href: '/' }, { label: org?.name || (data && orgRef ? 'Not found' : '…') }];

    let body;
    if ((isLoading && !data) || !orgRef) {
        body = (
            <div aria-busy="true" aria-label="Loading the organization" className="grid gap-3">
                <div className="h-24 w-2/3 animate-pulse rounded-card bg-surface" />
                <div className="h-64 animate-pulse rounded-card bg-surface" />
            </div>
        );
    } else if (error && !data) {
        body = <LoadError what="The organization" onRetry={refetch} />;
    } else if (!org) {
        body = (
            <div className="rounded-card bg-surface-2 p-8">
                <p className="mb-2 text-lead font-medium">No organization “{orgRef}”.</p>
                <p className="text-ui text-fg-2">It may be hidden or archived.</p>
                <Link href="/" className={moreLinkClass}>See all organizations <MoreArrow /></Link>
            </div>
        );
    } else {
        const isOwner = sameAddress(org.owner, address);
        const flmPath = getFlmPathForOrg(org.id);
        // Some registry entries repeat the name as their description
        const lead = firstSentence(org.description);
        body = (
            <>
                <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
                    <div>
                        <PageTitle title={org.name} lead={lead && lead !== org.name ? lead : null} />
                        <p className="mt-3 flex flex-wrap items-center gap-x-1.5 text-caption text-fg-2">
                            {org.token && <span>{org.token}</span>}
                            {org.token && org.currency && <span>· priced in {org.currency}</span>}
                            {org.token && <span aria-hidden>·</span>}
                            <ChainDot chainId={org.chainId} />
                            {flmPath && (
                                <>
                                    <span aria-hidden>·</span>
                                    <Link href={flmPath} className="text-fg-2 underline decoration-border underline-offset-4 hover:text-fg">Liquidity manager</Link>
                                </>
                            )}
                        </p>
                    </div>
                    {isOwner && <Button variant="secondary" onClick={() => setManaging(true)}>Manage organization</Button>}
                </header>
                {org.proposals.length ? (
                    <>
                        {org.proposals.some(p => p.signal) && (
                            <section aria-label="Signals" className="mb-6">
                                <SignalChart proposals={org.proposals} organizations={[org]} playing head title={`${org.name}: pass price minus fail price`} />
                            </section>
                        )}
                        <ul className="grid gap-3 md:grid-cols-2">
                            {org.proposals.map(p => <ProposalCard key={p.id} proposal={p} />)}
                        </ul>
                    </>
                ) : (
                    <div className="rounded-card bg-surface-2 p-8">
                        <p className="mb-2 text-lead font-medium">No proposals from {org.name} yet.</p>
                        <Link href="/proposals" className={moreLinkClass}>See every proposal <MoreArrow /></Link>
                    </div>
                )}
                {isOwner && (
                    <OrganizationManagerModal isOpen={managing} onClose={() => setManaging(false)} mode="organization" entityId={org.id} />
                )}
            </>
        );
    }

    return (
        <AppShell header={header}>
            <Breadcrumbs Link={Link} items={crumbs} />
            {body}
        </AppShell>
    );
}

/**
 * A proposal: code, state and date; its question; the fork, both prices and
 * the signal, or for a categorical proposal its answers and their prices
 */
function ProposalCard({ proposal: p }) {
    return (
        <li>
            <Link
                href={p.href}
                className="grid h-full gap-3 rounded-card bg-surface px-4 pt-4 pb-3 text-fg no-underline shadow-[inset_0_0_0_1px_transparent] transition-shadow duration-150 hover:shadow-[inset_0_0_0_1px_var(--text-2)]"
            >
                <span className="flex items-center gap-2">
                    <b className={cn('truncate text-ui font-medium', p.code && 'font-mono')}>{proposalLabel(p, 32)}</b>
                    <StateBadge proposal={p} />
                    {p.closeTime && <span className="ml-auto shrink-0 text-xs text-fg-2">{formatDate(p.closeTime, { time: false })}</span>}
                </span>
                <span className="text-ui leading-snug">{p.title}</span>
                {p.answers ? (
                    <AnswerPrices proposal={p} fork={88} className="mt-auto border-t border-line pt-3" />
                ) : (
                    <span className="mt-auto flex items-center gap-3 border-t border-line pt-3">
                        <ForkGlyph value={p.signal?.value ?? null} band={p.rule.band} width={88} />
                        <span className="grid gap-0.5 font-mono text-caption tabular-nums">
                            <span className="text-pass" title={priceTitle(p.pass)}>Pass {formatPrice(p.pass)}</span>
                            <span className="text-fail" title={priceTitle(p.fail)}>Fail {formatPrice(p.fail)}</span>
                        </span>
                        <SignalValue proposal={p} caption={p.signal?.source ?? ''} className="ml-auto" />
                    </span>
                )}
            </Link>
        </li>
    );
}
