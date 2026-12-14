import Link from 'next/link';
import { useRouter } from 'next/router';
import { useEffect, useMemo, useState } from 'react';
import {
    AppShell, Breadcrumbs, FilterChip, FilterGroup, PageTitle, Segmented, SortableTh, cn, tableClass, tableWrapClass,
} from '@seer-pm/ui-kit';
import QuietLinks from '../../site/QuietLinks';
import { useSiteHeader } from '../../site/siteHeader';
import SignalChart from '../home/SignalChart';
import { LoadError, StateBadge, formatPrice, proposalLabel } from '../home/parts';
import { priceTitle } from '../../../utils/smallPrice';
import { useFutarchyHome } from '../home/useFutarchyHome';
import { RULES, formatSignal } from '../../../utils/futarchySignal';

/* Every proposal, by its signal: filter by organization, outcome and rule,
   then read them on the signal chart or in a sortable table. */

const OUTCOMES = { passed: 'Passed', rejected: 'Rejected', open: 'Open' };
const RULE_WORD = { ...RULES, none: 'No rule recorded' };
const outcomeOf = p => (p.outcome === 'yes' ? 'passed' : p.outcome === 'no' ? 'rejected' : 'open');
const ruleKeyOf = p => p.rule.type || 'none';

const VIEW_KEY = 'futarchy.view';
const VIEWS = [{ value: 'chart', label: 'Chart' }, { value: 'list', label: 'List' }];
const NO_PICKS = { org: [], out: [], rule: [] };

// Text columns sort A→Z first; numbers sort largest first
const SORTS = {
    code: { value: p => proposalLabel(p, 40), dir: 1 },
    org: { value: p => p.orgName, dir: 1 },
    pass: { value: p => p.pass ?? -Infinity, dir: -1 },
    fail: { value: p => p.fail ?? -Infinity, dir: -1 },
    signal: { value: p => p.signal?.value ?? -Infinity, dir: -1 },
    rule: { value: p => RULE_WORD[ruleKeyOf(p)], dir: 1 },
    out: { value: p => OUTCOMES[outcomeOf(p)], dir: 1 },
};

export default function AllProposalsPage() {
    const { data, isLoading, error, refetch } = useFutarchyHome();
    const header = useSiteHeader();
    const view = useView();
    const [picks, setPicks] = useState(NO_PICKS);

    const all = useMemo(() => data?.proposals || [], [data]);
    const orgs = useMemo(() => (data?.organizations || []).filter(o => o.proposals.length), [data]);

    const groups = useMemo(() => {
        const rules = [...new Set(all.map(ruleKeyOf))];
        return [
            { id: 'org', label: 'Organization', opts: orgs.map(o => [o.name, o.name]), test: (p, v) => p.orgName === v },
            { id: 'out', label: 'Outcome', opts: Object.entries(OUTCOMES), test: (p, v) => outcomeOf(p) === v },
            // Only worth a filter once proposals record more than one rule
            ...(rules.length > 1 ? [{ id: 'rule', label: 'Rule', opts: Object.keys(RULE_WORD).filter(k => rules.includes(k)).map(k => [k, RULE_WORD[k]]), test: (p, v) => ruleKeyOf(p) === v }] : []),
        ];
    }, [all, orgs]);

    // A proposal passes when, in every group with picks, it matches one of them
    const passes = (p, except) => groups.every(g => g.id === except || !picks[g.id].length || picks[g.id].some(v => g.test(p, v)));
    const list = all.filter(p => passes(p));
    const picked = picks.org.length + picks.out.length + picks.rule.length;
    const toggle = (g, v) => setPicks(s => ({ ...s, [g]: s[g].includes(v) ? s[g].filter(x => x !== v) : [...s[g], v] }));
    const clear = () => setPicks(NO_PICKS);
    const rows = picks.org.length ? orgs.filter(o => picks.org.includes(o.name)) : orgs;

    return (
        <AppShell header={header}>
            <Breadcrumbs Link={Link} items={[{ label: 'Organizations', href: '/' }, { label: 'Proposals' }]} />
            <PageTitle className="mb-6" title="Every proposal, by its signal." lead="How far the pass price sat from the fail price, and what the DAO did." />
            {isLoading && !data ? (
                <div aria-busy="true" aria-label="Loading proposals" className="grid gap-3">
                    <div className="h-32 animate-pulse rounded-card bg-surface" />
                    <div className="h-96 animate-pulse rounded-card bg-surface" />
                </div>
            ) : error && !data ? (
                <LoadError what="The proposals" onRetry={refetch} />
            ) : (
                <>
                    <div className="mb-4 grid gap-2">
                        {groups.map(g => (
                            <FilterGroup key={g.id} id={`filter-${g.id}`} label={g.label}>
                                {g.opts.map(([v, label]) => {
                                    const on = picks[g.id].includes(v);
                                    const n = all.filter(p => passes(p, g.id) && g.test(p, v)).length;
                                    return <FilterChip key={v} pressed={on} count={n} muted={!n} onToggle={() => toggle(g.id, v)}>{label}</FilterChip>;
                                })}
                            </FilterGroup>
                        ))}
                    </div>
                    <div className="my-4 flex flex-wrap items-center justify-between gap-3">
                        <p aria-live="polite" className="flex flex-wrap items-center gap-x-3 text-ui">
                            {list.length} of {all.length} proposals
                            {picked > 0 && <ClearButton onClick={clear} />}
                        </p>
                        <Segmented label="Show as" options={VIEWS} value={view.value} onChange={view.set} />
                    </div>
                    {!list.length ? (
                        <div className="rounded-card bg-surface-2 p-8 text-fg-2">
                            <p className="text-lead font-medium text-fg">No proposal matches.</p>
                            <ClearButton onClick={clear} />
                        </div>
                    ) : view.value === 'chart' ? (
                        <SignalChart proposals={list} organizations={rows} playing head />
                    ) : (
                        <ProposalTable proposals={list} />
                    )}
                </>
            )}
            <QuietLinks links={[{ label: 'Organizations', href: '/' }]} />
        </AppShell>
    );
}

