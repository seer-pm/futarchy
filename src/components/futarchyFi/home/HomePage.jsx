import Link from 'next/link';
import { AppShell, MoreArrow, PageTitle, SectionHeader, cn, moreLinkClass } from '@seer-pm/ui-kit';
import QuietLinks, { DEV_LINK, HOW_LINK } from '../../site/QuietLinks';
import { useSiteHeader } from '../../site/siteHeader';
import { DEBUG_MODE } from '../../../config/featureFlags';
import AdviceStrip, { adviceItems } from './AdviceStrip';
import HomeDebugTools from './HomeDebugTools';
import LatestProposal from './LatestProposal';
import OrganizationList from './OrganizationList';
import SignalChart from './SignalChart';
import TwoFutures from './TwoFutures';
import { LoadError, proposalLabel, useInViewOnce } from './parts';
import { useFutarchyHome, useTwoFutures } from './useFutarchyHome';
import styles from './home.module.css';

/** The home: every organization, the latest proposal, and what the markets said */
export default function HomePage() {
    const { data, isLoading, error, refetch } = useFutarchyHome();
    const proposals = data?.proposals || [];
    const organizations = data?.organizations || [];

    return (
        <AppShell header={useSiteHeader()}>
            <PageTitle className="mb-6" title="Pick your DAO." lead="Each proposal trades twice: the token if it passes, and if it fails." />
            {isLoading && !data ? (
                <HomeSkeleton />
            ) : error && !data ? (
                <LoadError what="The organizations" onRetry={refetch} />
            ) : (
                <>
                    {proposals[0] && <LatestProposal proposal={proposals[0]} />}
                    <OrganizationList organizations={organizations} />
                    {proposals.some(p => p.signal) && <SignalSection proposals={proposals} organizations={organizations} />}
                    <AdviceSection proposals={proposals} />
                    <TwoFuturesSection proposals={proposals} />
                </>
            )}
            <QuietLinks links={[HOW_LINK, { label: 'All proposals', href: '/proposals' }, DEV_LINK]} />
            {DEBUG_MODE && <HomeDebugTools />}
        </AppShell>
    );
}

function Section({ id, title, line, more, children }) {
    return (
        <section aria-labelledby={id} className="mt-12 md:mt-16">
            <SectionHeader id={id} title={title} />
            {line && <p className="mb-4 max-w-[70ch] text-ui text-fg-2">{line}</p>}
            {children}
            {more && (
                <p className="mt-4">
                    <Link className={moreLinkClass} href={more.href}>{more.label} <MoreArrow /></Link>
                </p>
            )}
        </section>
    );
}

function SignalSection({ proposals, organizations }) {
    const [ref, seen] = useInViewOnce();
    return (
        <Section id="home-all" title="Every proposal on one chart." more={{ label: 'All proposals', href: '/proposals' }}>
            <div ref={ref}>
                <SignalChart proposals={proposals} organizations={organizations.filter(o => o.proposals.length)} playing={seen} />
            </div>
        </Section>
    );
}

function AdviceSection({ proposals }) {
    const [ref, seen] = useInViewOnce();
    const items = adviceItems(proposals);
    if (!items.length) return null;
    const splits = items.filter(i => i.split);
    const lastSplit = splits[splits.length - 1]?.p;
    return (
        <Section
            id="home-advice"
            title="Market advice, DAO decision."
            line={`${items.length} ${items.length === 1 ? 'decision' : 'decisions'} with a recommendation; ${splits.length} went against the market`}
            more={lastSplit && { label: `${proposalLabel(lastSplit)}, where they split`, href: lastSplit.href }}
        >
            <div ref={ref}>
                <AdviceStrip items={items} playing={seen} />
            </div>
        </Section>
    );
}

function TwoFuturesSection({ proposals }) {
    const { data } = useTwoFutures(proposals);
    const [ref, seen] = useInViewOnce();
    if (!data) return null;
    const { proposal: p, candles } = data;
    return (
        <Section
            id="home-two"
            title={`${proposalLabel(p, 40)}, two futures.`}
            line={p.token && p.currency ? `${p.currency} per ${p.token}` : null}
            more={{ label: 'Read the signal', href: p.href }}
        >
            <div ref={ref} className={cn('relative rounded-panel bg-surface p-3 md:p-4', seen ? styles.playing : styles.waiting)}>
                <TwoFutures proposal={p} candles={candles} />
            </div>
        </Section>
    );
}

function HomeSkeleton() {
    return (
        <div aria-busy="true" aria-label="Loading organizations" className="grid gap-2">
            <div className="mb-10 h-36 animate-pulse rounded-panel bg-surface" />
            {[0, 1, 2, 3].map(i => <div key={i} className="h-[72px] animate-pulse rounded-card bg-surface" />)}
        </div>
    );
}
