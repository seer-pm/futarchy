/**
 * Outcome tokens and warnings of futarchy proposals (auto-qa).
 *
 * src/utils/proposalOutcomes.js reads binary (FutarchyFactory) and categorical
 * (FutarchyCategoricalFactory) proposals. The categorical factory takes outcome
 * and token names as given, so the market page warns when the Reality question
 * lists other answers than the proposal's slots, or two tokens share a name.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stringToHex, concat, pad } from 'viem';
import { answerByToken, categoricalPoolList, categoricalTotals, hasInjectedParameters, poolLiquidity, questionWarnings, outcomeRows, poolPrice, realityText, wrappedTokenName } from '../../src/utils/proposalOutcomes.js';
import { buildCategoricalProposal, defaultTokenName, MAX_CATEGORICAL_OUTCOMES } from '../../src/utils/categoricalProposal.mjs';

const SEP = '\u241f';
const question = (answers) => `Who will win?${SEP}${answers}${SEP}politics${SEP}en_US`;

// FutarchyFactory.toString31: name left-aligned, byte length * 2 in the last byte.
const toString31 = (name) => {
    const bytes = stringToHex(name, { size: 32 });
    return `${bytes.slice(0, 64)}${(name.length * 2).toString(16).padStart(2, '0')}`;
};
const tokenData = (name) => concat([toString31(name), toString31(name), pad('0x12', { size: 1 })]);

test('wrappedTokenName reads the name the factories wrap tokens with', () => {
    assert.equal(wrappedTokenName(tokenData('CAND_A_PNK')), 'CAND_A_PNK');
    assert.equal(wrappedTokenName(tokenData('INVALID_sDAI')), 'INVALID_sDAI');
    // 31 bytes is the longest name toString31 accepts.
    const longest = 'A'.repeat(27) + '_PNK';
    assert.equal(wrappedTokenName(tokenData(longest)), longest);
    assert.equal(wrappedTokenName('0x'), null);
});

test('a well-formed categorical proposal has no warnings', () => {
    assert.deepEqual(questionWarnings({
        encodedQuestion: question('"Candidate A","Candidate B","Candidate C"'),
        outcomes: ['Candidate A', 'Candidate B', 'Candidate C'],
        tokenNames: ['CAND_A_PNK', 'CAND_B_PNK', 'CAND_C_PNK', 'CAND_A_sDAI', 'CAND_B_sDAI', 'CAND_C_sDAI', 'INVALID_PNK', 'INVALID_sDAI'],
    }), []);
});

test('an outcome with quotes makes Reality list other answers than the slots', () => {
    // Two slots on-chain, three answers on Reality: answer 2 (Candidate C) would pay INVALID.
    const warnings = questionWarnings({
        encodedQuestion: question('"Candidate A","Candidate B","Candidate C"'),
        outcomes: ['Candidate A","Candidate B', 'Candidate C'],
        tokenNames: ['CAND_A_PNK', 'CAND_C_PNK', 'CAND_A_sDAI', 'CAND_C_sDAI', 'INVALID_PNK', 'INVALID_sDAI'],
    });
    assert.deepEqual(warnings.map((w) => w.code), ['question-mismatch']);
});

test('a separator inside an outcome or answers in another order are a mismatch', () => {
    const names = ['A_PNK', 'B_PNK', 'A_sDAI', 'B_sDAI', 'INVALID_PNK', 'INVALID_sDAI'];
    for (const [encodedQuestion, outcomes] of [
        [question(`"A${SEP}x","B"`), [`A${SEP}x`, 'B']],
        [question('"B","A"'), ['A', 'B']],
        [question('"A","B","C"'), ['A', 'B']],
        [question('"A","B"'), ['A', 'B', 'C']],
        [question('not json'), ['A', 'B']],
    ]) {
        assert.deepEqual(
            questionWarnings({ encodedQuestion, outcomes, tokenNames: names }).map((w) => w.code),
            ['question-mismatch'],
            encodedQuestion,
        );
    }
});

test('a quote in the question, category or language that rewrites what Reality shows is flagged, as in Seer', () => {
    // Reality pastes the fields into its template as text, and the last duplicate key wins:
    // here Reality lists B before A, so Reality's answer 0 is the market's B.
    const injected = (field) => questionWarnings({
        encodedQuestion: [
            field === 0 ? 'Who wins?","outcomes":["B","A"],"title":"Who wins?' : 'Who wins?',
            '"A","B"',
            field === 2 ? 'misc","outcomes":["B","A"],"category":"misc' : 'misc',
            field === 3 ? 'en","outcomes":["B","A"],"lang":"en' : 'en',
        ].join(SEP),
        outcomes: ['A', 'B'],
        tokenNames: ['A_PNK', 'B_PNK', 'A_sDAI', 'B_sDAI', 'INVALID_PNK', 'INVALID_sDAI'],
    }).map((w) => w.code);
    for (const field of [0, 2, 3]) assert.deepEqual(injected(field), ['injected-question'], `field ${field}`);
    assert.deepEqual(injected(-1), []);
    // A Yes/No proposal is checked the same way, and escaped quotes are fine.
    const binary = (category) => questionWarnings({
        encodedQuestion: ['Will "X" pass?'.replace(/"/g, '\\"'), '"Yes","No"', category, 'en'].join(SEP),
        outcomes: ['Yes', 'No'],
        tokenNames: ['YES_GNO', 'NO_GNO', 'YES_sDAI', 'NO_sDAI'],
    }).map((w) => w.code);
    assert.deepEqual(binary('misc'), []);
    assert.deepEqual(binary('misc","outcomes":["No","Yes"],"category":"misc'), ['injected-question']);
    // A quote that leaves the JSON broken changes nothing Reality shows.
    assert.equal(hasInjectedParameters(['Who "wins?', '"A","B"', 'misc', 'en'].join(SEP)), false);
});

test('two tokens with the same name are flagged, including an answer named INVALID', () => {
    const warnings = questionWarnings({
        encodedQuestion: question('"Invalid","Other"'),
        outcomes: ['Invalid', 'Other'],
        tokenNames: ['INVALID_PNK', 'OTHER_PNK', 'INVALID_sDAI', 'OTHER_sDAI', 'INVALID_PNK', 'INVALID_sDAI'],
    });
    assert.deepEqual(warnings.map((w) => w.code), ['duplicate-token-names']);
});

// A categorical proposal from fetchProposalOutcomes: 3 answers plus INVALID.
const token = (address, name) => ({ address, name });
const CATEGORICAL = {
    kind: 'categorical',
    companyToken: '0xC1', currencyToken: '0xC2',
    outcomes: ['A', 'B', 'C'].map((label, i) => ({
        label, company: token(`0xA${i}`, `${label}_PNK`), currency: token(`0xB${i}`, `${label}_sDAI`),
    })),
    invalid: { company: token('0xAF', 'INVALID_PNK'), currency: token('0xBF', 'INVALID_sDAI') },
};

test('outcome rows list the answers in slot order with INVALID last', () => {
    assert.deepEqual(outcomeRows(CATEGORICAL).map((row) => [row.key, row.label, row.isInvalid, row.company.name]), [
        ['0', 'A', false, 'A_PNK'], ['1', 'B', false, 'B_PNK'], ['2', 'C', false, 'C_PNK'], ['invalid', 'Invalid', true, 'INVALID_PNK'],
    ]);
});

test('pool price is the base token in the other token, whichever side of the pool it is', () => {
    const A = '0x00000000000000000000000000000000000000aA';
    const B = '0x00000000000000000000000000000000000000Bb';
    // sqrt(4) * 2^96: 4 of token1 per token0.
    const sqrtPriceX96 = 2n * 2n ** 96n;
    assert.equal(poolPrice(sqrtPriceX96, A, A), 4);
    assert.equal(poolPrice(sqrtPriceX96, A, B), 0.25);
    assert.equal(poolPrice(sqrtPriceX96, A.toLowerCase(), A), 4);
    assert.equal(poolPrice(0n, A, A), null);
});

// --- creating categorical proposals (utils/categoricalProposal.mjs) ---------

const CREATE = {
    marketName: 'Who will win the “2027” election?',
    outcomes: ['Javier Milei', 'Sergio "Massa"', 'Patricia Bullrich'],
    companyToken: '0x37b60f4e9a31a64ccc0024dce7d0fd07eaa0f7b3',
    currencyToken: '0xaf204776c7245bF4147c2612BF6e5972Ee483701',
    companySymbol: 'PNK',
    currencySymbol: 'sDAI',
    category: 'politics',
    language: 'en_US',
    minBond: '1000000000000000000',
    openingTime: 1_800_000_000,
};

test('answers with quotes are escaped on creation and read back as the same answers', () => {
    const { errors, params } = buildCategoricalProposal(CREATE);
    assert.deepEqual(errors, []);
    const [marketName, outcomes, tokenNames] = params;
    // The question is shown as stored, so it is stored as written.
    assert.equal(marketName, CREATE.marketName);
    assert.deepEqual(outcomes, ['Javier Milei', 'Sergio \\"Massa\\"', 'Patricia Bullrich']);
    assert.deepEqual(tokenNames, ['JAVIER_MILEI', 'SERGIO_MASSA', 'PATRICIA_BULLRICH']);
    // FutarchyCategoricalFactory.encodeRealityQuestion quotes the stored answers.
    const encodedQuestion = question(outcomes.map((answer) => `"${answer}"`).join(','));
    const labels = outcomes.map(realityText);
    assert.deepEqual(labels, CREATE.outcomes);
    assert.deepEqual(questionWarnings({ encodedQuestion, outcomes: labels, tokenNames: ['A', 'B', 'C'] }), []);
});

test('token names default from the answers and must fit 31 bytes with each collateral symbol', () => {
    assert.equal(defaultTokenName('Señor Ñandú-2'), 'SENOR_NANDU_2');
    // 26 + "_sDAI" = 31 bytes fits; 27 does not.
    const fits = buildCategoricalProposal({ ...CREATE, outcomes: ['a', 'b'], tokenNames: ['A'.repeat(26), 'B'] });
    assert.deepEqual(fits.errors, []);
    const tooLong = buildCategoricalProposal({ ...CREATE, outcomes: ['a', 'b'], tokenNames: ['A'.repeat(27), 'B'] });
    assert.equal(tooLong.params, null);
    assert.match(tooLong.errors.join(' '), /_sDAI.*A{27}/);
});

test('a categorical proposal refuses what would create slots that do not mean their answers', () => {
    const errorsOf = (input) => buildCategoricalProposal({ ...CREATE, ...input }).errors;
    assert.equal(errorsOf({ outcomes: ['Only one'] }).length, 1);
    assert.equal(errorsOf({ outcomes: ['A', 'a'] }).length, 2, 'same answer, so same token name too');
    assert.equal(errorsOf({ outcomes: ['A', ' '] }).length, 2, 'blank answer and no token name');
    assert.equal(errorsOf({ outcomes: ['Invalid', 'Other'] }).length, 1, 'INVALID_* are the Invalid outcome tokens');
    assert.equal(errorsOf({ outcomes: ['A', 'B'], tokenNames: ['SAME', 'same'] }).length, 1);
    assert.equal(errorsOf({ outcomes: Array.from({ length: MAX_CATEGORICAL_OUTCOMES + 1 }, (_, i) => `A${i}`) }).length, 1);
    assert.equal(errorsOf({ openingTime: 0 }).length, 1);
    // What Reality's JSON template or field separator would misread.
    assert.equal(errorsOf({ marketName: 'Who wins "the" vote?' }).length, 1);
    assert.equal(errorsOf({ marketName: 'Who wins\\?' }).length, 1);
    assert.equal(errorsOf({ outcomes: ['A\u241fB', 'C'] }).length, 1);
});

test('a follow-up proposal names the parent and its answer; without one both are zero', () => {
    const parent = '0x162778Ce142335c96FB1a186D0C9A1766a57E9CD';
    assert.deepEqual(buildCategoricalProposal(CREATE).params.slice(9), ['0x0000000000000000000000000000000000000000', 0]);
    assert.deepEqual(buildCategoricalProposal({ ...CREATE, parentMarket: parent, parentOutcome: '3' }).params.slice(9), [parent, 3]);
    // The answer must be chosen: an empty one would silently follow up answer 0.
    assert.equal(buildCategoricalProposal({ ...CREATE, parentMarket: parent, parentOutcome: '' }).params, null);
    assert.equal(buildCategoricalProposal({ ...CREATE, parentMarket: '0x1234' }).params, null);
});

test('categorical header totals add up each answer\'s volume and measure impact across answers', () => {
    const e18 = 10n ** 18n;
    const pool = (address, price, base, quote) => ({ address, price, liquidity: 1n, reserves: { base: base * e18, quote: quote * e18 } });
    const pools = [
        { label: 'A', conditional: pool('0xAAaa', 2, 3n, 4n), prediction: pool('0x01', 0.5, 1n, 1n) },
        { label: 'B', conditional: pool('0xBBbb', 1.5, 2n, 1n), prediction: null },
        { label: 'C', conditional: null, prediction: null },
    ];
    // Prediction pools are left out of the volume.
    const totals = categoricalTotals(pools, new Map([['0xaaaa', 7], ['0x01', 100]]));
    assert.equal(totals.volume, 7);
    assert.equal(totals.impact, 25);
    assert.deepEqual(totals.breakdown.map((row) => [row.label, row.volume]), [['A', 7], ['B', 0]]);
    // Without the indexer the volume is unknown, not zero.
    assert.equal(categoricalTotals(pools, null).volume, null);
    // One priced answer has nothing to compare with.
    assert.equal(categoricalTotals(pools.slice(0, 1), null).impact, null);
});

test('pool liquidity counts each answer\'s tokens at its chance, so split collateral is not counted once per answer', () => {
    const e18 = 10n ** 18n;
    const pool = (price, base, quote) => ({ address: '0x01', price, liquidity: 1n, reserves: { base: base * e18, quote: quote * e18 } });
    // Each pool holds 10 currency tokens and 4 company tokens priced at 2: 18 at face value.
    const rows = [
        { label: 'A', conditional: pool(2, 4n, 10n), chance: 0.6 },
        { label: 'B', conditional: pool(2, 4n, 10n), chance: 0.3 },
        { label: 'C', conditional: null, chance: 0.1 },
    ];
    const open = poolLiquidity(rows);
    assert.deepEqual(open.breakdown.map((row) => [row.label, row.currency, row.company]), [['A', 10, 4], ['B', 10, 4]]);
    assert.ok(Math.abs(open.total - 18 * 0.9) < 1e-9);
    // Resolved: the winner in full, the losers nothing; INVALID (-1) pays none of them.
    assert.equal(poolLiquidity(rows, 1).total, 18);
    assert.equal(poolLiquidity(rows, -1).total, 0);
    // Without a chance for every answer, they share it equally (half each for YES/NO).
    const binary = [{ label: 'YES', conditional: pool(2, 4n, 10n), chance: null }, { label: 'NO', conditional: pool(1, 0n, 6n), chance: 0.4 }];
    assert.equal(poolLiquidity(binary).total, 18 / 2 + 6 / 2);
    // A prediction price above 1 is no chance either.
    assert.equal(poolLiquidity([{ ...binary[0], chance: 1.4 }, binary[1]]).total, 18 / 2 + 6 / 2);
});

test('categorical pool list has a conditional and a prediction pool per answer, priced token first, none for INVALID', () => {
    const token = (address, name) => ({ address, name });
    const pools = [
        { key: '0', label: 'A', company: token('0xA1', 'A_WETH'), currency: token('0xA2', 'A_sDAI'), conditional: { address: '0xPA' }, prediction: null },
        { key: '1', label: 'B', company: token('0xB1', null), currency: token('0xB2', 'B_sDAI'), conditional: null, prediction: { address: '0xPB' } },
        { key: '2', label: 'D', company: token('0xD1', 'D_WETH'), currency: token('0xD2', 'D_sDAI'), conditional: null, prediction: null },
        // An answer a follow-up question splits needs no pools: only its existing ones are listed.
        { key: '3', label: 'O', company: token('0xE1', 'O_WETH'), currency: token('0xE2', 'O_sDAI'), chained: true, conditional: { address: '0xPO' }, prediction: null },
        // Nor does the last Other, whose chance is what the others leave.
        { key: '4', label: 'Other', company: token('0xF1', 'OTHER_WETH'), currency: token('0xF2', 'OTHER_sDAI'), residual: true, conditional: null, prediction: null },
    ];
    const list = categoricalPoolList(pools, token('0xC', 'sDAI'));
    assert.deepEqual(list.map((p) => [p.key, `${p.token0.name}/${p.token1.name}`, p.address]), [
        ['0-conditional', 'A_WETH/A_sDAI', '0xPA'],
        ['0-prediction', 'A_sDAI/sDAI', null],
        ['1-conditional', 'B company/B_sDAI', null],
        ['1-prediction', 'B_sDAI/sDAI', '0xPB'],
        ['2-conditional', 'D_WETH/D_sDAI', null],
        ['2-prediction', 'D_sDAI/sDAI', null],
        ['3-conditional', 'O_WETH/O_sDAI', '0xPO'],
    ]);
});

test('trades find their answer by either outcome token, whatever its case; INVALID and the collaterals have none', () => {
    const token = (address) => ({ address, name: null });
    const proposal = {
        outcomes: [
            { label: 'A', company: token('0xA1'), currency: token('0xa2') },
            { label: 'B', company: token('0xB1'), currency: token('0xB2') },
        ],
        invalid: { company: token('0xC1'), currency: token('0xC2') },
    };
    const answers = answerByToken(proposal.outcomes);
    assert.deepEqual(answers.get('0xa1'), { index: 0, label: 'A' });
    assert.deepEqual(answers.get('0xa2'), { index: 0, label: 'A' });
    assert.deepEqual(answers.get('0xb2'), { index: 1, label: 'B' });
    assert.equal(answers.get('0xc1'), undefined);
    assert.equal(answers.size, 4);
});

test('fetchOutcomePools — on Ethereum a pair is priced by its 0.05% pool, not by a pool in another tier', async () => {
    const { decodeFunctionData, encodeFunctionResult, parseAbi } = await import('viem');
    const { fetchOutcomePools } = await import('../../src/utils/proposalOutcomes.js');
    const abi = parseAbi([
        'function getPool(address, address, uint24) view returns (address)',
        'function token0() view returns (address)',
        'function liquidity() view returns (uint128)',
        'function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)',
        'function balanceOf(address) view returns (uint256)',
    ]);
    const COMPANY = '0x00000000000000000000000000000000000000a1';
    const CURRENCY = '0x00000000000000000000000000000000000000b1';
    const COLLATERAL = '0x00000000000000000000000000000000000000c2';
    const POOL_500 = '0x0000000000000000000000000000000000000500';
    const POOL_10000 = '0x0000000000000000000000000000000000010000';
    const ZERO = '0x0000000000000000000000000000000000000000';
    // The conditional pair has a 0.05% pool at price 4 and a deeper 1% pool at
    // price 1; the prediction pair has no pool.
    const results = {
        getPool: ([a, , fee]) => (a.toLowerCase() === COMPANY ? { 500: POOL_500, 10000: POOL_10000 }[fee] ?? ZERO : ZERO),
        token0: () => COMPANY,
        liquidity: (_, to) => (to === POOL_10000 ? 1000n : 10n),
        slot0: (_, to) => [to === POOL_10000 ? 2n ** 96n : 2n ** 97n, 0, 0, 0, 0, 0, false],
        balanceOf: () => 0n,
    };
    const provider = {
        async send(method, [{ to, data }]) {
            assert.equal(method, 'eth_call');
            const { functionName, args = [] } = decodeFunctionData({ abi, data });
            return encodeFunctionResult({ abi, functionName, result: results[functionName](args, to.toLowerCase()) });
        },
    };
    const proposal = {
        currencyToken: COLLATERAL,
        outcomes: [{ label: 'A', company: token(COMPANY, 'A_WETH'), currency: token(CURRENCY, 'A_USDS') }],
    };

    const [row] = await fetchOutcomePools(proposal, provider, { chainId: 1 });

    assert.equal(row.conditional.address.toLowerCase(), POOL_500);
    assert.equal(row.conditional.price, 4);
    assert.equal(row.prediction, null);
});
