/**
 * Families of categorical futarchy proposals, shown as one market.
 *
 * FutarchyCategoricalFactory (seer-pm/demo) can create a proposal conditional
 * on an answer of another one (parentMarket / parentOutcome), as Seer chains
 * markets on "Other": a question with candidates A, B, C and Other gets a
 * later question with D and Other, whose tokens are split from the first
 * question's Other tokens and redeem to them. A family is a root proposal and
 * every proposal chained to its answers, at any depth. Anyone can chain a
 * proposal to any answer, so the app only follows the ones the root's registry
 * metadata lists in `chainedProposals` (fetchProposalFamily listChained).
 *
 * Each answer of a family is one of:
 *   - a leaf: an answer with no proposal chained to it (A, B, C, D, the last
 *     Other). The market shows these as its answers;
 *   - chained: an answer another proposal splits (the first Other). Its tokens
 *     exist, but the market shows the chained proposal's answers, and it needs
 *     no pools.
 * Every proposal's prediction pools trade its answers' currency tokens against
 * the currency collateral, which a chained proposal shares with the root, so a
 * leaf's prediction price is its chance, as in Seer's opportunity markets.
 * The company token's price if a leaf wins is its own conditional pool's.
 *
 * A proposal conditional on an answer splits that answer's tokens, one per
 * collateral: its "source" for a collateral is the parent answer's token of
 * that collateral, and the collateral itself for the root. The router
 * (FutarchyCategoricalRouter) takes the collateral as argument in both cases.
 */

import { decodeFunctionResult, encodeFunctionData, parseAbi } from 'viem';
import { fetchOutcomePools, fetchProposalOutcomes, ifMissingMethod } from './proposalOutcomes.js';
import { cachedOnce, invalidateCache } from '../services/requestCache.js';

// FutarchyCategoricalFactory per chain, whose proposals are searched for the
// ones chained to a family's answers.
export const CATEGORICAL_FACTORY_BY_CHAIN = {
    1: process.env.NEXT_PUBLIC_MAINNET_FUTARCHY_CATEGORICAL_FACTORY || '0x2342B838f9fAFb14789B91D6702123a481496041',
    100: process.env.NEXT_PUBLIC_GNOSIS_FUTARCHY_CATEGORICAL_FACTORY || '0x4e79be3a63b09d22D4DAfcd66Feb00535A654295',
};

// FutarchyFactory per chain, which creates the Yes/No proposals. With
// CATEGORICAL_FACTORY_BY_CHAIN these are the official factories: every
// proposal the registry lists on these chains was created by one of them.
export const BINARY_FACTORY_BY_CHAIN = {
    1: '0xf9369c0F7a84CAC3b7Ef78c837cF7313309D3678',
    100: '0xa6cB18FCDC17a2B44E5cAd2d80a6D5942d30a345',
};

const FACTORY_ABI = parseAbi([
    'function marketsCount() view returns (uint256)',
    'function proposals(uint256) view returns (address)',
    'function allMarkets() view returns (address[])',
]);
const PARENT_ABI = parseAbi(['function parentMarket() view returns (address)', 'function parentOutcome() view returns (uint256)']);
const ERC20_ABI = parseAbi(['function balanceOf(address) view returns (uint256)']);
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
// Deeper chains are not followed: a market with this many follow-up questions is not one people can read.
const MAX_DEPTH = 8;

const lower = (address) => String(address ?? '').toLowerCase();

async function read(provider, address, abi, functionName, args = []) {
    const data = await provider.send('eth_call', [
        { to: address, data: encodeFunctionData({ abi, functionName, args }) },
        'latest',
    ]);
    return decodeFunctionResult({ abi, functionName, data });
}

/**
 * The proposals of `factory` chained to another proposal, by parent.
 * @returns {Promise<Map<string, Array<{address: string, parentOutcome: number}>>>} keyed by
 *   lowercase parent address, in creation order
 */