function ClearButton({ onClick }) {
    return <button type="button" onClick={onClick} className="min-h-11 cursor-pointer text-ui text-btn-2-fg underline">Clear filters</button>;
}

/** Chart or list: ?view= wins, else the viewer's last choice, kept in localStorage */
function useView() {
    const { query, isReady } = useRouter();
    const [value, setValue] = useState('chart');
    useEffect(() => {
        if (!isReady) return;
        let v = query.view;
        if (v !== 'chart' && v !== 'list') {
            try { v = window.localStorage.getItem(VIEW_KEY); } catch { v = null; }
        }
        if (v === 'chart' || v === 'list') setValue(v);
    }, [isReady, query.view]);
    const set = (v) => {
        setValue(v);
        try { window.localStorage.setItem(VIEW_KEY, v); } catch { /* per viewer only */ }
    };
    return { value, set };
}

// Hidden below 768px, where the table keeps code, signal and outcome
const wide = 'max-md:hidden';

function ProposalTable({ proposals }) {
    const [sort, setSort] = useState(null);
    const rows = useMemo(() => {
        if (!sort) return proposals;
        const f = SORTS[sort.key].value;
        return proposals.slice().sort((a, b) => { const x = f(a), y = f(b); return (x < y ? -1 : x > y ? 1 : 0) * sort.dir; });
    }, [proposals, sort]);
    const by = key => setSort(s => ({ key, dir: s?.key === key ? -s.dir : SORTS[key].dir }));
    const th = (key, label, opts = {}) => (
        <SortableTh key={key} onSort={() => by(key)} numeric={opts.numeric} className={opts.className}
            sorted={sort?.key === key ? (sort.dir > 0 ? 'ascending' : 'descending') : undefined}>
            {label}
        </SortableTh>
    );
    return (
        <div className={tableWrapClass}>
            <table className={cn(tableClass, 'max-md:[&_td]:px-2 max-md:[&_th]:px-2')}>
                <caption className="sr-only">Proposals{sort ? '' : ', newest first'}</caption>
                <thead>
                    <tr>
                        {th('code', 'Code')}
                        {th('org', 'Organization', { className: wide })}
                        {th('pass', 'Pass', { numeric: true, className: wide })}
                        {th('fail', 'Fail', { numeric: true, className: wide })}
                        {th('signal', 'Signal', { numeric: true })}
                        {th('rule', 'Rule', { className: wide })}
                        {th('out', <><span className="max-md:sr-only">Outcome</span><span aria-hidden className="md:hidden">Result</span></>)}
                        <th scope="col"><span className="sr-only">Open</span></th>
                    </tr>
                </thead>
                <tbody>
                    {rows.map(p => {
                        const label = proposalLabel(p, 24);
                        return (
                            <tr key={p.id}>
                                <th scope="row" className="font-medium">
                                    <Link href={p.href} title={p.title} className="block truncate text-fg no-underline hover:underline max-md:max-w-32">{label}</Link>
                                </th>
                                <td className={wide}>{p.orgName}</td>
                                <td className={cn('text-right!', wide)} title={priceTitle(p.pass)}>{formatPrice(p.pass)}</td>
                                <td className={cn('text-right!', wide)} title={priceTitle(p.fail)}>{formatPrice(p.fail)}{p.currency && p.fail !== null ? ` ${p.currency}` : ''}</td>
                                <td className="text-right!">
                                    {p.signal ? (
                                        <>
                                            {formatSignal(p.signal.value)}{' '}
                                            <small className="text-xs text-fg-2 max-md:block">{p.signal.source}</small>
                                        </>
                                    ) : '—'}
                                    {p.against && (
                                        <span title="The DAO went against the signal" className={cn('ml-1.5 rounded-full px-1.5 py-px text-xs text-fg-2 shadow-[inset_0_0_0_1px_var(--border)]', wide)}>against</span>
                                    )}
                                </td>
                                <td className={wide}>{RULE_WORD[ruleKeyOf(p)]}</td>
                                <td><StateBadge proposal={p} /></td>
                                <td>
                                    <Link href={p.href} aria-label={`Open ${label}`} className="inline-grid min-h-9 min-w-6 place-items-center font-medium text-fg no-underline md:min-w-9">→</Link>
                                </td>
                            </tr>
                        );
                    })}
                </tbody>
            </table>
        </div>
    );
}
