/**
 * rpcClient spec (auto-qa).
 *
 * Evaluates src/utils/rpcClient.js for real (viem fallback transport, ethers
 * provider on top) against two local JSON-RPC endpoints: "primary" and
 * "public". It replaced getBestRpc.js, which moved a chain to the next
 * endpoint on any error, a contract revert included, and never moved back.
 *
 * Pinned:
 *   1. A revert is the answer, not an endpoint failure: it surfaces with its
 *      reason, is sent once, and the public endpoint is never asked. Nodes
 *      report it in three shapes (code 3; -32000; -32603 with the error
 *      nested in `data`), and ethers must still decode each one.
 *   2. A transient failure (HTTP 503) moves that one request to the public
 *      endpoint; the next request starts at the primary again.
 */

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';

const SRC = readFileSync(new URL('../../src/utils/rpcClient.js', import.meta.url), 'utf8');

// --- two local endpoints ---------------------------------------------------
const hits = { primary: 0, public: 0 };
const mode = { primary: 'ok' }; // ok | down | a key of REVERTS

const POOL_NOT_FOUND = '0x08c379a0'
    + '0000000000000000000000000000000000000000000000000000000000000020'
    + '000000000000000000000000000000000000000000000000000000000000000e'
    + '506f6f6c206e6f7420666f756e64000000000000000000000000000000000000';
const ANSWER = `0x${'2a'.padStart(64, '0')}`;

const REVERTS = {
    // rpc.gnosischain.com and gnosis-rpc.publicnode.com
    'code 3': { code: 3, message: 'execution reverted: Pool not found', data: POOL_NOT_FOUND },
    // geth-style
    '-32000': { code: -32000, message: 'execution reverted', data: POOL_NOT_FOUND },
    // nested in an internal error
    '-32603 nested': {
        code: -32603,
        message: 'Internal error',
        data: { code: 3, message: 'execution reverted: Pool not found', data: POOL_NOT_FOUND },
    },
};

const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
        const name = req.url.slice(1);
        hits[name] += 1;
        if (name === 'primary' && mode.primary === 'down') {
            res.writeHead(503).end('unavailable');
            return;
        }
        const reply = ({ id }) => (name === 'primary' && REVERTS[mode.primary]
            ? { jsonrpc: '2.0', id, error: REVERTS[mode.primary] }
            : { jsonrpc: '2.0', id, result: ANSWER });
        const parsed = JSON.parse(body);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(Array.isArray(parsed) ? parsed.map(reply) : reply(parsed)));
    });
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
after(() => server.close());

// --- the module, with its config import pointed at the local endpoints ------
globalThis.__rpcClientHarness = {
    RPC_ENDPOINTS: { 100: [`${base}/primary`, `${base}/public`] },
    RPC_NETWORKS: { 100: { chainId: 100, name: 'xdai' } },
};
const IMPORTS = [
    ["import { ethers } from 'ethers';", `import { ethers } from '${import.meta.resolve('ethers')}';`],
    ["from 'viem';", `from '${import.meta.resolve('viem')}';`],
    ["from 'viem/chains';", `from '${import.meta.resolve('viem/chains')}';`],
    [
        "import { RPC_ENDPOINTS, RPC_NETWORKS } from '../config/rpcEndpoints';",
        'const { RPC_ENDPOINTS, RPC_NETWORKS } = globalThis.__rpcClientHarness;',
    ],
];
let testable = SRC;
for (const [from, to] of IMPORTS) {
    assert.ok(testable.includes(from), `rpcClient.js import changed: ${from}`);
    testable = testable.replace(from, to);
}
const rpc = await import(`data:text/javascript;charset=utf-8,${encodeURIComponent(testable)}`);
const { ethers } = await import(import.meta.resolve('ethers'));

const QUOTER = '0xe32bfb3DD8bA4c7F82dADc4982c04Afa90027EFb';
const quoter = () => new ethers.Contract(QUOTER, ['function quote() view returns (uint256)'], rpc.getRpcProvider(100));

beforeEach(() => {
    hits.primary = 0;
    hits.public = 0;
    mode.primary = 'ok';
});

for (const shape of Object.keys(REVERTS)) {
    test(`revert (${shape}) — ethers sees CALL_EXCEPTION with the reason, sent once, public never asked`, async () => {
        mode.primary = shape;
        await assert.rejects(quoter().quote(), (error) => {
            assert.equal(error.code, 'CALL_EXCEPTION');
            assert.equal(error.reason, 'Pool not found');
            return true;
        });
        assert.equal(hits.public, 0, 'a revert moved the request to another endpoint');
        assert.equal(hits.primary, 1, 'a revert was retried');

        mode.primary = 'ok';
        assert.equal((await quoter().quote()).toNumber(), 42);
        assert.equal(hits.public, 0, 'after a revert the next request left the primary');
    });

    test(`revert (${shape}) — the viem client throws too, without falling back`, async () => {
        mode.primary = shape;
        await assert.rejects(rpc.getRpcClient(100).call({ to: QUOTER, data: '0x' }));
        assert.equal(hits.public, 0);
        assert.equal(hits.primary, 1);
    });
}

test('transient failure — that request is served by the public endpoint, the next one by the primary', async () => {
    mode.primary = 'down';
    assert.equal((await quoter().quote()).toNumber(), 42);
    assert.equal(hits.public, 1, 'a 503 on the primary did not fall back');

    mode.primary = 'ok';
    hits.primary = 0;
    assert.equal((await quoter().quote()).toNumber(), 42);
    assert.equal(hits.primary, 1, 'the next request did not go back to the primary');
    assert.equal(hits.public, 1);
});

test('isFinalRpcError — execution errors end the request, endpoint errors do not', () => {
    const err = (code, message) => Object.assign(new Error(message), { code });
    assert.equal(rpc.isFinalRpcError(err(3, 'execution reverted: Pool not found')), true);
    assert.equal(rpc.isFinalRpcError(err(-32000, 'execution reverted')), true);
    assert.equal(rpc.isFinalRpcError(err(-32015, 'VM execution error.')), true);
    assert.equal(rpc.isFinalRpcError(err(-32000, 'out of gas')), true);
    assert.equal(rpc.isFinalRpcError(err(4001, 'User rejected the request.')), true);
    assert.equal(rpc.isFinalRpcError(err(-32005, 'limit exceeded')), false);
    assert.equal(rpc.isFinalRpcError(err(-32000, 'header not found')), false);
    assert.equal(rpc.isFinalRpcError(err(-32603, 'Internal error')), false);
    assert.equal(rpc.isFinalRpcError(new Error('fetch failed')), false);
});
