import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const source = await readFile(resolve(root, 'src/utils/onChainResolution.js'), 'utf8');

// Strip the provider import so Node can evaluate the module in isolation;
// every test injects its own provider.
const testableSource = source.replace(
    "import { getRpcProvider } from './rpcClient';",
    'const getRpcProvider = () => { throw new Error("no provider in tests"); };'
);
const resolution = await import(`data:text/javascript;charset=utf-8,${encodeURIComponent(testableSource)}`);
const { fetchOnChainResolutions, resolutionKey, CONDITIONAL_TOKENS_BY_CHAIN } = resolution;

const { ethers } = createRequire(resolve(root, 'package.json'))('ethers');

const word = (n) => `0x${BigInt(n).toString(16).padStart(64, '0')}`;
const RESOLVED_YES = '0x0000000000000000000000000000000000000a01';
const RESOLVED_NO = '0x0000000000000000000000000000000000000a02';
const OPEN = '0x0000000000000000000000000000000000000a03';
const MAINNET = '0x0000000000000000000000000000000000000b01';
const BROKEN = '0x0000000000000000000000000000000000000c01';
const INVALID = '0x0000000000000000000000000000000000000a04';
// Categorical proposals (FutarchyCategoricalFactory): 3 answers + INVALID slot.
const CAT_FIRST = '0x0000000000000000000000000000000000000d01';
const CAT_THIRD = '0x0000000000000000000000000000000000000d02';
const CAT_INVALID = '0x0000000000000000000000000000000000000d03';
const CAT_TWO_SECOND = '0x0000000000000000000000000000000000000d04';

// Chain state: proposal -> conditionId, conditionId -> [denominator, yesNumerator, noNumerator]
const conditionIds = {
    [RESOLVED_YES]: word(1), [RESOLVED_NO]: word(2), [OPEN]: word(3), [MAINNET]: word(4), [INVALID]: word(5),
    [CAT_FIRST]: word(6), [CAT_THIRD]: word(7), [CAT_INVALID]: word(8), [CAT_TWO_SECOND]: word(9),
};
// numOutcomes(): 4 for binary proposals (Yes-/No- per collateral), N answers for categorical.
const numOutcomes = {
    [RESOLVED_YES]: 4, [RESOLVED_NO]: 4, [OPEN]: 4, [MAINNET]: 4, [INVALID]: 4,
    [CAT_FIRST]: 3, [CAT_THIRD]: 3, [CAT_INVALID]: 3, [CAT_TWO_SECOND]: 2,
};
// conditionId -> [denominator, ...numerator per slot]
// Answers of the categorical proposals (FutarchyProposal.outcomes); CAT_THIRD's read fails.
const answers = {
    // Stored JSON-escaped, as the creation tools write it (utils/categoricalProposal.mjs).
    [CAT_FIRST]: ['Señora \\"Ñandú\\"', 'Massa', 'Bullrich'],
    [CAT_INVALID]: ['A', 'B', 'C'],
    [CAT_TWO_SECOND]: ['Yes', 'No'],
};
const payouts = {
    [word(1)]: [1, 1, 0], [word(2)]: [1, 0, 1], [word(3)]: [0, 0, 0], [word(4)]: [1, 1, 0], [word(5)]: [2, 1, 1],
    [word(6)]: [1, 1, 0, 0, 0], [word(7)]: [1, 0, 0, 1, 0], [word(8)]: [1, 0, 0, 0, 1], [word(9)]: [1, 0, 1, 0],
};

