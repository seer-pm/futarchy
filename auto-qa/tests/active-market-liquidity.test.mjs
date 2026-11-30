import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const sourcePath = resolve(root, 'src/utils/activeMarketLiquidity.js');
const source = await readFile(sourcePath, 'utf8');

// The pure reserve valuation has no runtime dependency; strip the application
// imports so Node can evaluate it in isolation under the repository's CJS mode.
// (config/rpcEndpoints joined them in f2b0de2, when the RPC lists were merged.)
const testableSource = source
  .replace(
    "import { getSubgraphEndpoint } from '../config/subgraphEndpoints';",
    'const getSubgraphEndpoint = (chainId) => `https://chain-${chainId}.example/graphql`;'
  )
  .replace(
    "import { getPrimaryRpcUrl } from '../config/rpcEndpoints';",
    'const getPrimaryRpcUrl = (chainId) => `https://rpc-${chainId}.example`;'
  );
const liquidity = await import(`data:text/javascript;charset=utf-8,${encodeURIComponent(testableSource)}`);

const {
  calculatePoolLiquidityUsd,
  filterEventsByMinimumLiquidity,
  MIN_ACTIVE_MARKET_LIQUIDITY_USD,
} = liquidity;

const COMPANY = '0x0000000000000000000000000000000000000001';
const CURRENCY = '0x0000000000000000000000000000000000000002';
const YES_POOL = '0x0000000000000000000000000000000000000011';
const NO_POOL = '0x0000000000000000000000000000000000000012';
const PROPOSAL = '0x0000000000000000000000000000000000000021';

const tokens = new Map([
  [COMPANY, { id: COMPANY, decimals: 18, role: 'YES_COMPANY' }],
  [CURRENCY, { id: CURRENCY, decimals: 18, role: 'YES_CURRENCY' }],
]);

const wei = (amount) => BigInt(amount) * 10n ** 18n;

test('liquidity floor is exactly $1,000', () => {
  assert.equal(MIN_ACTIVE_MARKET_LIQUIDITY_USD, 1_000);
});

test('pool valuation uses real reserves and values either token orientation', () => {
  const balances = new Map([
    [`${COMPANY}:${YES_POOL}`, wei(600)],
    [`${CURRENCY}:${YES_POOL}`, wei(400)],
  ]);
  const companyFirst = calculatePoolLiquidityUsd(
    { id: YES_POOL, token0: { id: COMPANY }, token1: { id: CURRENCY }, tick: 0 },
    tokens,
    balances
  );
  assert.equal(companyFirst, 1_000);

  const reversedBalances = new Map([
    [`${CURRENCY}:${YES_POOL}`, wei(400)],
    [`${COMPANY}:${YES_POOL}`, wei(600)],
  ]);
  const currencyFirst = calculatePoolLiquidityUsd(
    { id: YES_POOL, token0: { id: CURRENCY }, token1: { id: COMPANY }, tick: 0 },
    tokens,
    reversedBalances
  );
  assert.equal(currencyFirst, 1_000);
});

test('pool valuation fails closed for missing balances or ambiguous token roles', () => {
  const pool = { id: YES_POOL, token0: { id: COMPANY }, token1: { id: CURRENCY }, tick: 0 };
  assert.equal(calculatePoolLiquidityUsd(pool, tokens, new Map()), null);

  const ambiguous = new Map([
    [COMPANY, { decimals: 18, role: 'YES_COMPANY' }],
    [CURRENCY, { decimals: 18, role: 'NO_COMPANY' }],
  ]);
  assert.equal(calculatePoolLiquidityUsd(pool, ambiguous, new Map()), null);
});

test('active filter requires both indexed pools and at least $1,000 combined real reserves', async () => {
  const events = [{
    chainId: 100,
    proposalAddress: PROPOSAL,
    eventId: PROPOSAL,
    poolAddresses: { yes: YES_POOL, no: NO_POOL },
  }];

  const graphqlData = {
    data: {
      pools: [
        { id: YES_POOL, proposal: { id: PROPOSAL }, type: 'CONDITIONAL', outcomeSide: 'YES', token0: { id: COMPANY }, token1: { id: CURRENCY }, tick: 0 },
        { id: NO_POOL, proposal: { id: PROPOSAL }, type: 'CONDITIONAL', outcomeSide: 'NO', token0: { id: COMPANY }, token1: { id: CURRENCY }, tick: 0 },
      ],
      whitelistedTokens: [...tokens.values()],
    },
  };

  const makeFetch = (currencyPerPool) => async (url, options) => {
    if (String(url).includes('graphql')) {
      return { ok: true, json: async () => graphqlData };
    }
    const requests = JSON.parse(options.body);
    return {
      ok: true,
      json: async () => requests.map((request, index) => ({
        jsonrpc: '2.0',
        id: request.id,
        // Per pool: 100 company + configurable currency at tick zero.
        result: `0x${(index % 2 === 0 ? wei(100) : wei(currencyPerPool)).toString(16)}`,
      })),
    };
  };

  const below = await filterEventsByMinimumLiquidity(events.map((event) => ({ ...event })), {
    fetchImpl: makeFetch(399),
    rpcUrls: { 100: 'https://rpc.example' },
  });
  assert.equal(below.length, 0, '$998 must remain hidden');

  const exact = await filterEventsByMinimumLiquidity(events.map((event) => ({ ...event })), {
    fetchImpl: makeFetch(400),
    rpcUrls: { 100: 'https://rpc.example' },
  });
  assert.equal(exact.length, 1, '$1,000 must be active');
  assert.equal(exact[0].liquidityUsd, 1_000);
});