export async function fetchChainedProposals(factory, provider) {
    const count = Number(await read(provider, factory, FACTORY_ABI, 'marketsCount'));
    const addresses = await Promise.all(Array.from({ length: count }, (_, i) => read(provider, factory, FACTORY_ABI, 'proposals', [BigInt(i)])));
    const parents = await Promise.all(addresses.map((address) => Promise.all([
        read(provider, address, PARENT_ABI, 'parentMarket'),
        read(provider, address, PARENT_ABI, 'parentOutcome'),
    ]).catch(ifMissingMethod([ZERO_ADDRESS, 0n]))));
    const byParent = new Map();
    addresses.forEach((address, i) => {
        const [parent, outcome] = parents[i];
        if (parent === ZERO_ADDRESS) return;
        const list = byParent.get(lower(parent)) ?? [];
        list.push({ address, parentOutcome: Number(outcome) });
        byParent.set(lower(parent), list);
    });
    return byParent;
}

/**
 * Builds a family from proposals already read (fetchProposalOutcomes) and the
 * chained proposals by parent. One proposal per answer: when several are
 * chained to the same answer the first created is used and a warning says so.
 * A listed proposal the family does not show is a warning too.
 * @param {object} root fetchProposalOutcomes of the root
 * @param {Map<string, Array<{address: string, parentOutcome: number}>>} chained
 * @param {Map<string, object>} proposals fetchProposalOutcomes by lowercase address
 * @param {Set<string>|null} [listed] lowercase addresses of the chained proposals
 *   to follow; null follows every one
 * @returns {{root: object, warnings: Array<{code: string, message: string}>}}
 */
export function buildFamily(root, chained, proposals, listed = null) {
    const warnings = [];
    const seen = new Set();
    const notShown = (address, reason) => warnings.push({
        code: 'chained-proposal-not-shown',
        message: `${address} is listed as a follow-up question of this market but is not shown: ${reason}.`,
    });
    const build = (proposal, parent, depth) => {
        const node = { proposal, parent, children: new Map(), depth };
        if (depth >= MAX_DEPTH) return node;
        for (const { address, parentOutcome } of chained.get(lower(proposal.address)) ?? []) {
            if (listed && !listed.has(lower(address))) continue;
            seen.add(lower(address));
            const child = proposals.get(lower(address));
            if (!child || child.kind !== 'categorical' || parentOutcome >= proposal.outcomes.length
                || lower(child.companyToken) !== lower(proposal.companyToken)
                || lower(child.currencyToken) !== lower(proposal.currencyToken)) {
                if (listed) notShown(address, 'it is not a categorical question on one of these answers with the same collaterals');
                continue;
            }
            if (node.children.has(parentOutcome)) {
                warnings.push({
                    code: 'several-chained-proposals',
                    message: `More than one question follows up on \u201c${proposal.outcomes[parentOutcome].label}\u201d. This market shows the first one, ${node.children.get(parentOutcome).proposal.address}; ${address} is not shown.`,
                });
                continue;
            }
            node.children.set(parentOutcome, build(child, { node, index: parentOutcome }, depth + 1));
        }
        return node;
    };
    const family = { root: build(root, null, 0), warnings };
    for (const address of listed ?? []) {
        if (seen.has(address)) continue;
        notShown(address, root.kind === 'categorical'
            ? 'the official categorical factory did not create it on one of this market\u2019s answers'
            : 'a Yes/No market cannot have follow-up questions');
    }
    return family;
}

/**
 * A list of what a factory created, shared by every market and card for the
 * request cache's TTL. Lists only grow, so a caller that misses a proposal in
 * one reads it again with `fresh` before taking the proposal as missing.
 */
function sharedList(key, producer, fresh) {
    if (fresh) invalidateCache(key);
    return cachedOnce(key, producer);
}

/**
 * Every proposal the official factories created on a chain
 * (BINARY_FACTORY_BY_CHAIN, CATEGORICAL_FACTORY_BY_CHAIN), shared (sharedList).
 * @param {{fresh?: boolean}} [options] fresh: read again rather than share
 * @returns {Promise<Set<string>>} lowercase addresses
 */
export function fetchOfficialProposals(chainId, provider, { fresh = false } = {}) {
    const key = Number(chainId) === 1 ? 1 : 100;
    return sharedList(`futarchy:official-proposals:${key}|`, async () => {
        const factories = [BINARY_FACTORY_BY_CHAIN[key], CATEGORICAL_FACTORY_BY_CHAIN[key]].filter(Boolean);
        const lists = await Promise.all(factories.map((factory) => read(provider, factory, FACTORY_ABI, 'allMarkets')));
        return new Set(lists.flat().map(lower));
    }, fresh);
}

