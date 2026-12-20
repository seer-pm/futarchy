/**
 * Outcomes and outcome tokens of a futarchy proposal, read from the chain.
 *
 * Two kinds of proposal share FutarchyProposal (seer-pm/demo contracts):
 *
 *   - binary: FutarchyFactory. A Yes/No question with 2 condition slots; a
 *     Reality Invalid answer pays No. numOutcomes() returns 4 (Yes-PNK, No-PNK,
 *     Yes-sDAI, No-sDAI) and wrappedOutcome is [YES_c1, NO_c1, YES_c2, NO_c2].
 *   - categorical: FutarchyCategoricalFactory. N answers plus INVALID, so N + 1
 *     condition slots, numOutcomes() returns N, and wrappedOutcome is
 *     [answers of c1, answers of c2, INVALID_c1, INVALID_c2].
 *
 * A proposal is categorical when its condition has numOutcomes() + 1 slots.
 * In both kinds answer i of collateral1 is wrappedOutcome(i) and of
 * collateral2 is wrappedOutcome(i + answers), so one layout covers both.
 *
 * Reads go through a provider with send('eth_call', ...), such as the shared
 * batching provider from utils/rpcClient.js: calls issued in the same tick
 * share one POST, so a proposal costs three POSTs whatever its N.
 */

import { decodeFunctionResult, encodeFunctionData, formatUnits, hexToString, parseAbi, sliceHex } from 'viem';
import { computeImpactPercent } from './marketPageUtils.mjs';

const PROPOSAL_ABI = parseAbi([
    'function conditionId() view returns (bytes32)',
    'function numOutcomes() view returns (uint256)',
    'function outcomes(uint256) view returns (string)',
    'function wrappedOutcome(uint256) view returns (address, bytes)',
    'function collateralToken1() view returns (address)',
    'function collateralToken2() view returns (address)',
    'function encodedQuestion() view returns (string)',
    'function parentMarket() view returns (address)',
    'function parentOutcome() view returns (uint256)',
]);
const CONDITIONAL_TOKENS_ABI = parseAbi(['function getOutcomeSlotCount(bytes32) view returns (uint256)']);
const ERC20_ABI = parseAbi(['function balanceOf(address) view returns (uint256)', 'function totalSupply() view returns (uint256)']);

// Same as utils/onChainResolution.js CONDITIONAL_TOKENS_BY_CHAIN.
const CONDITIONAL_TOKENS_BY_CHAIN = {
    1: '0xC59b0e4De5F1248C1140964E0fF287B192407E0C',
    100: '0xCeAfDD6bc0bEF976fdCd1112955828E00543c0Ce',
};

// FutarchyCategoricalRouter per chain: categorical proposals split, merge and
// redeem through it, binary ones through FutarchyRouter. Deployed on Gnosis
// (seer-pm/demo contracts/deployments/gnosis), not on Ethereum yet; the
// variables override the address for a build.
export const CATEGORICAL_ROUTER_BY_CHAIN = {
    1: process.env.NEXT_PUBLIC_MAINNET_FUTARCHY_CATEGORICAL_ROUTER || '0xe5a4dFff551aDD6efd317b11E1E3aab556aDD300',
    100: process.env.NEXT_PUBLIC_GNOSIS_FUTARCHY_CATEGORICAL_ROUTER || '0x97Fa06A3067bC5faB00D28A30aC7E8555742a023',
};