test('active filter queries and preserves Ethereum and Gnosis markets together', async () => {
  const fixtures = {
    1: {
      proposal: '0x0000000000000000000000000000000000000031',
      yesPool: '0x0000000000000000000000000000000000000041',
      noPool: '0x0000000000000000000000000000000000000042',
      company: '0x0000000000000000000000000000000000000051',
      currency: '0x0000000000000000000000000000000000000052',
    },
    100: {
      proposal: '0x0000000000000000000000000000000000000061',
      yesPool: '0x0000000000000000000000000000000000000071',
      noPool: '0x0000000000000000000000000000000000000072',
      company: '0x0000000000000000000000000000000000000081',
      currency: '0x0000000000000000000000000000000000000082',
    },
  };
  const events = Object.entries(fixtures).map(([chainId, fixture]) => ({
    chainId: Number(chainId),
    proposalAddress: fixture.proposal,
    poolAddresses: { yes: fixture.yesPool, no: fixture.noPool },
  }));
  const graphqlChains = [];
  const rpcChains = [];

  const fetchImpl = async (url, options) => {
    const textUrl = String(url);
    if (textUrl.includes('/graphql')) {
      const chainId = Number(textUrl.match(/chain-(\d+)/)?.[1]);
      const fixture = fixtures[chainId];
      const { variables } = JSON.parse(options.body);
      graphqlChains.push(chainId);
      assert.deepEqual(variables.poolIds.sort(), [
        fixture.noPool,
        fixture.yesPool,
      ].sort());
      assert.deepEqual(variables.proposalIds, [fixture.proposal]);
      return {
        ok: true,
        json: async () => ({
          data: {
            pools: [
              { id: fixture.yesPool, proposal: { id: fixture.proposal }, type: 'CONDITIONAL', outcomeSide: 'YES', token0: { id: fixture.company }, token1: { id: fixture.currency }, tick: 0 },
              { id: fixture.noPool, proposal: { id: fixture.proposal }, type: 'CONDITIONAL', outcomeSide: 'NO', token0: { id: fixture.company }, token1: { id: fixture.currency }, tick: 0 },
            ],
            whitelistedTokens: [
              { id: fixture.company, decimals: 18, role: 'YES_COMPANY' },
              { id: fixture.currency, decimals: 18, role: 'YES_CURRENCY' },
            ],
          },
        }),
      };
    }

    const chainId = Number(textUrl.match(/rpc-(\d+)/)?.[1]);
    rpcChains.push(chainId);
    const requests = JSON.parse(options.body);
    return {
      ok: true,
      json: async () => requests.map((request) => ({
        jsonrpc: '2.0',
        id: request.id,
        // Four calls per chain: 250 company + 250 currency in both pools.
        result: `0x${wei(250).toString(16)}`,
      })),
    };
  };

  const active = await filterEventsByMinimumLiquidity(events, {
    fetchImpl,
    rpcUrls: { 1: 'https://rpc-1.example', 100: 'https://rpc-100.example' },
  });

  assert.deepEqual(graphqlChains.sort((a, b) => a - b), [1, 100]);
  assert.deepEqual(rpcChains.sort((a, b) => a - b), [1, 100]);
  assert.deepEqual(active.map((event) => event.chainId).sort((a, b) => a - b), [1, 100]);
  assert.ok(active.every((event) => event.liquidityUsd === 1_000));
});

test('active filter fails closed when either pool or RPC evidence is unavailable', async () => {
  const event = {
    chainId: 100,
    proposalAddress: PROPOSAL,
    poolAddresses: { yes: YES_POOL, no: NO_POOL },
  };
  const fetchImpl = async (url) => {
    if (String(url).includes('graphql')) {
      return {
        ok: true,
        json: async () => ({
          data: {
            pools: [{ id: YES_POOL, proposal: { id: PROPOSAL }, type: 'CONDITIONAL', token0: { id: COMPANY }, token1: { id: CURRENCY }, tick: 0 }],
            whitelistedTokens: [...tokens.values()],
          },
        }),
      };
    }
    return { ok: false, status: 503, json: async () => ({}) };
  };

  assert.deepEqual(await filterEventsByMinimumLiquidity([event], {
    fetchImpl,
    rpcUrls: { 100: 'https://rpc.example' },
  }), []);
});

