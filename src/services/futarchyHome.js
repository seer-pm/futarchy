/**
 * Futarchy home data: the aggregator's visible organizations and proposals,
 * each proposal with its pass and fail prices, its TWAP and its signal.
 *
 * Sources, each fetched once per page load (requestCache):
 *   - registry snapshot: organizations, proposals and their metadata
 *   - candles indexer: CONDITIONAL pools with their last price and the
 *     proposal's company and currency tokens, one request per chain
 *   - candles indexer: hourly candles inside each ended TWAP window (or the
 *     hour a closed proposal without one closed in), one request per chain
 *   - chain: resolution of the proposals the registry has not settled
 *
 * Signal rules live in utils/futarchySignal.js.
 */

import { getSubgraphEndpoint, isChainSupported } from '../config/subgraphEndpoints';
import { detectProposalChain, fetchUnsettledResolutions } from '../hooks/useAggregatorProposals';
import { resolutionKey } from '../utils/onChainResolution';
import { isProposalArchived, isProposalHidden, resolveMarketStatus } from '../utils/proposalLifecycle';
import {
    adviceOf, gapPct, proposalCode, ruleOf, twapFromCandles, twapWindow, wentAgainst,
} from '../utils/futarchySignal';
import { fetchCandlesInWindow, resolveCandleWindow } from '../utils/candleWindowQuery';
import { readGraphqlData } from '../utils/graphqlResponse';
import { getMarketUrl } from '../utils/urlUtils';
import { fetchRegistrySnapshot } from './registrySnapshot';
import { cachedOnce } from './requestCache';

const HOUR = 3600;

function parseMetadata(s) {
    if (!s) return {};
    try { return JSON.parse(s); } catch { return {}; }
}

const sameAddress = (a, b) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

// Hidden entries show only to their owner or editor, as in the other lists
function visibleTo(metadata, wallet, ...admins) {
    if (metadata.visibility !== 'hidden') return true;
    return !!wallet && admins.some(a => sameAddress(a, wallet) && !/^0x0+$/.test(a));
}

async function postGraphql(chainId, query, variables) {
    const endpoint = getSubgraphEndpoint(chainId);
    const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(variables ? { query, variables } : { query }),
    });
    return readGraphqlData(response, 'Candles request');
}

// CONDITIONAL pools of the proposals on one chain, keyed by proposal address
function fetchPools(chainId, addresses) {
    const ids = [...addresses].sort();
    return cachedOnce(`home:pools:${chainId}:${ids.join(',')}`, async () => {
        const data = await postGraphql(chainId, `
            query HomePools($ids: [String!]!) {
                pools(where: { proposal_in: $ids, type: "CONDITIONAL" }, first: 1000) {
                    id
                    outcomeSide
                    price
                    proposal { id companyToken { symbol } currencyToken { symbol } }
                }
            }`, { ids });
        const byProposal = {};
        for (const pool of data.pools || []) {
            const key = pool.proposal?.id?.toLowerCase();
            if (!key) continue;
            const entry = byProposal[key] ||= {
                yes: null, no: null,
                token: pool.proposal.companyToken?.symbol || null,
                currency: pool.proposal.currencyToken?.symbol || null,
            };
            const side = String(pool.outcomeSide).toUpperCase() === 'YES' ? 'yes' : String(pool.outcomeSide).toUpperCase() === 'NO' ? 'no' : null;
            if (side) entry[side] = { id: pool.id, price: Number(pool.price) };
        }
        return byProposal;
    });
}

const ADDRESS_RE = /^0x[a-fA-F0-9]{40}$/;

/**
 * The answers of each categorical proposal on one chain, keyed by proposal
 * address, as the market page shows them: an answer that a follow-up question
 * splits again, such as "Other", gives way to that question's answers. Only
 * the follow-up questions the proposal's registry entry lists
 * (chainedProposals) count, as on the market page. Yes/No proposals get none.
 * @returns {Promise<Record<string, Array<{label: string, pool: string|null, price: number|null}>>>}
 */