/**
 * Whether a market is what the page shows, as Seer's isMarketReliable and its
 * official-factory warning: a creator can deploy a proposal elsewhere, or
 * write a Reality question that pays out on something else, and
 * FutarchyCategoricalFactory takes any parentMarket whose collaterals match
 * (it calls it UNTRUSTED). Checked for every proposal on the way from the
 * page's up to the root and every one the family shows:
 *   - created by an official factory (and, when the walk up stopped, why);
 *   - all categorical once proposals are chained: binary parents and
 *     children are not supported;
 *   - each one chained on an answer of its parent, with the same collaterals;
 *   - each one's Reality question (proposal.warnings, proposalOutcomes.js);
 *   - no two answers the market shows read the same.
 * @param {{root: object, warnings: Array}} family buildFamily result
 * @param {{path: object[], official: Set<string>, maxDepth?: number}} options path: the
 *   proposals read from the page's up to the root, page's first; official:
 *   fetchOfficialProposals
 * @returns {Array<{code: string, message: string}>} family.warnings after these
 */
export function reliabilityWarnings(family, { path, official, maxDepth = MAX_DEPTH }) {
    const root = family.root.proposal;
    const proposals = [...path];
    for (const node of familyNodes(family)) {
        if (!proposals.some((p) => lower(p.address) === lower(node.proposal.address))) proposals.push(node.proposal);
    }
    const which = (p) => (lower(p.address) === lower(root.address)
        ? 'This market'
        : `The follow-up question \u201c${p.outcomes.map((outcome) => outcome.label).join(', ')}\u201d (${p.address})`);
    const warnings = [];
    const warn = (code, message) => warnings.push({ code, message });

    for (const p of proposals) {
        if (!official.has(lower(p.address))) {
            warn('unofficial-factory', `${which(p)} was not created by an official futarchy factory. It could be malicious or have misleading information.`);
        }
    }
    const top = path[path.length - 1];
    if (top.parentMarket) {
        if (!official.has(lower(top.parentMarket))) {
            warn('unofficial-parent', `${which(top)} is conditional on an answer of ${top.parentMarket}, which was not created by an official futarchy factory. Its tokens may be worth nothing.`);
        } else if (top.kind === 'categorical' && path.length > maxDepth) {
            warn('chain-too-deep', `${which(top)} is conditional on more questions than this page reads. What it pays depends on questions not shown here.`);
        }
    }
    if (proposals.length > 1 || top.parentMarket) {
        for (const p of proposals) {
            if (p.kind !== 'categorical') {
                warn('binary-in-chain', `${which(p)} is a Yes/No question chained with others. Only categorical questions can be chained, so this market may not split, merge or redeem as shown.`);
            }
        }
    }
    for (let i = 0; i + 1 < path.length; i++) {
        const [child, parent] = [path[i], path[i + 1]];
        if (child.parentOutcome >= parent.outcomes.length
            || lower(child.companyToken) !== lower(parent.companyToken)
            || lower(child.currencyToken) !== lower(parent.currencyToken)) {
            warn('parent-mismatch', `${which(child)} does not follow up an answer of ${parent.address} with the same collaterals.`);
        }
    }
    for (const p of proposals) {
        for (const warning of p.warnings ?? []) {
            warn(warning.code, lower(p.address) === lower(root.address) ? warning.message : `${which(p)}: ${warning.message}`);
        }
    }
    if (root.kind === 'categorical') {
        // As people see them: NFKC folds look-alike forms, and HTML collapses whitespace.
        const labels = familyLeaves(family).map((leaf) => leaf.label.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase());
        const repeated = [...new Set(labels.filter((label, i) => labels.indexOf(label) !== i))];
        if (repeated.length > 0) {
            warn('duplicate-answers', `More than one answer of this market reads \u201c${repeated.join('\u201d, \u201c')}\u201d. Check which question each one belongs to.`);
        }
    }
    return [...warnings, ...family.warnings];
}

