/**
 * Token Holders
 *
 * Who holds each outcome token of a proposal, for the Top holders tab.
 *
 * The futarchy candles indexer has swaps, pools and candles but no balances,
 * so the balances come from Seer's markets indexer (seer-pm/seer-indexer),
 * whose TokenBalance rows track every outcome token of FutarchyFactory and
 * FutarchyCategoricalFactory proposals. Its URL is the one @seer-pm/sdk uses
 * (getSubgraphUrl('seer')), so it moves with the SDK.
 *
 * The token list and the pools come from the candles indexer. Pools hold
 * most of each token as liquidity, so like Seer's Top Holders they are left
 * out, as is dust: what remains is the tokens wallets hold.
 */

import { formatUnits } from 'viem';
import { SUBGRAPH_ENDPOINTS } from '../config/subgraphEndpoints.js';
import { readGraphqlData } from '../utils/graphqlResponse.js';
import { cachedOnce } from './requestCache.js';

const PAGE_SIZE = 1000;
// Holders read per token at most; a token with more is reported as truncated.
export const MAX_HOLDERS_PER_TOKEN = 10 * PAGE_SIZE;
// Holders the tab lists per token.
export const TOP_HOLDERS_COUNT = 10;
// Smaller balances (0.000001 of an 18-decimal token) are rounding dust left by trades.
export const DUST = 10n ** 12n;
// Tokens read from the Seer indexer at once.
const CONCURRENCY = 4;
// Outcome tokens; the candles indexer also lists the collaterals.
const OUTCOME_ROLES = new Set(['YES_COMPANY', 'NO_COMPANY', 'YES_CURRENCY', 'NO_CURRENCY', 'ANSWER_COMPANY', 'ANSWER_CURRENCY']);

// The candles indexer prefixes IDs with the chain on some chains ("1-0x…").
const bareId = (id) => id.replace(/^\d+-/, '').toLowerCase();

async function graphql(endpoint, query, variables, label) {
    const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(variables ? { query, variables } : { query }),
    });
    return readGraphqlData(response, label);
}

// fn over items, at most `limit` at a time, results in order.
async function mapLimit(items, limit, fn) {
    const results = new Array(items.length);
    let next = 0;
    const worker = async () => {
        while (next < items.length) {
            const i = next++;
            results[i] = await fn(items[i], i);
        }
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
    return results;
}

// Every row of one candles list, a page at a time. The proposal ID is
// inlined: the candles proxy chain-prefixes literals, not variables (see
// services/conditionalPools.js).
async function candlesList(chainId, entity, fields, proposalId) {
    const rows = [];
    for (let skip = 0; ; skip += PAGE_SIZE) {
        const data = await graphql(SUBGRAPH_ENDPOINTS[chainId], `{
            ${entity}(first: ${PAGE_SIZE}, skip: ${skip}, orderBy: id, where: { proposal: "${proposalId}" }) { ${fields} }
        }`, null, `Proposal ${entity}`);
        const page = data[entity];
        if (!Array.isArray(page)) throw new Error(`Proposal ${entity} missing from the response`);
        rows.push(...page);
        if (page.length < PAGE_SIZE) return rows;
    }
}

// The outcome tokens and pools of one proposal.
function fetchProposalTokens(chainId, proposalId) {
    const id = proposalId.toLowerCase();
    return cachedOnce(`candles:proposal-tokens:${chainId}:${id}`, async () => {
        const [tokens, pools] = await Promise.all([
            candlesList(chainId, 'whitelistedTokens', 'id symbol role outcomeIndex', id),
            candlesList(chainId, 'pools', 'id', id),
        ]);
        return { tokens, pools };
    });
}

// The holders of one token outside `pools` and above dust, largest first,
// a page at a time; ties are ordered by account so pages never overlap.
async function fetchTokenHolders(seerUrl, chainId, token, pools) {
    const holders = [];
    for (let offset = 0; offset < MAX_HOLDERS_PER_TOKEN; offset += PAGE_SIZE) {
        const data = await graphql(seerUrl, `query($chainId: numeric!, $token: String!, $pools: [String!]!, $dust: numeric!, $offset: Int!) {
            TokenBalance(
                limit: ${PAGE_SIZE}
                offset: $offset
                order_by: [{ balance: desc }, { account: asc }]
                where: { chainId: { _eq: $chainId }, token: { _eq: $token }, account: { _nin: $pools }, balance: { _gte: $dust } }
            ) { account balance }
        }`, { chainId: String(chainId), token, pools, dust: DUST.toString(), offset }, 'Token holders');
        const page = data.TokenBalance;
        if (!Array.isArray(page)) throw new Error('Token holders missing from the response');
        // Every futarchy outcome token has 18 decimals (Wrapped1155 data)
        holders.push(...page.map((row) => ({ address: row.account.toLowerCase(), balance: Number(formatUnits(BigInt(row.balance), 18)) })));
        if (page.length < PAGE_SIZE) return { holders, truncated: false };
    }
    return { holders, truncated: true };
}

/**
 * @param {number} chainId
 * @param {string[]} proposalIds every proposal of the market (a categorical family has several)
 * @param {{seerUrl?: string}} [options] the Seer indexer, by default the SDK's
 * @returns {Promise<Array<{token: string, symbol: string, role: string, outcomeIndex: number|null,
 *   holders: Array<{address: string, balance: number}>, total: number, truncated: boolean, error: string|null}>>}
 *   one entry per outcome token, company tokens first, holders by balance. A
 *   token whose holders could not be read has `error`; if none could, this throws.
 */
export async function fetchProposalHolders(chainId, proposalIds, { seerUrl } = {}) {
    if (!SUBGRAPH_ENDPOINTS[chainId]) throw new Error(`Unsupported chain: ${chainId}`);

    const proposals = await mapLimit(proposalIds, CONCURRENCY, (id) => fetchProposalTokens(chainId, id));
    const pools = [...new Set(proposals.flatMap((p) => p.pools.map((pool) => bareId(pool.id))))];
    const tokens = proposals
        .flatMap((p) => p.tokens)
        .filter((t) => OUTCOME_ROLES.has(t.role))
        .map((t) => ({ ...t, id: bareId(t.id) }));
    if (tokens.length === 0) return [];

    const url = seerUrl ?? (await import('@seer-pm/sdk/subgraph')).getSubgraphUrl('seer', chainId);
    const reads = await mapLimit(tokens, CONCURRENCY, (t) => fetchTokenHolders(url, chainId, t.id, pools)
        .catch((error) => ({ holders: [], truncated: false, error: error.message || 'Request failed' })));
    if (reads.every((read) => read.error)) throw new Error(reads[0].error);

    const isCompany = (role) => role.endsWith('COMPANY');
    return tokens
        .map((t, i) => ({
            token: t.id,
            symbol: t.symbol,
            role: t.role,
            outcomeIndex: t.outcomeIndex ?? null,
            holders: reads[i].holders,
            total: reads[i].holders.reduce((sum, h) => sum + h.balance, 0),
            truncated: reads[i].truncated,
            error: reads[i].error ?? null,
        }))
        .sort((a, b) => Number(isCompany(b.role)) - Number(isCompany(a.role))
            // Answers in order; a binary proposal's tokens have none, so Yes before No
            || (a.outcomeIndex ?? 0) - (b.outcomeIndex ?? 0)
            || Number(b.role.startsWith('YES')) - Number(a.role.startsWith('YES')));
}
