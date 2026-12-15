import { useQuery } from '@tanstack/react-query';
import { MAX_HOLDERS_PER_TOKEN, TOP_HOLDERS_COUNT, fetchProposalHolders } from '../../../services/tokenHolders';
import { getRpcClient } from '../../../utils/rpcClient';
import { formatTokenAmount } from '../../../utils/precisionFormatter';
import { answerColor } from './answerColor';
import WalletName from './WalletName';

const CONTRACT_TAG = { label: 'contract', title: 'A smart contract, such as a trading bot\u2019s inventory or a multisig' };

const percent = (part, total) => (total > 0 ? `${((part / total) * 100).toFixed(part / total < 0.001 ? 2 : 1)}%` : '–');

/**
 * Which of `addresses` are contracts: true, false, or missing when the code
 * could not be read. An EIP-7702 delegation (0xef0100 + address) is a wallet.
 */
async function readContractFlags(chainId, addresses) {
  const client = getRpcClient(chainId);
  const codes = await Promise.all(addresses.map((address) => client.getCode({ address }).catch(() => null)));
  return new Map(addresses.flatMap((address, i) => (codes[i] === null
    ? []
    : [[address, !!codes[i] && codes[i] !== '0x' && !codes[i].startsWith('0xef0100')]])));
}

/**
 * One outcome token: how many wallets hold it and how much of it the largest
 * ones hold, which tells one whale moving the price from many small holders,
 * then the top holders.
 */
function TokenHolders({ token, chainId, answer, contracts }) {
  const { symbol, role, holders, total, truncated, error } = token;
  const color = answer ? { color: answerColor(answer.index) } : undefined;
  const sideClass = answer ? '' : role.startsWith('YES') ? 'text-pass' : role.startsWith('NO') ? 'text-fail' : 'text-fg';
  const top5 = holders.slice(0, 5).reduce((sum, h) => sum + h.balance, 0);
  const count = truncated ? `${MAX_HOLDERS_PER_TOKEN.toLocaleString('en-US')}+` : holders.length;

  let summary;
  if (error) summary = `Couldn\u2019t load holders: ${error}`;
  else if (holders.length === 0) summary = 'No holders outside the pools';
  else summary = `${count} ${holders.length === 1 ? 'holder' : 'holders'} · largest ${percent(holders[0].balance, total)}${holders.length >= 5 ? ` · top 5 ${percent(top5, total)}` : ''}`;

  return (
    <div className="min-w-0 rounded-card bg-surface p-4 shadow-elev-1">
      <div className="mb-3 grid gap-1">
        <b className={`truncate text-ui font-medium ${sideClass}`} style={color} title={answer?.label}>{symbol}</b>
        <p className="text-caption text-fg-2">{summary}</p>
      </div>
      {holders.length > 0 && (
        <table className="w-full table-fixed text-caption">
          <caption className="sr-only">Top holders of {symbol}{answer ? ` (${answer.label})` : ''}</caption>
          <thead>
            <tr className="h-8 border-b border-line text-left text-fg-2">
              <th className="w-6 font-medium">#</th>
              <th className="font-medium">Wallet</th>
              <th className="w-[30%] text-right font-medium">Balance</th>
              <th className="w-14 text-right font-medium">Share</th>
            </tr>
          </thead>
          <tbody>
            {holders.slice(0, TOP_HOLDERS_COUNT).map((holder, i) => (
              <tr key={holder.address} className="border-b border-line last:border-0">
                <td className="py-2 align-top tabular-nums text-fg-2">{i + 1}</td>
                <td className="min-w-0 py-2 pr-2">
                  <WalletName address={holder.address} chainId={chainId} tag={contracts?.get(holder.address) ? CONTRACT_TAG : null} />
                </td>
                <td className="truncate py-2 text-right align-top font-mono tabular-nums" title={String(holder.balance)}>{formatTokenAmount(holder.balance)}</td>
                <td className="py-2 text-right align-top font-mono tabular-nums">{percent(holder.balance, total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

/**
 * Top holders of each outcome token of the market (services/tokenHolders.js),
 * for the Activity section's Top holders tab.
 */
const TopHoldersTable = ({ config, proposalIds = null, answers = null }) => {
  const chainId = Number(config?.chainId) || 100;
  const proposalId = (config?.proposalId || config?.MARKET_ADDRESS)?.toLowerCase();
  const ids = proposalIds ?? (proposalId ? [proposalId] : []);

  const { data, isLoading, error, refetch, isFetching } = useQuery({
    queryKey: ['proposalHolders', chainId, ids.join(',')],
    queryFn: () => fetchProposalHolders(chainId, ids),
    enabled: ids.length > 0,
    staleTime: 60_000,
  });

  // The listed holders' contract check is its own query: the balances never wait for it,
  // and a failed check only leaves the holders untagged.
  const listed = [...new Set((data ?? []).flatMap((t) => t.holders.slice(0, TOP_HOLDERS_COUNT).map((h) => h.address)))].sort();
  const { data: contracts } = useQuery({
    queryKey: ['holderContracts', chainId, listed.join(',')],
    queryFn: () => readContractFlags(chainId, listed),
    enabled: listed.length > 0,
    staleTime: Infinity,
  });

  if (!data && (isLoading || ids.length === 0)) {
    return <div aria-busy="true" aria-label="Loading holders" className="h-40 animate-pulse rounded-card bg-surface-2" />;
  }
  // A failed refetch keeps showing the holders already loaded
  if (!data && error) {
    return (
      <div className="grid justify-items-start gap-2 rounded-card bg-surface-2 p-4 text-caption text-fg-2">
        <p>Couldn&apos;t load holders: {error.message}</p>
        <button type="button" onClick={() => refetch()} disabled={isFetching} className="cursor-pointer text-violet hover:underline">Try again</button>
      </div>
    );
  }
  if (!data?.length) {
    return <div className="rounded-card bg-surface-2 p-4 text-caption text-fg-2">No holder data for this proposal yet.</div>;
  }

  return (
    <div className="@container grid gap-3">
      <div className="grid grid-cols-1 gap-3 @2xl:grid-cols-2">
        {data.map((token) => (
          <TokenHolders key={token.token} token={token} chainId={chainId} answer={answers?.get(token.token) ?? null} contracts={contracts} />
        ))}
      </div>
      <p className="text-caption text-fg-2">Liquidity held by the market&apos;s pools and balances under 0.000001 are not counted.</p>
    </div>
  );
};

export default TopHoldersTable;