function fakeProvider(chainId, log) {
    const iface = new ethers.utils.Interface([
        'function payoutDenominator(bytes32) view returns (uint256)',
        'function payoutNumerators(bytes32, uint256) view returns (uint256)',
        'function getOutcomeSlotCount(bytes32) view returns (uint256)',
    ]);
    return {
        async send(method, [{ to, data }]) {
            log.push({ chainId, method, to, data });
            if (data === '0x2ddc7de7') {
                if (!conditionIds[to]) throw new Error('execution reverted');
                return conditionIds[to];
            }
            if (data === '0x8767d64e') {
                if (!numOutcomes[to]) throw new Error('execution reverted');
                return word(numOutcomes[to]);
            }
            if (data.startsWith('0xeed2a147')) {
                const answer = answers[to]?.[Number(BigInt(`0x${data.slice(10)}`))];
                if (answer === undefined) throw new Error('execution reverted');
                return ethers.utils.defaultAbiCoder.encode(['string'], [answer]);
            }
            const fn = iface.getFunction(data.slice(0, 10));
            const args = iface.decodeFunctionData(fn, data);
            const [denominator, ...numerators] = payouts[args[0]];
            if (fn.name === 'payoutDenominator') return word(denominator);
            if (fn.name === 'getOutcomeSlotCount') return word(numerators.length);
            return word(numerators[Number(args[1])] ?? 0);
        },
    };
}

test('selectors match the ConditionalTokens / FutarchyProposal signatures', () => {
    assert.match(source, new RegExp(ethers.utils.id('conditionId()').slice(0, 10)));
    assert.match(source, new RegExp(ethers.utils.id('payoutDenominator(bytes32)').slice(0, 10)));
    assert.match(source, new RegExp(ethers.utils.id('payoutNumerators(bytes32,uint256)').slice(0, 10)));
    assert.match(source, new RegExp(ethers.utils.id('numOutcomes()').slice(0, 10)));
    assert.match(source, new RegExp(ethers.utils.id('getOutcomeSlotCount(bytes32)').slice(0, 10)));
    assert.match(source, new RegExp(ethers.utils.id('outcomes(uint256)').slice(0, 10)));
});

test('reports resolved outcome per proposal and leaves failed reads out', async () => {
    const log = [];
    const results = await fetchOnChainResolutions([
        { proposalAddress: RESOLVED_YES, chainId: 100 },
        { proposalAddress: RESOLVED_NO.toUpperCase().replace('0X', '0x'), chainId: '100' },
        { proposalAddress: OPEN, chainId: 100 },
        { proposalAddress: MAINNET, chainId: 1 },
        { proposalAddress: BROKEN, chainId: 100 },
    ], { getProvider: (chainId) => fakeProvider(chainId, log) });

    assert.deepEqual(results.get(resolutionKey(100, RESOLVED_YES)), { resolved: true, outcome: 'yes' });
    assert.deepEqual(results.get(resolutionKey(100, RESOLVED_NO)), { resolved: true, outcome: 'no' });
    assert.deepEqual(results.get(resolutionKey(100, OPEN)), { resolved: false, outcome: null });
    assert.deepEqual(results.get(resolutionKey(1, MAINNET)), { resolved: true, outcome: 'yes' });
    assert.equal(results.has(resolutionKey(100, BROKEN)), false, 'a failed read must not claim a state');

    // Each chain reads its own ConditionalTokens deployment.
    const proposalReads = new Set(['0x2ddc7de7', '0x8767d64e']);
    const payoutReads = log.filter((call) => !proposalReads.has(call.data));
    assert.ok(payoutReads.filter((c) => c.chainId === 1)
        .every((c) => c.to === CONDITIONAL_TOKENS_BY_CHAIN[1].toLowerCase()));
    assert.ok(payoutReads.filter((c) => c.chainId === 100)
        .every((c) => c.to === CONDITIONAL_TOKENS_BY_CHAIN[100].toLowerCase()));
});