// AMM factory each chain's futarchy pools are created on: Swapr (Algebra) on
// Gnosis, Uniswap V3 on Ethereum in the `fee` tier (0.05%), where the app
// creates them (Create Pool), looks them up and deposits into them; swaps are
// routed by Seer's Lens quoter, which compares every tier. Liquidity positions
// are minted through the chain's position manager (utils/poolLiquidity.js).
export const AMM_BY_CHAIN = {
    1: {
        factory: '0x1F98431c8aD98523631AE4a59f267346ea31F984',
        fee: 500,
        // A new pool's tick spacing: Uniswap's for the 0.05% tier, Swapr's default
        tickSpacing: 10,
        positionManager: '0xC36442b4a4522E871399CD717aBDD847Ab11FE88',
    },
    100: {
        factory: '0xA0864cCA6E114013AB0e27cbd5B6f4c8947da766',
        tickSpacing: 60,
        positionManager: '0x91fD594c46D8B01E62dBDeBed2401dde01817834',
    },
};
const AMM_ABI = parseAbi([
    'function poolByPair(address, address) view returns (address)',
    'function getPool(address, address, uint24) view returns (address)',
    'function token0() view returns (address)',
    'function liquidity() view returns (uint128)',
    'function globalState() view returns (uint160 price, int24 tick, uint16 fee, uint16 timepointIndex, uint16 communityFeeToken0, uint16 communityFeeToken1, bool unlocked)',
    'function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)',
]);
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
const V2_ABI = parseAbi([
    'function getPair(address, address) view returns (address)',
    'function getReserves() view returns (uint112, uint112, uint32)',
    'function token0() view returns (address)',
]);
// Uniswap V2 and the V3 fee tiers on Ethereum, where a token pair such as
// PNK/WETH trades outside the tier the futarchy pools are created in.
const SPOT_V2_FACTORY = { 1: '0x5C69bEe701ef814a2B6a3EDD4B1652CB9cc5aA6f' };
const SPOT_V3_FEES = [500, 3000, 10000];
// GeckoTerminal prices a token from its deepest pool on any DEX, such as
// PNK's Uniswap v4 pool with wstETH, which a direct pair read cannot see.
const GECKO_TOKEN_PRICE = 'https://api.geckoterminal.com/api/v2/simple/networks';
const GECKO_NETWORK = { 1: 'eth', 100: 'xdai' };

// Reality.eth separator between question, outcomes, category and language.
const REALITY_SEPARATOR = '\u241f';

/**
 * A catch handler for a method a contract may not have, such as parentMarket
 * on an older FutarchyProposal: the call reverts or returns no data, and
 * `fallback` stands in for it. Anything else, such as a timeout, is thrown:
 * taking it for "no parent" would hide the proposal's parent.
 */
export const ifMissingMethod = (fallback) => (error) => {
    if (error?.name === 'AbiDecodingZeroDataError' || error?.code === 3 || /revert/i.test(String(error?.message))) return fallback;
    throw error;
};

async function read(provider, address, abi, functionName, args = []) {
    const data = await provider.send('eth_call', [
        { to: address, data: encodeFunctionData({ abi, functionName, args }) },
        'latest',
    ]);
    return decodeFunctionResult({ abi, functionName, data });
}

/**
 * Name of a Wrapped1155 token from the data FutarchyFactory and
 * FutarchyCategoricalFactory wrap it with: toString31(name) first, which
 * holds the name left-aligned and its byte length times two in the last byte.
 * @param {string} data hex bytes from wrappedOutcome
 * @returns {string|null}
 */
export function wrappedTokenName(data) {
    if (typeof data !== 'string' || data.length < 66) return null;
    const word = sliceHex(data, 0, 32);
    const length = parseInt(word.slice(-2), 16) / 2;
    if (!Number.isInteger(length) || length > 31) return null;
    return length === 0 ? '' : hexToString(sliceHex(word, 0, length));
}

/**
 * An answer as people read it. Creation tools JSON-escape answers
 * (utils/categoricalProposal.mjs), because Reality inserts them into a JSON
 * template; text that is not a valid JSON string body is shown as stored.
 * @param {string} text proposal.outcomes(i)
 */
export function realityText(text) {
    try {
        return JSON.parse(`"${text}"`);
    } catch (_) {
        return text;
    }
}

// Reality.eth template 2 (single-select), which both factories ask with. Reality
// pastes the encoded question's fields into the %s as plain text.
const REALITY_SINGLE_SELECT_TEMPLATE = '{"title": "%s", "type": "single-select", "outcomes": [%s], "category": "%s", "lang": "%s"}';

const parsesAsJson = (text) => {
    try {
        JSON.parse(text);
        return true;
    } catch (_) {
        return false;
    }
};

/**
 * Whether a field of an encoded question changes the JSON Reality builds from
 * it, as Seer's hasInjectedParameters (seer-pm/demo packages/seer-pm-sdk
 * reality.ts). The factories take the question, answers, category and
 * language as given, so an unescaped quote can close its string and add keys:
 * the last duplicate wins, and Reality and its arbitrator then show answers or
 * a title other than the ones the proposal pays out on. A field that leaves
 * the JSON unparseable misleads nobody: Reality shows it as a broken question.
 * @param {string} encodedQuestion proposal.encodedQuestion()
 */