/**
 * The family of a proposal: its root, found by following parentMarket up, and
 * the proposals of `factory` chained below it.
 * @param {string} proposalAddress any proposal of the family
 * @param {{send: Function}} provider batching provider (utils/rpcClient.js)
 * @param {{chainId?: number, conditionalTokens?: string, factory?: string|null,
 *   listChained?: (rootAddress: string) => Promise<string[]>, onCategorical?: () => void}} [options]
 *   listChained gives the chained proposals to follow (the root's registry
 *   metadata, adapters/registryAdapter.js); without it every one is followed.
 *   onCategorical is called as soon as the proposal is known to be categorical,
 *   before the rest of the family is read
 * @returns {Promise<{root: object, warnings: Array<{code: string, message: string}>}>}
 *   buildFamily, with reliabilityWarnings for a Yes/No proposal too
 */
export async function fetchProposalFamily(proposalAddress, provider, { chainId = 100, conditionalTokens, factory, listChained, onCategorical } = {}) {
    const options = { chainId, conditionalTokens };
    const proposals = new Map();
    const fetchOne = async (address, extra) => {
        if (!proposals.has(lower(address))) proposals.set(lower(address), await fetchProposalOutcomes(address, provider, { ...options, ...extra }));
        return proposals.get(lower(address));
    };

    const [start, shared] = await Promise.all([
        fetchOne(proposalAddress, { onCategorical }),
        fetchOfficialProposals(chainId, provider),
    ]);
    // Created since the shared list was read, or not official: read it again to tell.
    const missing = (address) => address && !shared.has(lower(address));
    const officialList = missing(start.address) || missing(start.parentMarket)
        ? await fetchOfficialProposals(chainId, provider, { fresh: true })
        : shared;
    const factoryAddress = factory === undefined ? CATEGORICAL_FACTORY_BY_CHAIN[Number(chainId) === 1 ? 1 : 100] : factory;
    const readChained = (fresh) => (factoryAddress
        ? sharedList(`futarchy:chained-proposals:${lower(factoryAddress)}|`, () => fetchChainedProposals(factoryAddress, provider), fresh)
        : Promise.resolve(new Map()));
    let chained = await readChained(false);
    const chainedAddresses = () => [...chained.values()].flat().map(({ address }) => lower(address));
    // The categorical factory's chained proposals are official too, if newer than officialList.
    const official = new Set([...officialList, ...chainedAddresses()]);
    const withWarnings = (family, path) => ({
        ...family,
        warnings: reliabilityWarnings(family, { path, official: new Set([...official, ...chainedAddresses()]) }),
    });

    if (start.kind !== 'categorical') {
        // A Yes/No proposal has no answers to follow up. Anyone can chain a
        // categorical one on it, so only one its registry entry lists is a
        // warning (buildFamily); the registry is asked only when one is chained.
        const listed = listChained && chained.has(lower(start.address))
            ? new Set((await listChained(start.address)).map(lower))
            : null;
        return withWarnings(buildFamily(start, new Map(), proposals, listed), [start]);
    }
    // Up through official proposals only: one deployed elsewhere may answer
    // anything, and the page warns about it instead (reliabilityWarnings).
    const path = [start];
    let root = start;
    for (let depth = 0; root.parentMarket && official.has(lower(root.parentMarket)) && depth < MAX_DEPTH; depth++) {
        root = await fetchOne(root.parentMarket);
        path.push(root);
    }
    const listed = listChained ? new Set((await listChained(root.address)).map(lower)) : null;
    if (listed && [...listed].some((address) => !chainedAddresses().includes(address))) chained = await readChained(true);

    // Read every proposal below the root, level by level.
    let level = [root];
    for (let depth = 0; level.length > 0 && depth < MAX_DEPTH; depth++) {
        const next = level.flatMap((proposal) => (chained.get(lower(proposal.address)) ?? []).map(({ address }) => address))
            .filter((address) => !listed || listed.has(lower(address)));
        // A listed proposal that cannot be read fails the family rather than
        // leaving its answers out; an unlisted one is only skipped.
        level = await Promise.all(next.map((address) => (listed ? fetchOne(address) : fetchOne(address).catch(() => null))));
        level = level.filter((proposal) => proposal?.kind === 'categorical');
    }
    return withWarnings(buildFamily(root, chained, proposals, listed), path);
}