test('issues every read of a round in the same tick so the batch provider shares one POST', async () => {
    const ticks = [];
    let tick = 0;
    const provider = fakeProvider(100, []);
    const recording = {
        send(method, params) {
            ticks.push(tick);
            return provider.send(method, params);
        },
    };
    const pending = fetchOnChainResolutions(
        [RESOLVED_YES, RESOLVED_NO, OPEN].map((proposalAddress) => ({ proposalAddress, chainId: 100 })),
        { getProvider: () => recording }
    );
    // Advance a counter on every microtask turn while the check runs.
    let done = false;
    pending.then(() => { done = true; });
    while (!done) {
        tick += 1;
        await Promise.resolve();
    }
    const rounds = new Set(ticks);
    assert.equal(ticks.length, 18, '3 x (conditionId, numOutcomes) + 3 x (denominator, slot count, slot 0, slot 1)');
    assert.equal(rounds.size, 2, `expected two rounds of calls, got ticks ${ticks.join(',')}`);
});

test('dedupes, skips zero/invalid addresses, and survives a missing provider', async () => {
    const log = [];
    await fetchOnChainResolutions([
        { proposalAddress: OPEN, chainId: 100 },
        { proposalAddress: OPEN, chainId: 100 },
        { proposalAddress: '0x0000000000000000000000000000000000000000', chainId: 100 },
        { proposalAddress: 'not-an-address', chainId: 100 },
    ], { getProvider: (chainId) => fakeProvider(chainId, log) });
    assert.equal(log.filter((c) => c.data === '0x2ddc7de7').length, 1);

    const empty = await fetchOnChainResolutions([{ proposalAddress: OPEN, chainId: 100 }], {
        getProvider: () => { throw new Error('no endpoints'); },
    });
    assert.equal(empty.size, 0);
});

test('both payout slots paying out reads as invalid, never as YES', async () => {
    const results = await fetchOnChainResolutions(
        [{ proposalAddress: INVALID, chainId: 100 }],
        { getProvider: (chainId) => fakeProvider(chainId, []) }
    );
    assert.deepEqual(results.get(resolutionKey(100, INVALID)), { resolved: true, outcome: 'invalid' });
});

test('categorical proposals report the winning answer and its name, and their INVALID slot as invalid', async () => {
    const results = await fetchOnChainResolutions(
        [CAT_FIRST, CAT_THIRD, CAT_INVALID, CAT_TWO_SECOND].map((proposalAddress) => ({ proposalAddress, chainId: 100 })),
        { getProvider: (chainId) => fakeProvider(chainId, []) }
    );
    // The name is UTF-8, longer than one byte per character, and unescaped.
    assert.deepEqual(results.get(resolutionKey(100, CAT_FIRST)),
        { resolved: true, outcome: null, outcomeIndex: 0, answer: 'Señora "Ñandú"' });
    // The third answer is past the two slots read with the denominator. Its
    // name read fails: the proposal is still resolved, without a name.
    assert.deepEqual(results.get(resolutionKey(100, CAT_THIRD)),
        { resolved: true, outcome: null, outcomeIndex: 2, answer: null });
    assert.deepEqual(results.get(resolutionKey(100, CAT_INVALID)), { resolved: true, outcome: 'invalid', outcomeIndex: null });
    // Two candidates: slot 1 is the second candidate, not NO, and slot 2 is
    // INVALID. An answer named "No" stays an answer.
    assert.deepEqual(results.get(resolutionKey(100, CAT_TWO_SECOND)),
        { resolved: true, outcome: null, outcomeIndex: 1, answer: 'No' });
});

// --- resolution time ------------------------------------------------------

const { fetchResolutionTime } = resolution;
const REALITY_GNOSIS = '0xE78996A233895bE74a66F451f1019cA9734205cc';

function realityProvider({ questionId = word(7), finalizeTs, calls = [] }) {
    return {
        async send(_method, [{ to, data }]) {
            calls.push({ to, data });
            if (data === '0xb06a5c52') return questionId;
            if (data === `0xacae8f4e${questionId.slice(2)}`) return word(finalizeTs);
            throw new Error('unexpected call');
        },
    };
}

