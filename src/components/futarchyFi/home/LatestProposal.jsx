import Link from 'next/link';
import { AnswerPrices, ForkGlyph, SignalValue, StateBadge, proposalLabel } from './parts';

/** The newest proposal, as one card that opens its market */
export default function LatestProposal({ proposal: p }) {
    const label = proposalLabel(p, 40);
    return (
        <Link
            href={p.href}
            className="mb-12 grid grid-cols-1 items-center gap-x-8 gap-y-1 rounded-panel bg-surface p-4 text-fg no-underline shadow-[var(--elev-1),inset_3px_0_0_var(--accent)] transition-shadow duration-150 [grid-template-areas:'k''m''q''n''go'] hover:shadow-[var(--elev-1-hover),inset_3px_0_0_var(--accent),inset_0_0_0_1px_var(--border)] md:grid-cols-[minmax(0,1fr)_auto] md:p-6 md:[grid-template-areas:'k_n''m_n''q_n''go_n']"
        >
            <span className="text-xs tracking-[.06em] text-fg-2 uppercase [grid-area:k]">Latest proposal</span>
            <span className="flex flex-wrap items-center gap-2 [grid-area:m]">
                <b className="text-lead font-medium">{label === p.orgName ? label : `${label} · ${p.orgName}`}</b>
                <StateBadge proposal={p} />
            </span>
            <span className="text-ui text-fg-2 [grid-area:q]">{p.title}</span>
            {p.answers ? (
                <AnswerPrices proposal={p} fork={120} className="mt-2 [grid-area:n] md:mt-0 md:w-[22rem]" />
            ) : (
                <span className="mt-2 flex items-center gap-4 [grid-area:n] md:mt-0">
                    <ForkGlyph value={p.signal?.value ?? null} band={p.rule.band} width={120} />
                    <SignalValue proposal={p} caption="pass minus fail" />
                </span>
            )}
            <span className="mt-2 text-ui font-medium text-btn-2-fg [grid-area:go]">{p.answers ? 'See the answers →' : 'Read the signal →'}</span>
        </Link>
    );
}