/** Every proposal of a family, root first, parents before their chained proposals. */
export function familyNodes(family) {
    const nodes = [];
    const visit = (node) => {
        nodes.push(node);
        [...node.children.keys()].sort((a, b) => a - b).forEach((index) => visit(node.children.get(index)));
    };
    visit(family.root);
    return nodes;
}

export const answerKey = (node, index) => `${lower(node.proposal.address)}:${index}`;
export const invalidKey = (node) => `${lower(node.proposal.address)}:invalid`;

/**
 * The token a proposal of the family splits for a side: the parent answer's
 * token, or the collateral for the root.
 * @param {'company'|'currency'} side
 * @returns {{address: string, name: string|null}}
 */
export function sourceToken(node, side) {
    if (!node.parent) {
        return { address: side === 'company' ? node.proposal.companyToken : node.proposal.currencyToken, name: null };
    }
    return node.parent.node.proposal.outcomes[node.parent.index][side];
}

/** The answers above a node, root first: [{node, index}], the answer each proposal on the way is chained to. */
export function ancestors(node) {
    const path = [];
    for (let step = node.parent; step; step = step.node.parent) path.unshift(step);
    return path;
}

/**
 * The answers the market shows, in order: each proposal's answers with the
 * chained ones replaced by the chained proposal's answers.
 * @returns {Array<{key: string, label: string, isInvalid: false, company: object, currency: object,
 *   node: object, index: number, path: Array<{node: object, index: number}>}>}
 */
export function familyLeaves(family) {
    const leaves = [];
    const visit = (node) => node.proposal.outcomes.forEach((outcome, index) => {
        const child = node.children.get(index);
        if (child) visit(child);
        else leaves.push({ key: answerKey(node, index), label: outcome.label, isInvalid: false, ...outcome, node, index, path: ancestors(node) });
    });
    visit(family.root);
    return leaves;
}

/**
 * Every outcome slot of every proposal of the family, for positions: answers,
 * chained answers marked `chained`, and each proposal's INVALID. `depth` 0 is
 * the root's.
 */
export function familySlots(family) {
    return familyNodes(family).flatMap((node) => {
        return [
            ...node.proposal.outcomes.map((outcome, index) => ({
                key: answerKey(node, index),
                label: outcome.label,
                isInvalid: false,
                chained: node.children.has(index),
                company: outcome.company,
                currency: outcome.currency,
                node,
                index,
                depth: node.depth,
            })),
            {
                key: invalidKey(node),
                // Not named after the answer it follows up: that is usually a
                // hidden "Other". Its depth shows which question it belongs to.
                label: 'Invalid',
                isInvalid: true,
                chained: false,
                ...node.proposal.invalid,
                node,
                index: node.proposal.outcomes.length,
                depth: node.depth,
            },
        ];
    });
}

/**
 * Adds the pools to the family's answers (fetchOutcomePools per proposal).
 * @param {Map<object, Array>} poolsByNode fetchOutcomePools result by node
 * @returns {{leaves: Array, all: Array}} leaves: familyLeaves with conditional,
 *   prediction and chance (the prediction price, or residualChance); all: every
 *   answer of every proposal with its pools and a label naming the answer a
 *   follow-up one hangs from, for the liquidity screens. Chained answers
 *   (chained: true) need no pools, but keep the ones made before they were
 *   followed up; a residual answer (residual: true) needs none either.
 */
export function attachFamilyPools(family, poolsByNode) {
    const rowOf = (node, index) => poolsByNode.get(node)?.[index] ?? null;
    const chanceOf = residualChance((node, index) => rowOf(node, index)?.prediction?.price ?? null);
    const leaves = familyLeaves(family).map((leaf) => {
        const own = rowOf(leaf.node, leaf.index);
        return {
            ...leaf,
            conditional: own?.conditional ?? null,
            prediction: own?.prediction ?? null,
            chance: chanceOf(leaf.node, leaf.index),
        };
    });
    const all = familyNodes(family).flatMap((node) => (poolsByNode.get(node) ?? []).map((row, index) => ({
        ...row,
        key: answerKey(node, index),
        label: node.parent ? `${row.label} (${node.parent.node.proposal.outcomes[node.parent.index].label})` : row.label,
        chained: node.children.has(index),
        residual: !row.conditional && !row.prediction && chanceOf(node, index) !== null,
    })));
    return { leaves, all };
}

