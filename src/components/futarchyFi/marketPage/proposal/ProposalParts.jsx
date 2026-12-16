import Link from 'next/link';
import { Badge, ChainDot, Icon } from '@seer-pm/ui-kit';
import { formatSignal } from '../../../../utils/futarchySignal';
import { formatDate, formatPrice, proposalLabel } from '../../home/parts';
import { statusBadge } from '../showcase/useProposalStatus';

// The description's first sentence, as the page's lead
function firstSentence(s) {
    const m = /^.*?[.!?](?=\s+[A-Z“"]|$)/.exec((s || '').trim());
    return (m ? m[0] : s || '').trim();
}

/**
 * Code, state, chain and pair; the question; the description's first sentence
 * @param stats  volume and liquidity (MarketStats), after the pair
 */
export function ProposalHeader({ code, status, chainId, pair, title, description, loading, stats, actions }) {
    const badge = statusBadge(status);
    return (
        <header className="mb-6 flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
                <p className="relative mb-3 flex flex-wrap items-center gap-3 text-caption text-fg-2">
                    {code && <b className="font-mono text-body font-medium text-fg">{code}</b>}
                    {!loading && <Badge tone={badge.tone}>{badge.word}</Badge>}
                    {chainId && <ChainDot chainId={chainId} />}
                    {pair && <span>{pair}</span>}
                    {stats}
                </p>
                {loading ? (
                    <span aria-label="Loading the proposal" className="block h-20 w-[min(36rem,100%)] animate-pulse rounded-card bg-surface" />
                ) : (
                    <h1 className="max-w-[28ch] text-h1 md:text-h1-lg">{title}</h1>
                )}
                {description && (
                    <p className="mt-3 line-clamp-3 max-w-[62ch] text-body text-fg-2">{firstSentence(description)}</p>
                )}
            </div>
            {actions}
        </header>
    );
}

/**
 * How the proposal was decided: the Snapshot vote when it has one, else its
 * resolution, else when its market closes.
 */
export function DecisionNote({ snapshot, status }) {
    const s = snapshot?.data;
    let text;
    if (s?.items?.length) {
        const votes = s.items.map(i => `${Math.round(i.count).toLocaleString('en-US')} ${i.label.toLowerCase()}`).join(', ');
        const quorum = s.quorumMet === true ? '; quorum met' : s.quorumMet === false ? '; quorum not met' : '';
        text = s.state === 'closed'
            ? `Decided on Snapshot: ${s.proposalApproved ? 'approved' : 'rejected'}, ${votes}${quorum}.`
            : `Voting on Snapshot: ${votes} so far${quorum}.`;
    } else if (status.state === 'resolved') {
        text = status.outcome === 'yes' ? 'The proposal passed.'
            : status.outcome === 'no' ? 'The proposal was rejected.'
            : status.outcome === 'invalid' ? 'The question resolved Invalid: every trade is undone.'
            : status.answer ? `“${status.answer}” won.` : 'The proposal is resolved.';
    } else if (status.closeTime) {
        text = `Not decided yet. The market ${status.state === 'active' ? 'closes' : 'closed'} on ${formatDate(status.closeTime, { time: false })}.`;
    } else {
        text = 'Not decided yet.';
    }
    return (
        <section aria-label="Decision" className="mt-6">
            <p className="flex items-start gap-3 rounded-card bg-surface-2 p-4 text-ui leading-snug">
                <Icon name="vote" size={18} className="mt-px text-fg-2" />
                <span>{text}</span>
            </p>
        </section>
    );
}

/** The organization's previous and next proposals */
export function NearbyProposals({ orgName, older, newer }) {
    if (!older && !newer) return null;
    const item = (p, word, next) => (
        <Link
            href={p.href}
            className={`grid gap-0.5 rounded-card bg-surface px-4 py-3 text-fg no-underline shadow-[inset_0_0_0_1px_var(--border)] hover:shadow-[inset_0_0_0_1px_var(--text-2)] ${next ? 'text-right' : ''}`}
        >
            <span className="text-xs text-fg-2">{word}</span>
            <b className="truncate font-medium tabular-nums">{proposalLabel(p, 32)} · {p.answers ? `${p.answers[0].label} ${formatPrice(p.answers[0].price)}` : p.signal ? formatSignal(p.signal.value) : 'no prices'}</b>
        </Link>
    );
    return (
        <nav aria-label={`Other proposals from ${orgName}`} className="mt-8 grid grid-cols-2 gap-3">
            {older ? item(older, 'Older') : <span />}
            {newer && item(newer, 'Newer', true)}
        </nav>
    );
}
