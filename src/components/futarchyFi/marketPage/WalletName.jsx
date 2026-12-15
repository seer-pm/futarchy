import { useAccount } from 'wagmi';
import { UserPfp, useDisplayName } from '@seer-pm/discussions';

const EXPLORERS = {
  1: 'https://etherscan.io/address/',
  100: 'https://gnosisscan.io/address/',
};

/**
 * A wallet as Seer shows it (@seer-pm/discussions): its avatar, colored from
 * the address, then its verified ENS primary name, else a nickname generated
 * from the address, the same one Seer shows for it. Links to the wallet on the
 * block explorer.
 *
 * `tag` ({label, title}) marks what the wallet is, such as a bot. It wraps
 * under the name when both do not fit. The connected wallet gets a "You" badge.
 */
const WalletName = ({ address, chainId, tag = null, className = '' }) => {
  const { label, source } = useDisplayName({ address });
  const { address: connected } = useAccount();
  if (!address) return null;
  const isYou = !!connected && connected.toLowerCase() === address.toLowerCase();
  return (
    <span className={`flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 ${className}`}>
      <a
        href={`${EXPLORERS[chainId] || EXPLORERS[100]}${address}`}
        target="_blank"
        rel="noopener noreferrer"
        title={`${label}\n${address}`}
        className={`flex min-w-0 max-w-full items-center gap-2 hover:text-violet hover:underline ${source === 'generated' ? 'text-fg-2' : 'text-fg'}`}
      >
        <span className="shrink-0"><UserPfp details={{ address }} height={20} /></span>
        <span className="min-w-0 truncate">{label}</span>
        <span className="sr-only">, {address}</span>
      </a>
      {isYou && (
        <span className="shrink-0 rounded-sm bg-violet-soft px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-btn-2-fg">
          You
          <span className="sr-only">: your connected wallet</span>
        </span>
      )}
      {tag && (
        <span title={tag.title} className="shrink-0 rounded-sm bg-surface-3 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-fg-2">
          {tag.label}
          <span className="sr-only">: {tag.title}</span>
        </span>
      )}
    </span>
  );
};

export default WalletName;