/**
 * The chance of each answer: its prediction price, or, for the last answer of
 * a proposal without one (the "Other" a market chains on, which needs no
 * pools, as in Seer's opportunity markets), what its siblings leave of the
 * proposal's whole chance: 1 for the root, the chance of the parent answer
 * for a chained proposal. Null when a sibling has no price either, or the
 * siblings' prices add up to more than the whole.
 * @param {(node: object, index: number) => number|null} priceOf prediction price
 * @returns {(node: object, index: number) => number|null}
 */
function residualChance(priceOf) {
    const chanceOf = (node, index) => {
        const price = priceOf(node, index);
        const last = node.proposal.outcomes.length - 1;
        if (price !== null || index !== last) return price;
        const siblings = node.proposal.outcomes.slice(0, last).map((_, i) => priceOf(node, i));
        if (siblings.includes(null)) return null;
        const whole = node.parent ? chanceOf(node.parent.node, node.parent.index) : 1;
        if (whole === null) return null;
        const rest = whole - siblings.reduce((sum, value) => sum + value, 0);
        // Prices that add up to the whole leave a float a hair below zero.
        return rest > -1e-9 ? Math.max(rest, 0) : null;
    };
    return chanceOf;
}

/** Reads every proposal's pools and attaches them (attachFamilyPools). */
export async function fetchFamilyPools(family, provider, { chainId = 100 } = {}) {
    const nodes = familyNodes(family);
    const pools = await Promise.all(nodes.map((node) => fetchOutcomePools(node.proposal, provider, { chainId })));
    return attachFamilyPools(family, new Map(nodes.map((node, i) => [node, pools[i]])));
}

/** Every token of the family whose balance the positions show: both collaterals and every outcome token. */
export function familyTokens(family) {
    const { companyToken, currencyToken } = family.root.proposal;
    return [companyToken, currencyToken, ...familySlots(family).flatMap((slot) => [slot.company.address, slot.currency.address])];
}

/**
 * Balances of an account in every token of familyTokens, in one batched round.
 * @returns {Promise<Map<string, bigint>>} keyed by lowercase token address
 */
export async function fetchFamilyBalances(family, account, provider) {
    const tokens = familyTokens(family);
    const values = await Promise.all(tokens.map((token) => read(provider, token, ERC20_ABI, 'balanceOf', [account])));
    return new Map(tokens.map((token, i) => [lower(token), values[i]]));
}

const balanceOf = (balances, token) => balances?.get(lower(token)) ?? 0n;
const min = (values) => values.reduce((a, b) => (b < a ? b : a));

/**
 * How much of a side's collateral merging can give back: merging a proposal
 * takes the same amount of every one of its tokens, INVALID included, and the
 * tokens of a chained answer can also come from merging its proposal.
 * @param {'company'|'currency'} side
 */
export function familyMergeable(family, balances, side, node = family.root) {
    const tokens = [...node.proposal.outcomes, node.proposal.invalid];
    return min(tokens.map((outcome, index) => {
        const child = node.children.get(index);
        return balanceOf(balances, outcome[side].address) + (child ? familyMergeable(family, balances, side, child) : 0n);
    }));
}

const step = (node, side, amount) => ({
    proposal: node.proposal.address,
    collateralToken: side === 'company' ? node.proposal.companyToken : node.proposal.currencyToken,
    sourceToken: sourceToken(node, side),
    amount,
    node,
});

/**
 * Splitting `amount` of a side's collateral into the market's answers: the
 * root, then every chained proposal with the same amount of the answer's
 * tokens it is chained to, parents first.
 * @returns {Array<{proposal: string, collateralToken: string, sourceToken: {address: string, name: string|null}, amount: bigint, node: object}>}
 */
export function familySplitPlan(family, side, amount) {
    return familyNodes(family).map((node) => step(node, side, amount));
}

/**
 * Merging `amount` of every answer back into a side's collateral: what the
 * account lacks of a chained answer's tokens is merged from its proposal
 * first, so the steps run deepest first and the root last.
 * @returns {Array<{proposal: string, collateralToken: string, outcomeTokens: string[], amount: bigint, node: object}>}
 */