function fetchAnswers(chainId, entries) {
    const listed = (e) => (Array.isArray(e.metadata.chainedProposals) ? e.metadata.chainedProposals : [])
        .filter(a => ADDRESS_RE.test(a)).map(a => a.toLowerCase());
    const ids = [...new Set(entries.flatMap(e => [e.proposalAddress.toLowerCase(), ...listed(e)]))].sort();
    return cachedOnce(`home:answers:${chainId}:${ids.join(',')}`, async () => {
        const data = await postGraphql(chainId, `
            query HomeAnswers($ids: [String!]!) {
                proposals(where: { id_in: $ids }, first: 1000) {
                    id
                    outcomes
                    parentMarket { id }
                    parentOutcome
                    pools(where: { type: "CONDITIONAL" }, first: 100) { id outcomeIndex price }
                }
            }`, { ids });
        const byId = new Map((data.proposals || []).map(p => [p.id.toLowerCase(), p]));
        const leaves = (proposal, follow) => proposal.outcomes.flatMap((label, index) => {
            const next = follow.find(c => byId.get(c)?.outcomes?.length
                && byId.get(c).parentMarket?.id?.toLowerCase() === proposal.id.toLowerCase()
                && Number(byId.get(c).parentOutcome) === index);
            if (next) return leaves(byId.get(next), follow.filter(c => c !== next));
            const pool = proposal.pools?.find(p => Number(p.outcomeIndex) === index);
            return [{ label, pool: pool?.id || null, price: pool ? Number(pool.price) : null }];
        });
        const answers = {};
        for (const e of entries) {
            const root = byId.get(e.proposalAddress.toLowerCase());
            if (root?.outcomes?.length) answers[root.id.toLowerCase()] = leaves(root, listed(e));
        }
        return answers;
    });
}

/*
 * Mean hourly price over each window (twapFromCandles): the candles in it,
 * plus the last candle before it so the first hours have a price. One aliased request per chain; pool IDs are inlined so
 * the /candles/graphql proxy can chain-prefix them.
 */
function fetchWindowMeans(chainId, targets) {
    const key = targets.map(t => `${t.pool}:${t.startUnix}:${t.endUnix}`).sort().join(',');
    return cachedOnce(`home:means:${chainId}:${key}`, async () => {
        const fields = targets.map((t, i) => `
            in${i}: candles(first: 1000, orderBy: periodStartUnix, orderDirection: asc,
                where: { pool: "${t.pool}", period: 3600, periodStartUnix_gte: ${t.startUnix}, periodStartUnix_lt: ${t.endUnix} }) { periodStartUnix close }
            pre${i}: candles(first: 1, orderBy: periodStartUnix, orderDirection: desc,
                where: { pool: "${t.pool}", period: 3600, periodStartUnix_lt: ${t.startUnix} }) { periodStartUnix close }`).join('');
        const data = await postGraphql(chainId, `{${fields}\n}`);
        return targets.map((t, i) => twapFromCandles([...(data[`pre${i}`] || []), ...(data[`in${i}`] || [])], t.startUnix, t.endUnix));
    });
}

function groupByChain(items) {
    const map = new Map();
    for (const item of items) {
        if (!getSubgraphEndpoint(item.chainId)) continue;
        if (!map.has(item.chainId)) map.set(item.chainId, []);
        map.get(item.chainId).push(item);
    }
    return map;
}

// Failures stay per chain, so one indexer outage leaves the other chain's prices
async function perChain(items, fn) {
    const results = await Promise.all([...groupByChain(items)].map(async ([chainId, list]) => {
        try {
            return [chainId, await fn(chainId, list)];
        } catch (e) {
            console.warn(`[futarchyHome] candles request failed on chain ${chainId}:`, e.message);
            return [chainId, null];
        }
    }));
    return new Map(results);
}

/**
 * @param {string} aggregatorAddress
 * @param {string|null} wallet  shows hidden entries to their owner or editor
 * @param {number} [nowUnix]
 * @returns {Promise<{ organizations: Array, proposals: Array }>}
 *   proposals newest first (by close time; an open one without a close time
 *   first); each organization lists its own the same way. See buildProposal for a proposal's fields.
 */
