/**
 * Top holders tab: services/tokenHolders.js (paging, server-side filters,
 * token roles, partial failures) and utils/dexRouters.js (which swaps are
 * tagged as likely bots).
 *
 * The indexers are replaced by a fetch stub that answers by query: the
 * candles indexer's whitelistedTokens and pools lists, and the Seer
 * indexer's TokenBalance pages.
 */

import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DUST, MAX_HOLDERS_PER_TOKEN, fetchProposalHolders } from '../../src/services/tokenHolders.js';
import { botContractOf } from '../../src/utils/dexRouters.js';

const SEER = 'https://seer.test/graphql';
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

const addr = (n) => `0x${n.toString(16).padStart(40, '0')}`;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let proposalSeq = 0;
const nextProposal = () => addr(0xabc000 + ++proposalSeq);

/**
 * @param {{tokens: object[], pools?: string[], balances: (token: string, vars: object) => Response|object[]}} world
 * @returns {object[]} the TokenBalance requests made, with their variables
 */
function stubIndexers({ tokens, pools = [], balances }) {
    const seerRequests = [];
    const candlesRequests = [];
    globalThis.fetch = async (url, init) => {
        const { query, variables } = JSON.parse(init.body);
        if (url === SEER) {
            seerRequests.push(variables);
            const rows = balances(variables.token, variables);
            return rows instanceof Response ? rows : json({ data: { TokenBalance: rows } });
        }
        const entity = query.includes('whitelistedTokens') ? 'whitelistedTokens' : 'pools';
        const skip = Number(/skip: (\d+)/.exec(query)[1]);
        candlesRequests.push({ entity, skip });
        const all = entity === 'pools' ? pools.map((id) => ({ id })) : tokens;
        const first = Number(/first: (\d+)/.exec(query)[1]);
        return json({ data: { [entity]: all.slice(skip, skip + first) } });
    };
    return { seerRequests, candlesRequests };
}

// `count` holders ranked by `balanceOf(i)`, served as the Seer indexer would:
// paged by offset/limit 1000, pools and dust already filtered.
const pagedRows = (count, balanceOf) => (_token, vars) => Array.from({ length: Math.max(0, Math.min(1000, count - vars.offset)) },
    (_, i) => ({ account: addr(vars.offset + i + 1), balance: balanceOf(vars.offset + i).toString() }));

test('reads every page of holders, with a stable order and the filters on the server', async () => {
    const token = addr(1);
    const pool = addr(0xbeef);
    const { seerRequests } = stubIndexers({
        tokens: [{ id: token, symbol: 'YES_GNO', role: 'YES_COMPANY', outcomeIndex: null }],
        pools: [`100-${pool}`],
        // 1,002 equal balances: a page boundary in the middle of a tie
        balances: pagedRows(1002, () => 10n ** 18n),
    });
    const [result] = await fetchProposalHolders(100, [nextProposal()], { seerUrl: SEER });

    assert.equal(result.holders.length, 1002);
    assert.equal(new Set(result.holders.map((h) => h.address)).size, 1002);
    assert.equal(result.total, 1002);
    assert.equal(result.truncated, false);
    assert.deepEqual(seerRequests.map((v) => v.offset), [0, 1000]);
    // Pools (chain prefix stripped) and dust are excluded by the query itself
    assert.deepEqual(seerRequests[0].pools, [pool]);
    assert.equal(seerRequests[0].dust, (10n ** 12n).toString());
    assert.equal(DUST, 10n ** 12n);
});

test('stops at the per-token cap and reports the token as truncated', async () => {
    const { seerRequests } = stubIndexers({
        tokens: [{ id: addr(2), symbol: 'NO_GNO', role: 'NO_COMPANY', outcomeIndex: null }],
        balances: pagedRows(MAX_HOLDERS_PER_TOKEN + 5, (i) => BigInt(1e18) - BigInt(i)),
    });
    const [result] = await fetchProposalHolders(100, [nextProposal()], { seerUrl: SEER });
    assert.equal(result.truncated, true);
    assert.equal(result.holders.length, MAX_HOLDERS_PER_TOKEN);
    assert.equal(seerRequests.length, MAX_HOLDERS_PER_TOKEN / 1000);
});