export function familyMergePlan(family, side, amount, balances, node = family.root) {
    const tokens = [...node.proposal.outcomes, node.proposal.invalid];
    const childSteps = [...node.children.entries()].sort(([a], [b]) => a - b).flatMap(([index, child]) => {
        const short = amount - balanceOf(balances, tokens[index][side].address);
        return short > 0n ? familyMergePlan(family, side, short, balances, child) : [];
    });
    return [...childSteps, { ...step(node, side, amount), outcomeTokens: tokens.map((outcome) => outcome[side].address) }];
}

/**
 * What a trade spending `amount` of a leaf's token of a side has to split
 * first: what the account lacks of it comes from splitting the leaf's
 * proposal, whose source token comes from its parent's, and so on up to the
 * collateral. Parents first.
 * @param {object} leaf familyLeaves row
 * @returns {{steps: Array, available: bigint}} available is the most the
 *   account can spend: the token held plus every source above it
 */
export function tradeSplitPlan(leaf, side, amount, balances) {
    const nodes = [...leaf.path.map(({ node }) => node), leaf.node];
    const held = (token) => balanceOf(balances, token.address);
    const steps = [];
    let need = amount - held(leaf[side]);
    for (let i = nodes.length - 1; i >= 0 && need > 0n; i--) {
        steps.unshift(step(nodes[i], side, need));
        need -= held(sourceToken(nodes[i], side));
    }
    const available = held(leaf[side]) + nodes.reduce((total, node) => total + held(sourceToken(node, side)), 0n);
    return { steps, available };
}

/**
 * The resolution of a family from each proposal's (fetchOnChainResolutions):
 * the root's winning answer, and when a proposal is chained to it that
 * proposal's, down to a leaf or INVALID.
 * @param {(node: object) => {resolved: boolean, outcome?: string, outcomeIndex?: number}|null} resolutionOf
 * @returns {{resolved: boolean, winner: object|null, pending: object|null, paid: Array<{node: object, index: number}>}}
 *   winner: the familyLeaves or familySlots row that pays; pending: the
 *   chained proposal still unresolved below a resolved answer; paid: the
 *   slot each resolved proposal on the way pays, root first
 */
export function familyResolution(family, resolutionOf) {
    const paid = [];
    for (let node = family.root; node;) {
        const resolution = resolutionOf(node);
        if (!resolution?.resolved) return { resolved: false, winner: null, pending: node === family.root ? null : node, paid };
        const answers = node.proposal.outcomes.length;
        const index = resolution.outcome === 'invalid' ? answers : resolution.outcomeIndex;
        if (!Number.isInteger(index) || index > answers) return { resolved: true, winner: null, pending: null, paid };
        paid.push({ node, index });
        const child = node.children.get(index);
        if (!child) {
            const winner = familySlots(family).find((slot) => slot.node === node && slot.index === index);
            return { resolved: true, winner, pending: null, paid };
        }
        node = child;
    }
    return { resolved: false, winner: null, pending: null, paid };
}

/**
 * Redeeming what won: the deepest resolved proposal first, whose winning
 * tokens pay the parent answer's tokens, then each parent with what it held
 * plus what the step below paid. A chained proposal that is not resolved yet
 * keeps its tokens; the steps above redeem what is already held.
 * @param {ReturnType<typeof familyResolution>} resolution
 * @returns {Array<{proposal: string, node: object, company: object, currency: object, amounts: {company: bigint, currency: bigint}}>}
 *   deepest first, only steps with something to redeem
 */
export function familyRedeemPlan(resolution, balances) {
    const steps = [];
    let paidBelow = { company: 0n, currency: 0n };
    for (const { node, index } of [...resolution.paid].reverse()) {
        const slot = index < node.proposal.outcomes.length ? node.proposal.outcomes[index] : node.proposal.invalid;
        const amounts = {
            company: balanceOf(balances, slot.company.address) + paidBelow.company,
            currency: balanceOf(balances, slot.currency.address) + paidBelow.currency,
        };
        steps.push({ proposal: node.proposal.address, node, company: slot.company, currency: slot.currency, amounts });
        paidBelow = amounts;
    }
    return steps.filter(({ amounts }) => amounts.company > 0n || amounts.currency > 0n);
}