test('a categorical market counts every answer\'s conditional pool, chained proposals included', async () => {
  const ROOT = '0x0000000000000000000000000000000000000091';
  const CHILD = '0x0000000000000000000000000000000000000092';
  const STRANGER = '0x0000000000000000000000000000000000000093';
  const pool = (n) => `0x00000000000000000000000000000000000000a${n}`;
  const company = (n) => `0x00000000000000000000000000000000000000b${n}`;
  const currency = (n) => `0x00000000000000000000000000000000000000c${n}`;
  // Answers A, B of the root, D of the child listed in chainedProposals, M of an unlisted child.
  const answers = [[ROOT, 1], [ROOT, 2], [CHILD, 3], [STRANGER, 4]];
  const binary = {
    chainId: 100,
    proposalAddress: PROPOSAL,
    poolAddresses: { yes: YES_POOL, no: NO_POOL },
  };
  const event = (chained) => ({
    chainId: 100,
    proposalAddress: ROOT,
    poolAddresses: { yes: null, no: null },
    metadata: { chainedProposals: chained },
  });

  const makeFetch = ({ categoricalFails = false, missingBalance = null } = {}) => async (url, options) => {
    if (String(url).includes('graphql')) {
      const { query, variables } = JSON.parse(options.body);
      if (query.includes('CategoricalMarketLiquidity')) {
        if (categoricalFails) return { ok: true, json: async () => ({ errors: [{ message: 'no field outcomes' }] }) };
        const ids = new Set(variables.ids);
        const shown = answers.filter(([proposal]) => ids.has(proposal));
        return {
          ok: true,
          json: async () => ({
            data: {
              proposals: [{ id: ROOT, outcomes: ['A', 'B', 'Other'] }],
              pools: shown.map(([proposal, n]) => ({
                id: pool(n), proposal: { id: proposal }, type: 'CONDITIONAL',
                // Both orientations, as the indexer stores them.
                token0: { id: n % 2 ? company(n) : currency(n) }, token1: { id: n % 2 ? currency(n) : company(n) }, tick: 0,
              })),
              whitelistedTokens: shown.flatMap(([, n]) => [
                { id: company(n), decimals: 18, role: 'ANSWER_COMPANY' },
                { id: currency(n), decimals: 18, role: 'ANSWER_CURRENCY' },
              ]),
            },
          }),
        };
      }
      return {
        ok: true,
        json: async () => ({
          data: {
            pools: [
              { id: YES_POOL, proposal: { id: PROPOSAL }, type: 'CONDITIONAL', token0: { id: COMPANY }, token1: { id: CURRENCY }, tick: 0 },
              { id: NO_POOL, proposal: { id: PROPOSAL }, type: 'CONDITIONAL', token0: { id: COMPANY }, token1: { id: CURRENCY }, tick: 0 },
            ],
            whitelistedTokens: [...tokens.values()],
          },
        }),
      };
    }
    const requests = JSON.parse(options.body);
    return {
      ok: true,
      json: async () => requests.map((request) => {
        const [{ to }] = request.params;
        if (to === missingBalance) return { jsonrpc: '2.0', id: request.id, error: { message: 'reverted' } };
        // Every answer pool: 200 company + 200 currency at tick 0, $400. YES/NO: $500 each.
        const amount = [COMPANY, CURRENCY].includes(to) ? 250 : 200;
        return { jsonrpc: '2.0', id: request.id, result: `0x${wei(amount).toString(16)}` };
      }),
    };
  };
  const run = (events, options) => filterEventsByMinimumLiquidity(events, { fetchImpl: makeFetch(options), rpcUrls: { 100: 'https://rpc.example' } });

  // The root's two answers alone hold $800: below the floor.
  assert.deepEqual(await run([event([])]), []);
  // With the listed child's answer, $1,200; the unlisted one is not counted.
  const active = await run([event([CHILD])]);
  assert.equal(active.length, 1);
  assert.equal(active[0].liquidityUsd, 1_200);
  // A pool whose reserves cannot be read hides the market rather than undercounting it.
  assert.deepEqual(await run([event([CHILD])], { missingBalance: currency(3) }), []);
  // A failing categorical query leaves YES/NO markets as they were.
  const both = await run([{ ...binary }, event([CHILD])], { categoricalFails: true });
  assert.deepEqual(both.map((e) => e.proposalAddress), [PROPOSAL]);
  assert.equal(both[0].liquidityUsd, 1_000);
});
