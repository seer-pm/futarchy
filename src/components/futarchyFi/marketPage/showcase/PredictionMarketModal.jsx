import { Sheet } from '@seer-pm/ui-kit';
import PoolLinks from '../PoolLinks';

const PredictionMarketModal = ({ isOpen, onClose, config }) => {
  if (!isOpen || !config) return null;

  const baseToken = config?.BASE_TOKENS_CONFIG?.currency;
  const yesTokenAddress = config?.MERGE_CONFIG?.currencyPositions?.yes?.wrap?.wrappedCollateralTokenAddress;
  const noTokenAddress = config?.MERGE_CONFIG?.currencyPositions?.no?.wrap?.wrappedCollateralTokenAddress;

  const baseAddress = baseToken?.address;
  const baseSymbol = baseToken?.symbol || 'Base';
  const dex = config?.chainId === 1 ? 'Uniswap' : 'Swapr';

  const createSwapUrl = (inputToken, outputToken) => {
    if (!inputToken || !outputToken) return null;

    if (config?.chainId === 1) {
      return `https://app.uniswap.org/swap?inputCurrency=${inputToken}&outputCurrency=${outputToken}`;
    }

    return `https://v3.swapr.eth.limo/#/swap?inputCurrency=${inputToken}&outputCurrency=${outputToken}`;
  };

  const poolLinks = [
    yesTokenAddress && baseAddress ? {
      key: 'yes',
      label: `YES ${baseSymbol} pool`,
      note: `Trade ${baseSymbol} ↔ YES ${baseSymbol}`,
      href: createSwapUrl(baseAddress, yesTokenAddress)
    } : null,
    noTokenAddress && baseAddress ? {
      key: 'no',
      label: `NO ${baseSymbol} pool`,
      note: `Trade ${baseSymbol} ↔ NO ${baseSymbol}`,
      href: createSwapUrl(baseAddress, noTokenAddress)
    } : null
  ].filter(Boolean);

  return (
    <Sheet
      open
      onClose={onClose}
      title="Prediction market"
      description={`Trade YES or NO ${baseSymbol} against ${baseSymbol}. Each pool opens on ${dex} in a new tab.`}
    >
      {poolLinks.length > 0 ? (
        <PoolLinks items={poolLinks} />
      ) : (
        <p className="py-6 text-center text-ui text-fg-2">This market has no prediction pools.</p>
      )}
    </Sheet>
  );
};

export { PredictionMarketModal };