test('keeps only outcome tokens, company tokens first, Yes before No and answers in order', async () => {
    const tokens = [
        { id: addr(10), symbol: 'sDAI', role: 'CURRENCY', outcomeIndex: null },
        { id: addr(11), symbol: 'GNO', role: 'COMPANY', outcomeIndex: null },
        { id: addr(12), symbol: 'X', role: 'COLLATERAL', outcomeIndex: null },
        { id: addr(13), symbol: 'B_sDAI', role: 'ANSWER_CURRENCY', outcomeIndex: 1 },
        { id: addr(14), symbol: 'B_PNK', role: 'ANSWER_COMPANY', outcomeIndex: 1 },
        { id: addr(15), symbol: 'A_PNK', role: 'ANSWER_COMPANY', outcomeIndex: 0 },
        { id: addr(16), symbol: 'NO_sDAI', role: 'NO_CURRENCY', outcomeIndex: null },
        { id: addr(17), symbol: 'YES_sDAI', role: 'YES_CURRENCY', outcomeIndex: null },
    ];
    const { seerRequests } = stubIndexers({ tokens, balances: () => [] });
    const result = await fetchProposalHolders(100, [nextProposal()], { seerUrl: SEER });
    assert.deepEqual(result.map((t) => t.symbol), ['A_PNK', 'B_PNK', 'YES_sDAI', 'NO_sDAI', 'B_sDAI']);
    assert.equal(seerRequests.length, 5);
});

test('reads candles lists past their first page', async () => {
    const tokens = Array.from({ length: 1001 }, (_, i) => ({ id: addr(0x1000 + i), symbol: `A${i}_PNK`, role: 'ANSWER_COMPANY', outcomeIndex: i }));
    const { candlesRequests } = stubIndexers({ tokens, balances: () => [] });
    const result = await fetchProposalHolders(100, [nextProposal()], { seerUrl: SEER });
    assert.equal(result.length, 1001);
    assert.deepEqual(candlesRequests.filter((r) => r.entity === 'whitelistedTokens').map((r) => r.skip), [0, 1000]);
});

test('a token whose holders fail to load keeps the others; all failing throws', async () => {
    const tokens = [
        { id: addr(20), symbol: 'YES_GNO', role: 'YES_COMPANY', outcomeIndex: null },
        { id: addr(21), symbol: 'NO_GNO', role: 'NO_COMPANY', outcomeIndex: null },
    ];
    stubIndexers({
        tokens,
        balances: (token) => (token === addr(21)
            ? json({ errors: [{ message: 'upstream timeout' }] }, 502)
            : [{ account: addr(99), balance: (5n * 10n ** 18n).toString() }]),
    });
    const [yes, no] = await fetchProposalHolders(100, [nextProposal()], { seerUrl: SEER });
    assert.equal(yes.error, null);
    assert.deepEqual(yes.holders, [{ address: addr(99), balance: 5 }]);
    assert.match(no.error, /502/);
    assert.deepEqual(no.holders, []);

    stubIndexers({ tokens, balances: () => json({ data: {} }) });
    await assert.rejects(fetchProposalHolders(100, [nextProposal()], { seerUrl: SEER }), /missing/);
});

test('a candles failure fails the read instead of looking like no tokens', async () => {
    globalThis.fetch = async () => json({ errors: [{ message: 'boom' }] }, 503);
    await assert.rejects(fetchProposalHolders(100, [nextProposal()], { seerUrl: SEER }), /503/);
});

test('swaps through a router of their chain are not tagged as bots', () => {
    const wallet = '0x1111111111111111111111111111111111111111';
    // Uniswap V3 SwapRouter on Ethereum, checksummed as an indexer might return it
    assert.equal(botContractOf({ origin: wallet, sender: '0xE592427A0AEce92De3Edee1F18E0157C05861564' }, 1), null);
    assert.equal(botContractOf({ origin: wallet, sender: '0xffb643e73f280b97809a8b41f7232ab401a04ee1' }, 100), null);
    // A wallet calling the pool itself
    assert.equal(botContractOf({ origin: wallet, sender: wallet.toUpperCase().replace('0X', '0x') }, 100), null);
});

test('a contract that is not a router of the swap chain is tagged', () => {
    const wallet = '0x1111111111111111111111111111111111111111';
    const bot = '0x4215B9502C54E62945830D8CB5D34721547A39B8';
    assert.equal(botContractOf({ origin: wallet, sender: bot }, 100), bot.toLowerCase());
    // Gnosis's Swapr router is not a router on Ethereum
    assert.equal(botContractOf({ origin: wallet, sender: '0xfFB643E73f280B97809A8b41f7232AB401a04ee1' }, 1), '0xffb643e73f280b97809a8b41f7232ab401a04ee1');
});

test('the app routers in seerSwap.js are known routers on their chains', () => {
    const src = readFileSync(new URL('../../src/utils/seerSwap.js', import.meta.url), 'utf8');
    const block = /SEER_DEFAULT_SWAP_ROUTER = \{([\s\S]*?)\};/.exec(src)[1];
    const routers = [...block.matchAll(/(\d+):\s*'(0x[0-9a-fA-F]{40})'/g)];
    assert.ok(routers.length >= 2);
    for (const [, chainId, router] of routers) {
        assert.equal(botContractOf({ origin: addr(1), sender: router }, Number(chainId)), null, `router of chain ${chainId}`);
    }
});
