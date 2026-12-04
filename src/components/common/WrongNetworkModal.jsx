import { useAccount, useSwitchChain } from 'wagmi';
import { useRouter } from 'next/router';
import { Button, CHAINS, ChainDot, Icon, Notice, Sheet, cn } from '@seer-pm/ui-kit';

/** One network: a label, then its name with the chain's dot */
function NetworkRow({ label, chainId, name, tone }) {
  return (
    <div className={cn('flex items-center justify-between gap-3 rounded-row px-4 py-3', tone === 'neg' ? 'bg-neg-soft' : 'bg-surface-2')}>
      <span className="text-caption text-fg-2">{label}</span>
      {/* The kit knows the colour of the chains Seer runs on; any other shows its wallet name */}
      {CHAINS[chainId]
        ? <ChainDot chainId={chainId} className="text-ui font-medium" />
        : <span className="text-ui font-medium">{name || `Chain ${chainId}`}</span>}
    </div>
  );
}

const WrongNetworkModal = ({ requiredChainId, isOpen, onClose }) => {
  const { chain: currentChain } = useAccount();
  const { switchChain, chains, isPending, error } = useSwitchChain();
  const router = useRouter();

  if (!isOpen) return null;

  const chainName = (chainId) =>
    CHAINS[chainId]?.name || chains?.find((c) => c.id === chainId)?.name || (chainId ? `Chain ${chainId}` : 'Unknown network');
  const requiredName = chainName(requiredChainId);
  const canSwitch = chains?.some((c) => c.id === requiredChainId);

  const handleSwitch = async () => {
    if (switchChain && canSwitch) {
      try {
        await switchChain({ chainId: requiredChainId });
        // The page closes the sheet once the wallet is on the market's chain
      } catch (err) {
        console.error('Failed to switch chain:', err);
      }
    }
  };

  const handleGoBack = () => {
    router.push('/');
    if (onClose) onClose();
  };

  return (
    <Sheet
      open
      onClose={onClose}
      title="Wrong network"
      description={`This proposal runs on ${requiredName}. Switch your wallet to it to trade, add liquidity or split and merge collateral.`}
    >
      <div className="grid gap-2">
        {currentChain && <NetworkRow label="Your wallet" chainId={currentChain.id} name={currentChain.name} tone="neg" />}
        <NetworkRow label="This proposal" chainId={requiredChainId} name={requiredName} />
      </div>

      <div className="mt-4 grid gap-3 empty:hidden">
        {error && <Notice tone="neg">{error.message || 'The wallet did not switch network. Try again.'}</Notice>}
        {!canSwitch && <Notice tone="warn">Your wallet does not offer {requiredName}. Add it in the wallet, then come back.</Notice>}
      </div>

      <div className="mt-6 grid gap-3">
        {canSwitch && (
          <Button variant="primary" block onClick={handleSwitch} disabled={isPending}>
            {isPending && <span aria-hidden className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent motion-reduce:animate-none" />}
            {isPending ? 'Switching network…' : `Switch to ${requiredName}`}
          </Button>
        )}
        <Button variant="secondary" block onClick={handleGoBack}>
          <Icon name="arrow-right" size={16} className="rotate-180" />
          Back to organizations
        </Button>
      </div>
    </Sheet>
  );
};

export default WrongNetworkModal;