export function hasInjectedParameters(encodedQuestion) {
    const fields = String(encodedQuestion ?? '').split(REALITY_SEPARATOR);
    // A separator inside a field moves every later field into the wrong placeholder.
    if (fields.length !== 4) return true;
    const isOutcomesBody = (field) => {
        try {
            return JSON.parse(`[${field}]`).every((answer) => typeof answer === 'string');
        } catch (_) {
            return false;
        }
    };
    if (fields.every((field, i) => (i === 1 ? isOutcomesBody(field) : parsesAsJson(`"${field}"`)))) return false;
    let next = 0;
    return parsesAsJson(REALITY_SINGLE_SELECT_TEMPLATE.replace(/%s/g, () => fields[next++]));
}

/**
 * Reasons a proposal may not mean what its outcomes say. The factories take
 * the question, outcome and token names as given (like Seer's markets), so a
 * creator can build a proposal whose Reality question lists other answers
 * than its slots, whose fields rewrite the question Reality shows, or whose
 * tokens share a name. The market page shows a warning.
 *
 * @param {object} p
 * @param {string} p.encodedQuestion proposal.encodedQuestion()
 * @param {string[]} p.outcomes realityText(proposal.outcomes(i)) for each
 *   answer; Yes and No for a binary proposal
 * @param {string[]} p.tokenNames names of every wrapped token
 * @returns {Array<{code: 'question-mismatch'|'injected-question'|'duplicate-token-names', message: string}>}
 */
export function questionWarnings({ encodedQuestion, outcomes, tokenNames }) {
    const warnings = [];

    // Reality reads the second field as the JSON list of answers.
    const fields = String(encodedQuestion ?? '').split(REALITY_SEPARATOR);
    let questionOutcomes = null;
    if (fields.length === 4) {
        try {
            questionOutcomes = JSON.parse(`[${fields[1]}]`);
        } catch (_) {
            questionOutcomes = null;
        }
    }
    const matches = Array.isArray(questionOutcomes)
        && questionOutcomes.length === outcomes.length
        && questionOutcomes.every((answer, i) => answer === outcomes[i]);
    if (!matches) {
        warnings.push({
            code: 'question-mismatch',
            message: 'The answers of the Reality question do not match this market\'s outcomes. '
                + 'The winning token may not be the one its name suggests.',
        });
    } else if (hasInjectedParameters(encodedQuestion)) {
        warnings.push({
            code: 'injected-question',
            message: 'The Reality question contains text that changes what Reality shows, such as its title or answers. '
                + 'It may resolve to an answer other than the one this market shows.',
        });
    }

    const names = tokenNames.map((name) => String(name ?? '').toUpperCase());
    if (new Set(names).size !== names.length) {
        warnings.push({
            code: 'duplicate-token-names',
            message: 'Two outcome tokens of this market have the same name.',
        });
    }

    return warnings;
}

/**
 * The outcomes of a proposal and their tokens.
 *
 * @param {string} proposalAddress
 * @param {{send: Function}} provider
 * @param {{chainId?: number, conditionalTokens?: string, onCategorical?: () => void}} [options]
 *   onCategorical is called once the proposal is known to be categorical,
 *   before its tokens and labels are read
 * @returns {Promise<{
 *   address: string,
 *   kind: 'binary'|'categorical',
 *   conditionId: string,
 *   parentMarket: string|null,
 *   parentOutcome: number,
 *   companyToken: string,
 *   currencyToken: string,
 *   outcomes: Array<{label: string, company: {address: string, name: string|null}, currency: {address: string, name: string|null}}>,
 *   invalid: {company: {address: string, name: string|null}, currency: {address: string, name: string|null}}|null,
 *   warnings: Array<{code: string, message: string}>,
 * }>} outcomes are in slot order; invalid is null for binary proposals,
 *   where an Invalid answer pays No. parentMarket is the proposal whose
 *   answer parentOutcome this one is conditional on (utils/proposalFamily.js),
 *   null for a proposal on the collaterals themselves.
 */