test('resolution-time selectors match the FutarchyProposal / Reality signatures', () => {
    assert.equal(ethers.utils.id('questionId()').slice(0, 10), '0xb06a5c52');
    assert.equal(ethers.utils.id('getFinalizeTS(bytes32)').slice(0, 10), '0xacae8f4e');
});

test('fetchResolutionTime reads the finalize timestamp from the chain\'s Reality contract', async () => {
    const calls = [];
    const seconds = await fetchResolutionTime(RESOLVED_YES, 100, {
        getProvider: () => realityProvider({ finalizeTs: 1790954815, calls }),
    });
    assert.equal(seconds, 1790954815);
    assert.equal(calls[0].to, RESOLVED_YES);
    assert.equal(calls[1].to, REALITY_GNOSIS);
});

test('fetchResolutionTime returns null for unanswered, arbitrated or still-open questions', async () => {
    const future = Math.floor(Date.now() / 1000) + 3600;
    for (const finalizeTs of [0, 1, 2, future]) {
        const seconds = await fetchResolutionTime(RESOLVED_YES, 100, {
            getProvider: () => realityProvider({ finalizeTs }),
        });
        assert.equal(seconds, null, `finalizeTs ${finalizeTs}`);
    }
});

test('fetchResolutionTime returns null on a bad address or a failed read', async () => {
    assert.equal(await fetchResolutionTime('not-an-address', 100, { getProvider: () => realityProvider({ finalizeTs: 5 }) }), null);
    assert.equal(await fetchResolutionTime(RESOLVED_YES, 100, {
        getProvider: () => ({ async send() { throw new Error('rpc down'); } }),
    }), null);
});

// --- provisional Reality answer -------------------------------------------

const { fetchRealityAnswer } = resolution;
const SEP = '␟';
const TOO_SOON = `0x${'f'.repeat(63)}e`;
const KIP = `Will KIP-90 pass?${SEP}"Yes","No"${SEP}governance${SEP}en`;

// questions: questionId -> { best, bond, finalizeTs, arbitration, finalized }; reopened: questionId -> replacement.
// encodedQuestion is the string it returns, or an Error it fails with.
function answeredProvider({ questionId = word(7), questions, reopened = {}, encodedQuestion = KIP }) {
    return {
        async send(_method, [{ to, data }]) {
            if (data === '0xb06a5c52') return questionId;
            if (data === '0xa5e4b018') {
                if (encodedQuestion instanceof Error) throw encodedQuestion;
                return ethers.utils.defaultAbiCoder.encode(['string'], [encodedQuestion]);
            }
            if (to !== REALITY_GNOSIS) throw new Error('unexpected call');
            const selector = data.slice(0, 10);
            const id = `0x${data.slice(10)}`;
            if (selector === '0xc081d8a3') return reopened[id] ?? word(0);
            const q = questions[id];
            if (!q) throw new Error('unexpected call');
            if (selector === '0xacae8f4e') return word(q.finalizeTs);
            if (selector === '0x8d552d46') return q.best;
            if (selector === '0x26d6c97b') return word(q.bond);
            if (selector === '0x924532fb') return word(q.arbitration ?? 0);
            if (selector === '0x7f8d429e') return word(q.finalized ? 1 : 0);
            throw new Error('unexpected call');
        },
    };
}

const read = (options) => fetchRealityAnswer(OPEN, 100, { getProvider: () => answeredProvider(options) });

test('provisional-answer selectors match the Reality / FutarchyProposal signatures', () => {
    assert.equal(ethers.utils.id('getBestAnswer(bytes32)').slice(0, 10), '0x8d552d46');
    assert.equal(ethers.utils.id('getBond(bytes32)').slice(0, 10), '0x26d6c97b');
    assert.equal(ethers.utils.id('isPendingArbitration(bytes32)').slice(0, 10), '0x924532fb');
    assert.equal(ethers.utils.id('isFinalized(bytes32)').slice(0, 10), '0x7f8d429e');
    assert.equal(ethers.utils.id('reopened_questions(bytes32)').slice(0, 10), '0xc081d8a3');
    assert.equal(ethers.utils.id('encodedQuestion()').slice(0, 10), '0xa5e4b018');
});