export async function fetchFutarchyHome(aggregatorAddress, wallet = null, nowUnix = Math.floor(Date.now() / 1000)) {
    const { organizations, proposalEntities } = await fetchRegistrySnapshot(aggregatorAddress);

    const orgs = new Map();
    for (const o of organizations) {
        const meta = parseMetadata(o.metadata);
        if (meta.archived === true || meta.archived === 'true') continue;
        // Chains without an indexer (4663 for NVIDIA) have no prices to show
        if (meta.chain && !isChainSupported(Number(meta.chain))) continue;
        if (!visibleTo(meta, wallet, o.owner, o.editor)) continue;
        orgs.set(o.id, { raw: o, meta });
    }

    const entries = [];
    for (const p of proposalEntities) {
        const org = orgs.get(p.organization?.id);
        const meta = parseMetadata(p.metadata);
        if (!org || !p.proposalAddress || isProposalArchived(meta)) continue;
        if (isProposalHidden(meta) && !visibleTo(meta, wallet, p.owner, org.raw.owner, org.raw.editor)) continue;
        const chainId = detectProposalChain(meta, org.meta);
        if (!isChainSupported(chainId)) continue;
        entries.push({
            entity: p,
            org,
            metadata: meta,
            proposalAddress: p.proposalAddress,
            chainId,
            onChainResolution: null,
        });
    }

    // Prices and on-chain resolutions are independent; read them together
    const [pools, answers, resolutions] = await Promise.all([
        perChain(entries, (chainId, list) => fetchPools(chainId, list.map(e => e.proposalAddress.toLowerCase()))),
        perChain(entries, fetchAnswers),
        fetchUnsettledResolutions(entries).catch((e) => {
            console.warn('[futarchyHome] on-chain resolution check failed:', e.message);
            return new Map();
        }),
    ]);
    for (const e of entries) {
        e.onChainResolution = resolutions.get(resolutionKey(e.chainId, e.proposalAddress)) || null;
        e.pools = pools.get(e.chainId)?.[e.proposalAddress.toLowerCase()] || null;
        e.answers = answers.get(e.chainId)?.[e.proposalAddress.toLowerCase()] || null;
        e.window = twapWindow(e.metadata);
        e.status = resolveMarketStatus({ ...e.metadata, onChainResolution: e.onChainResolution }, nowUnix);
        // Pools keep trading after a proposal closes, so its last prices drift.
        // A closed proposal reads the TWAP of its ended window, else the prices
        // of the hour it closed in; only an open one reads its last prices.
        const close = e.status.state !== 'active' && e.status.closeTime;
        e.read = e.window && e.window.endUnix <= nowUnix ? { ...e.window, source: 'TWAP' }
            : close ? { startUnix: Math.floor(close / HOUR) * HOUR, endUnix: Math.floor(close / HOUR) * HOUR + HOUR, source: 'at close' }
            : null;
    }

    // Both sides, or every answer with a pool, of every window above, one request per chain
    const target = (e, side, pool) => ({ entry: e, side, chainId: e.chainId, pool, startUnix: e.read.startUnix, endUnix: e.read.endUnix });
    const targets = entries.flatMap(e => (!e.read ? []
        : e.answers ? e.answers.flatMap((a, i) => (a.pool ? [target(e, i, a.pool)] : []))
        : e.pools?.yes && e.pools?.no ? ['yes', 'no'].map(side => target(e, side, e.pools[side].id))
        : []));
    const means = await perChain(targets, fetchWindowMeans);
    const readOf = new Map();
    for (const [chainId, values] of means) {
        if (!values) continue;
        targets.filter(t => t.chainId === chainId).forEach((t, i) => {
            const entry = readOf.get(t.entry) || { source: t.entry.read.source };
            entry[t.side] = values[i];
            readOf.set(t.entry, entry);
        });
    }

    // A proposal with no close time yet is still open, so it is the newest
    const closeOf = (p) => p.closeTime || Number.MAX_SAFE_INTEGER;
    const proposals = entries
        .map(e => buildProposal(e, readOf.get(e)))
        .sort((a, b) => closeOf(b) - closeOf(a));

    const orgList = [...orgs.values()].map(({ raw, meta }) => {
        const own = proposals.filter(p => p.orgId === raw.id);
        const sample = own.find(p => p.token) || null;
        return {
            id: raw.id,
            name: raw.name || 'Unknown organization',
            description: (raw.description || '').trim(),
            owner: raw.owner || null,
            // Chain, token and currency all describe the same proposal, the
            // newest priced one, since an organization can trade on several chains
            chainId: sample?.chainId ?? (meta.chain ? Number(meta.chain) : (own[0]?.chainId ?? 100)),
            token: sample?.token || meta.ticker || null,
            currency: sample?.currency || null,
            href: `/milestones?company_id=${raw.id}`,
            proposals: own,
            passed: own.filter(p => p.outcome === 'yes').length,
            rejected: own.filter(p => p.outcome === 'no').length,
        };
    }).sort((a, b) => b.proposals.length - a.proposals.length);

    return { organizations: orgList, proposals };
}