export async function fetchProposalOutcomes(proposalAddress, provider, { chainId = 100, conditionalTokens, onCategorical } = {}) {
    const ctf = conditionalTokens || CONDITIONAL_TOKENS_BY_CHAIN[Number(chainId) === 1 ? 1 : 100];
    const call = (functionName, args) => read(provider, proposalAddress, PROPOSAL_ABI, functionName, args);

    const [conditionId, numOutcomes, companyToken, currencyToken, parentMarket, parentOutcome] = await Promise.all([
        call('conditionId'),
        call('numOutcomes'),
        call('collateralToken1'),
        call('collateralToken2'),
        // Proposals of older FutarchyProposal templates may not have them.
        call('parentMarket').catch(ifMissingMethod(ZERO_ADDRESS)),
        call('parentOutcome').catch(ifMissingMethod(0n)),
    ]);
    const slotCount = Number(await read(provider, ctf, CONDITIONAL_TOKENS_ABI, 'getOutcomeSlotCount', [conditionId]));
    const kind = slotCount === Number(numOutcomes) + 1 ? 'categorical' : 'binary';
    if (kind === 'binary' && slotCount !== 2) {
        throw new Error(`Unexpected futarchy proposal layout: ${slotCount} slots, ${numOutcomes} outcomes`);
    }
    if (kind === 'categorical') onCategorical?.();

    const answers = slotCount - (kind === 'categorical' ? 1 : 0);
    const tokenCount = kind === 'categorical' ? 2 * answers + 2 : 4;
    const [wrapped, labels, encodedQuestion] = await Promise.all([
        Promise.all(Array.from({ length: tokenCount }, (_, i) => call('wrappedOutcome', [BigInt(i)]))),
        kind === 'categorical'
            ? Promise.all(Array.from({ length: answers }, (_, i) => call('outcomes', [BigInt(i)]).then(realityText)))
            : ['Yes', 'No'],
        // A contract without one has no Reality question to match: a warning, not a failed read.
        call('encodedQuestion').catch(ifMissingMethod(null)),
    ]);

    const token = (index) => ({ address: wrapped[index][0], name: wrappedTokenName(wrapped[index][1]) });
    const outcomes = labels.map((label, i) => ({ label, company: token(i), currency: token(i + answers) }));
    const invalid = kind === 'categorical'
        ? { company: token(2 * answers), currency: token(2 * answers + 1) }
        : null;

    return {
        address: proposalAddress,
        kind,
        conditionId,
        parentMarket: parentMarket === ZERO_ADDRESS ? null : parentMarket,
        parentOutcome: Number(parentOutcome),
        companyToken,
        currencyToken,
        outcomes,
        invalid,
        warnings: questionWarnings({
            encodedQuestion,
            outcomes: labels,
            tokenNames: wrapped.map(([, data]) => wrappedTokenName(data)),
        }),
    };
}

/**
 * The outcome slots of a proposal from fetchProposalOutcomes, in slot order:
 * the answers, then INVALID for a categorical proposal.
 * @returns {Array<{key: string, label: string, isInvalid: boolean, company: {address: string, name: string|null}, currency: {address: string, name: string|null}}>}
 */
export function outcomeRows(proposal) {
    const rows = proposal.outcomes.map((outcome, index) => ({ key: String(index), isInvalid: false, ...outcome }));
    if (proposal.invalid) rows.push({ key: 'invalid', label: 'Invalid', isInvalid: true, ...proposal.invalid });
    return rows;
}

/**
 * The answer each outcome token of a categorical market belongs to, for
 * labelling trades: the indexer's pools carry no answer that every
 * deployment of it serves, but their tokens are the market's.
 * @param {Array<{label: string, company: {address: string}, currency: {address: string}}>} answers
 *   the answers with pools, such as utils/proposalFamily.js familySlots
 *   without INVALID, which has no pools
 * @returns {Map<string, {index: number, label: string}>} keyed by lowercase
 *   token address, company and currency token of every answer; index is the
 *   answer's position in `answers`
 */
export function answerByToken(answers) {
    return new Map(answers.flatMap((outcome, index) => [outcome.company, outcome.currency]
        .map((token) => [token.address.toLowerCase(), { index, label: outcome.label }])));
}