test('fetchRealityAnswer names the answer from the question\'s own list', async () => {
    // A binary proposal's outcomes() are "Yes-PNK", "No-PNK", ...; Reality answers index "Yes","No".
    const encodedQuestion = `Who will be elected?${SEP}"Cl\\u00e9ment Lesaege","Federico Ast","Other"${SEP}governance${SEP}en`;
    const result = await read({ encodedQuestion, questions: { [word(7)]: { best: word(1), bond: 10n ** 17n, finalizeTs: 1797758951 } } });
    assert.deepEqual(result, {
        answer: 'Federico Ast', finalizeTs: 1797758951, final: false, tooSoon: false, bond: 10n ** 17n, pendingArbitration: false,
    });

    const first = await read({ encodedQuestion, questions: { [word(7)]: { best: word(0), bond: 1n, finalizeTs: 1797758951 } } });
    assert.equal(first.answer, 'Clément Lesaege');
});

test('fetchRealityAnswer takes finality from Reality\'s isFinalized, not the local clock', async () => {
    // A deadline long past that the chain does not count as final yet (a fast device clock, a lagging node).
    const notYet = await read({ questions: { [word(7)]: { best: word(0), bond: 5n, finalizeTs: 1000, finalized: false } } });
    assert.equal(notYet.final, false);

    const final = await read({ questions: { [word(7)]: { best: word(0), bond: 5n, finalizeTs: 1000, finalized: true } } });
    assert.deepEqual([final.answer, final.final], ['Yes', true]);

    const arbitrated = await read({ questions: { [word(7)]: { best: word(0), bond: 5n, finalizeTs: 1000, arbitration: 1 } } });
    assert.deepEqual(arbitrated, { answer: 'Yes', finalizeTs: null, final: false, tooSoon: false, bond: 5n, pendingArbitration: true });

    const invalid = await read({ questions: { [word(7)]: { best: `0x${'f'.repeat(64)}`, bond: 5n, finalizeTs: 1000, finalized: true } } });
    assert.equal(invalid.answer, 'Invalid');

    const unanswered = await read({ questions: { [word(7)]: { best: word(0), bond: 0n, finalizeTs: 0 } } });
    assert.equal(unanswered, null);
});

test('fetchRealityAnswer follows a question settled too soon to the one that reopens it', async () => {
    const original = { best: TOO_SOON, bond: 5n, finalizeTs: 1000, finalized: true };

    const notReopened = await read({ questions: { [word(7)]: original } });
    assert.deepEqual([notReopened.answer, notReopened.final, notReopened.tooSoon], ['Answered too soon', true, true]);

    const reopened = await read({
        questions: { [word(7)]: original, [word(8)]: { best: word(1), bond: 2n, finalizeTs: 5000, finalized: false } },
        reopened: { [word(7)]: word(8) },
    });
    assert.deepEqual(reopened, { answer: 'No', finalizeTs: 5000, final: false, tooSoon: false, bond: 2n, pendingArbitration: false });
});

test('fetchRealityAnswer rejects a failed or malformed read, and only a missing encodedQuestion leaves the answer unnamed', async () => {
    const questions = { [word(7)]: { best: word(0), bond: 5n, finalizeTs: 1000 } };
    await assert.rejects(fetchRealityAnswer(OPEN, 100, { getProvider: () => ({ async send() { throw new Error('rpc down'); } }) }));
    await assert.rejects(read({ questions, encodedQuestion: new Error('fetch failed') }));
    await assert.rejects(read({ questions, questionId: '0x' }));

    const reverted = Object.assign(new Error('execution reverted'), { code: 3 });
    const unnamed = await read({ questions, encodedQuestion: reverted });
    assert.deepEqual([unnamed.answer, unnamed.bond], [null, 5n]);
});