/**
 * @param read  the mean pass and fail prices over the proposal's TWAP window
 *   ({ yes, no, source: 'TWAP' }) or over the hour it closed in ('at close');
 *   none for an open proposal, which reads its last prices
 */
function buildProposal(e, read) {
    const { entity, metadata, status } = e;
    const readGap = read ? gapPct(read.yes, read.no) : null;
    const twapGap = read?.source === 'TWAP' ? readGap : null;
    // Pass and fail are the prices the signal comes from
    const [pass, fail] = readGap !== null ? [read.yes, read.no]
        : read ? [null, null]
        : [e.pools?.yes?.price ?? null, e.pools?.no?.price ?? null];
    const gap = readGap ?? gapPct(pass, fail);
    const signal = gap === null ? null : { value: gap, source: read?.source || 'last prices' };
    // A categorical proposal has answers instead of pass and fail, highest price first
    const answers = e.answers
        ? e.answers.map((a, i) => ({ label: a.label, price: read ? read[i] ?? null : a.price }))
            .sort((x, y) => (y.price ?? -1) - (x.price ?? -1))
        : null;
    const rule = ruleOf(metadata);
    const outcome = status.state === 'resolved' ? status.outcome : null;
    const question = (entity.displayNameQuestion || '').trim();
    const event = (entity.displayNameEvent || '').trim();

    return {
        id: entity.id,
        address: entity.proposalAddress,
        href: getMarketUrl(entity.proposalAddress),
        code: proposalCode(event, question, entity.description),
        question,
        event,
        title: [question, event].filter(Boolean).join(' ') || 'Untitled proposal',
        orgId: e.org.raw.id,
        orgName: e.org.raw.name || 'Unknown organization',
        chainId: e.chainId,
        state: status.state,
        outcome,
        closeTime: status.closeTime,
        pass,
        fail,
        answers,
        token: e.pools?.token || null,
        currency: e.pools?.currency || null,
        pools: e.pools ? { yes: e.pools.yes?.id || null, no: e.pools.no?.id || null } : null,
        startCandleUnix: Number(metadata.startCandleUnix) || null,
        twapWindow: e.window,
        twap: twapGap !== null ? { pass: read.yes, fail: read.no, gap: twapGap } : null,
        signal,
        rule,
        // The rule reads the TWAP; last prices drift after resolution, so they advise nothing
        advice: twapGap !== null ? adviceOf(twapGap, rule) : null,
        against: wentAgainst(twapGap, outcome),
    };
}

/**
 * Every hourly candle of a proposal's pass and fail pools over its chart
 * window (startCandleUnix to its close, or now), as { yes, no } arrays.
 */
export function fetchProposalCandles(proposal, nowUnix = Math.floor(Date.now() / 1000)) {
    const { yes, no } = proposal.pools || {};
    if (!yes || !no || !getSubgraphEndpoint(proposal.chainId)) return Promise.resolve({ yes: [], no: [] });
    const range = resolveCandleWindow({ startUnix: proposal.startCandleUnix, closeUnix: proposal.closeTime, nowUnix });
    return cachedOnce(`home:series:${proposal.chainId}:${yes}:${no}:${range.fromUnix}:${range.toUnix}`, () =>
        fetchCandlesInWindow(
            (query) => postGraphql(proposal.chainId, query),
            [{ alias: 'yes', id: yes }, { alias: 'no', id: no }],
            range,
        ));
}