/**
 * Price of `base` in units of the pool's other token, from the pool's sqrt
 * price, for two 18-decimal tokens (outcome tokens and the futarchy
 * collaterals). The pool price is token1 per token0.
 * @param {bigint} sqrtPriceX96
 * @returns {number|null} null for an uninitialized pool
 */
export function poolPrice(sqrtPriceX96, token0, base) {
    if (!sqrtPriceX96) return null;
    const ratio = Number(sqrtPriceX96) / 2 ** 96;
    const price = ratio * ratio;
    return token0.toLowerCase() === base.toLowerCase() ? price : 1 / price;
}

/**
 * The pools of each answer of a categorical proposal, read from the AMM
 * factory, so they show before the candles indexer has the proposal:
 *   - conditional: answer's company token / answer's currency token, whose
 *     price is the company token's price if that answer wins;
 *   - prediction: answer's currency token / the currency collateral, whose
 *     price is the chance the market gives that answer. A proposal conditional
 *     on a parent's answer has the root's collateral, so its price is the
 *     chance too, not the chance given that answer.
 * INVALID has no pools. A pool is null when nobody created it.
 *
 * @returns {Promise<Array<{key: string, label: string, company: object, currency: object,
 *   conditional: {address: string, price: number|null, liquidity: bigint, reserves: {base: bigint, quote: bigint}}|null,
 *   prediction: {address: string, price: number|null, baseIsToken1: boolean, liquidity: bigint, reserves: {base: bigint, quote: bigint}}|null}>>}
 *   price is the company token in currency tokens (conditional) or the
 *   answer's currency token in currency tokens (prediction); baseIsToken1:
 *   the priced token is the pool's token1 (conditional has it too); reserves
 *   are the pool's balances of the priced token (base) and the other one (quote)
 */
export async function fetchOutcomePools(proposal, provider, { chainId = 100 } = {}) {
    const amm = AMM_BY_CHAIN[Number(chainId) === 1 ? 1 : 100];
    const findPool = ([tokenA, tokenB]) => (amm.fee
        ? read(provider, amm.factory, AMM_ABI, 'getPool', [tokenA, tokenB, amm.fee])
        : read(provider, amm.factory, AMM_ABI, 'poolByPair', [tokenA, tokenB]));
    const readPool = async (address, [base, quote]) => {
        if (address === ZERO_ADDRESS) return null;
        const [token0, liquidity, state, baseReserve, quoteReserve] = await Promise.all([
            read(provider, address, AMM_ABI, 'token0'),
            read(provider, address, AMM_ABI, 'liquidity'),
            read(provider, address, AMM_ABI, amm.fee ? 'slot0' : 'globalState'),
            read(provider, base, ERC20_ABI, 'balanceOf', [address]),
            read(provider, quote, ERC20_ABI, 'balanceOf', [address]),
        ]);
        return {
            address,
            price: poolPrice(state[0], token0, base),
            baseIsToken1: token0.toLowerCase() !== base.toLowerCase(),
            liquidity,
            reserves: { base: baseReserve, quote: quoteReserve },
        };
    };

    const answers = outcomeRows(proposal).filter((row) => !row.isInvalid);
    const pairs = answers.flatMap((row) => [
        [row.company.address, row.currency.address],
        [row.currency.address, proposal.currencyToken],
    ]);
    const addresses = await Promise.all(pairs.map(findPool));
    const pools = await Promise.all(addresses.map((address, i) => readPool(address, pairs[i])));
    return answers.map((row, i) => ({ ...row, conditional: pools[2 * i], prediction: pools[2 * i + 1] }));
}

/**
 * Today's price of a company token in its currency, outside the market:
 * GeckoTerminal's USD prices of the two tokens, each from its deepest pool.
 * When GeckoTerminal does not answer, the on-chain pool of the pair that
 * holds the most of the currency, among Uniswap V2 and the V3 tiers on
 * Ethereum, or the Swapr pool on Gnosis; a V3 pool with no liquidity at its
 * price is skipped, its price is stale. Both tokens are taken to have 18
 * decimals, as every collateral the factories take does.
 * @returns {Promise<{price: number, source: string, currencyUsd?: number}|null>}
 *   price: currency per company token; source 'GeckoTerminal' or the pool's
 *   address; currencyUsd: the currency's USD price, from GeckoTerminal only;
 *   null when nothing prices the pair
 */
