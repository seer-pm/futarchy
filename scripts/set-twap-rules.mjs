#!/usr/bin/env node
// Records the TWAP decision rule of the existing proposals of Seer's
// aggregator in their metadata JSON: twapRule and, for a rule with a neutral
// band, twapBand (a fraction: 0.01 is ±1%). The app reads them with ruleOf
// (src/utils/futarchySignal.js); with them it shows each proposal's rule,
// draws the neutral band and works out the market's advice from the TWAP.
//
// The rules below are read from each proposal's twapDescription, quoted in
// short next to it. Proposals without a description (the categorical Kleros
// election, NVIDIA) are left alone.
//
// Each ProposalMetadata is updated with updateExtendedMetadata(metadata,
// metadataURI): the current metadata is read on-chain, the two keys are
// added, every other key and the metadataURI stay as they are. Proposals that
// already hold the rule are skipped, so the script can run again.
//
// Usage:
//   node scripts/set-twap-rules.mjs          print the plan
//   node scripts/set-twap-rules.mjs --send   send the transactions
// Reads PRIVATE_KEY (needed for --send; the wallet must own or edit the
// proposal metadata) and RPC_URL from the environment or .env.
import 'dotenv/config';
import { ethers } from 'ethers';

const RPC_URL = process.env.RPC_URL || 'https://rpc.gnosischain.com';
const SEND = process.argv.includes('--send');
if (SEND && !process.env.PRIVATE_KEY) throw new Error('--send needs PRIVATE_KEY');

const TWO_WAY = { twapRule: 'advisory_two_way' };
const BAND_1 = { twapRule: 'advisory_three_way_band', twapBand: 0.01 };
const BINDING = { twapRule: 'binding_test_pass_gte_fail' };

// ProposalMetadata address (Seer's aggregator) -> rule
const RULES = [
  ['0x002fbfb6bb435cc88dc1a30dd66aaccc45971cd5', 'KIP-81', BINDING], // test passed if pass TWAP >= fail TWAP
  ['0xcdab078796b04ea1af0a5cb8babe885336c1f984', 'KIP-86', BINDING], // same
  ['0x0c95ea52e618ea96d089f029cf151887fe15bd0e', 'KIP-88', TWO_WAY], // positive difference: approve, otherwise reject
  ['0xb79c4d3de12f020cfacb9c6e94f59d0891c1defa', 'KIP-90', TWO_WAY], // same
  ['0x383918284d9741c2747c2307d3bd0834173885eb', 'GIP-145', BAND_1], // above +1% approve, below -1% reject, else neutral
  ['0x213530be89d0f02d986fe55f28e84768e43dedd0', 'GIP-149', BAND_1], // same
  ['0xd5a2e56581321a5248f9dc60f25614f920076126', 'GIP-150', BAND_1], // same
  ['0xf5a0c2fe23682d0e199e3c25c181b6ce4e8eb551', 'GIP-151', BAND_1], // same
  ['0xf407aab234a202cd58aeb94e50747847a5f3fb96', 'GIP-152', TWO_WAY], // pass TWAP higher: approve, otherwise reject
  ['0x9b43f27b1183b363c36fd714bcb99b79b7989b38', 'GIP-153', TWO_WAY], // same
  ['0xbe0ac9dc4542c7223044229324a41ab3bfc0f6de', 'EIP-8363', BAND_1], // include above +1%, exclude below -1%, neutral within
];

const PROPOSAL_METADATA_ABI = [
  'function owner() view returns (address)',
  'function editor() view returns (address)',
  'function metadata() view returns (string)',
  'function metadataURI() view returns (string)',
  'function updateExtendedMetadata(string _metadata, string _metadataURI)',
];

const provider = new ethers.providers.JsonRpcProvider(RPC_URL);
const signer = SEND ? new ethers.Wallet(process.env.PRIVATE_KEY, provider) : null;

let pending = 0;
for (const [address, label, rule] of RULES) {
  const contract = new ethers.Contract(address, PROPOSAL_METADATA_ABI, signer || provider);
  const [owner, editor, raw, uri] = await Promise.all([contract.owner(), contract.editor(), contract.metadata(), contract.metadataURI()]);
  const current = JSON.parse(raw || '{}');
  if (current.twapRule === rule.twapRule && (current.twapBand ?? null) === (rule.twapBand ?? null)) {
    console.log(`${label.padEnd(9)} ${address} already ${rule.twapRule}`);
    continue;
  }
  pending += 1;
  const { twapRule: _rule, twapBand: _band, ...rest } = current;
  const next = JSON.stringify({ ...rest, ...rule });
  console.log(`${label.padEnd(9)} ${address} ${current.twapRule || 'no rule'} -> ${rule.twapRule}${rule.twapBand ? ` ±${rule.twapBand * 100}%` : ''}`);
  if (!SEND) continue;
  const me = (await signer.getAddress()).toLowerCase();
  if (me !== owner.toLowerCase() && me !== editor.toLowerCase()) throw new Error(`${label}: ${me} is neither the owner (${owner}) nor the editor`);
  const tx = await contract.updateExtendedMetadata(next, uri);
  console.log(`          sent ${tx.hash}`);
  await tx.wait();
}
console.log(SEND ? 'Done.' : `${pending} to update. Run with --send to send them.`);