export async function fetchSpotPrice(company, currency, provider, { chainId = 100 } = {}) {
    const chain = Number(chainId) === 1 ? 1 : 100;
    try {
        // A hung request would keep the pools from being read
        const response = await fetch(`${GECKO_TOKEN_PRICE}/${GECKO_NETWORK[chain]}/token_price/${company},${currency}`, { signal: AbortSignal.timeout(5000) });
        const prices = (await response.json())?.data?.attributes?.token_prices ?? {};
        const currencyUsd = Number(prices[currency.toLowerCase()]);
        const price = Number(prices[company.toLowerCase()]) / currencyUsd;
        if (Number.isFinite(price) && price > 0) return { price, source: 'GeckoTerminal', currencyUsd };
    } catch {
        // Read the pools instead
    }
    const amm = AMM_BY_CHAIN[chain];
    const orNull = (promise) => promise.catch(() => null);
    const concentrated = async (address) => {
        if (!address || address === ZERO_ADDRESS) return null;
        const [token0, liquidity, state, depth] = await Promise.all([
            read(provider, address, AMM_ABI, 'token0'),
            read(provider, address, AMM_ABI, 'liquidity'),
            read(provider, address, AMM_ABI, amm.fee ? 'slot0' : 'globalState'),
            read(provider, currency, ERC20_ABI, 'balanceOf', [address]),
        ]);
        return liquidity > 0n ? { address, price: poolPrice(state[0], token0, company), depth } : null;
    };
    const constantProduct = async (factory) => {
        const address = await read(provider, factory, V2_ABI, 'getPair', [company, currency]);
        if (address === ZERO_ADDRESS) return null;
        const [[reserve0, reserve1], token0] = await Promise.all([
            read(provider, address, V2_ABI, 'getReserves'),
            read(provider, address, V2_ABI, 'token0'),
        ]);
        const [companyReserve, depth] = token0.toLowerCase() === company.toLowerCase() ? [reserve0, reserve1] : [reserve1, reserve0];
        return companyReserve > 0n ? { address, price: Number(depth) / Number(companyReserve), depth } : null;
    };
    const pools = await Promise.all([
        ...(amm.fee
            ? SPOT_V3_FEES.map((fee) => orNull(read(provider, amm.factory, AMM_ABI, 'getPool', [company, currency, fee]).then(concentrated)))
            : [orNull(read(provider, amm.factory, AMM_ABI, 'poolByPair', [company, currency]).then(concentrated))]),
        ...(SPOT_V2_FACTORY[chain] ? [orNull(constantProduct(SPOT_V2_FACTORY[chain]))] : []),
    ]);
    const deepest = pools.filter((pool) => pool && Number.isFinite(pool.price) && pool.price > 0)
        .sort((a, b) => (b.depth > a.depth ? 1 : b.depth < a.depth ? -1 : 0))[0];
    return deepest ? { price: deepest.price, source: deepest.address } : null;
}

/**
 * Every pool a categorical proposal trades in, two per answer and none for
 * INVALID, with the address of the ones that exist:
 *   - conditional: answer's company token / answer's currency token;
 *   - prediction: answer's currency token / the currency collateral.
 * token0/token1 are in that order, so a pool's initial price is token1 per
 * token0: the company token's price, or the answer's chance. A chained or
 * residual answer (attachFamilyPools) needs no pools: only the ones that
 * exist are listed.
 * @param {Awaited<ReturnType<typeof fetchOutcomePools>>} pools
 * @param {{address: string, name: string}} currency the currency collateral
 * @returns {Array<{key: string, kind: 'conditional'|'prediction', answer: string,
 *   token0: {address: string, name: string}, token1: {address: string, name: string}, address: string|null}>}
 */
export function categoricalPoolList(pools, currency) {
    const named = (token, fallback) => ({ address: token.address, name: token.name || fallback });
    return pools.flatMap((row) => [
        {
            key: `${row.key}-conditional`,
            kind: 'conditional',
            answer: row.label,
            token0: named(row.company, `${row.label} company`),
            token1: named(row.currency, `${row.label} currency`),
            address: row.conditional?.address ?? null,
        },
        {
            key: `${row.key}-prediction`,
            kind: 'prediction',
            answer: row.label,
            token0: named(row.currency, `${row.label} currency`),
            token1: currency,
            address: row.prediction?.address ?? null,
        },
    ].filter((pool) => !(row.chained || row.residual) || pool.address));
}

/**
 * The market page header's figures for a categorical proposal over each
 * answer's conditional pool (its liquidity is poolLiquidity):
 *   - volume: currency traded, from the candles indexer;
 *   - impact: the gap between the highest and the lowest price, in percent of
 *     the highest. With two answers it is the binary impact without its sign.
 * @param {Awaited<ReturnType<typeof fetchOutcomePools>>} pools
 * @param {Map<string, number>|null} volumeByPool currency volume by lowercase
 *   pool address; null when the indexer could not be read
 * @returns {{volume: number|null, impact: number|null,
 *   breakdown: Array<{label: string, volume: number|null}>}}
 */
export function categoricalTotals(pools, volumeByPool) {
    const breakdown = pools.filter((row) => row.conditional).map((row) => ({
        label: row.label,
        volume: volumeByPool ? (volumeByPool.get(row.conditional.address.toLowerCase()) ?? 0) : null,
    }));
    const prices = pools.map((row) => row.conditional?.price).filter((price) => typeof price === 'number');
    return {
        volume: volumeByPool ? breakdown.reduce((total, row) => total + row.volume, 0) : null,
        impact: prices.length >= 2 ? computeImpactPercent(Math.max(...prices), Math.min(...prices)) : null,
        breakdown,
    };
}

/**
 * Liquidity of a proposal's conditional pools at market value, in its
 * collateral, as Seer counts it. A token of an answer pays one collateral
 * token if that answer wins, so the pool's currency side counts at the
 * answer's chance and its company side at the pool price times that chance.
 * At face value, each answer's pool would count the same collateral again:
 * splitting it gives a token of every answer. Once the proposal is resolved
 * the winning answer counts in full and the others count nothing.
 * @param {Array<{label: string, conditional: object|null, chance?: number|null}>} rows
 *   the answers in slot order (fetchOutcomePools, or familyLeaves with pools)
 * @param {number} [winner] index of the row that won, -1 when none pays
 *   (INVALID won); undefined while the proposal is open
 * @returns {{total: number, breakdown: Array<{label: string, value: number,
 *   currency: number, company: number}>}} amounts in token units
 */
export function poolLiquidity(rows, winner) {
    // Unless every answer has a chance they share it equally: Seer counts
    // half of each side of a YES/NO futarchy pool. A prediction pool's price
    // outside [0, 1] is not a chance.
    const priced = rows.every((row) => Number.isFinite(row.chance) && row.chance >= 0 && row.chance <= 1);
    const breakdown = rows.flatMap((row, index) => {
        if (!row.conditional) return [];
        const { price, reserves } = row.conditional;
        const currency = Number(formatUnits(reserves.quote, 18));
        const company = Number(formatUnits(reserves.base, 18));
        let chance = priced ? row.chance : 1 / rows.length;
        if (winner !== undefined) chance = index === winner ? 1 : 0;
        return [{ label: row.label, value: (currency + company * (price ?? 0)) * chance, currency, company }];
    });
    return { total: breakdown.reduce((total, row) => total + row.value, 0), breakdown };
}

/**
 * Open interest: the collaterals split into a proposal and not merged back or
 * redeemed, the supply of one outcome slot's tokens. Every slot has the same
 * until the proposal resolves; after that, the winning slot's supply is what
 * can still be redeemed.
 * @param {number} [slot] outcomeRows index: the winning slot once resolved
 * @returns {Promise<{company: bigint, currency: bigint}>} in token units of 18 decimals
 */
export async function fetchOpenInterest(proposal, provider, slot = 0) {
    const row = outcomeRows(proposal)[slot];
    const [company, currency] = await Promise.all([row.company, row.currency]
        .map((token) => read(provider, token.address, ERC20_ABI, 'totalSupply')));
    return { company, currency };
}
