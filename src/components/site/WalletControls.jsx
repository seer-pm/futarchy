import { ConnectButton } from "@rainbow-me/rainbowkit";
import { buttonClass, cn } from "@seer-pm/ui-kit";
import { useCurrency } from "../../contexts/CurrencyContext";

/**
 * The wallet in the site header: Connect wallet, then the account (opens
 * RainbowKit's account modal) with its network. On a market page on Gnosis it
 * also carries the sDAI / WXDAI switch from CurrencyContext.
 *
 * block: the full-width variant for the menu sheet.
 */
export default function WalletControls({ block = false }) {
  return (
    <ConnectButton.Custom>
      {({ account, chain, openConnectModal, openAccountModal, openChainModal, mounted }) => {
        // The server renders the disconnected state; until mounted, hold the
        // space so the first client pass matches it.
        if (!mounted) {
          return <span aria-hidden className={cn("block h-11", block ? "w-full" : "w-[132px]")} />;
        }
        if (!account || !chain) {
          return (
            <button type="button" onClick={openConnectModal} className={buttonClass(block ? "secondary" : "pill", { block })}>
              Connect wallet
            </button>
          );
        }
        if (chain.unsupported) {
          return (
            <button type="button" onClick={openChainModal} className={cn(buttonClass(block ? "secondary" : "pill", { block }), "text-neg")}>
              Wrong network
            </button>
          );
        }
        return (
          <div className={cn("flex items-center gap-2", block && "w-full")}>
            {!block && <CurrencySwitch chainId={chain.id} />}
            <button
              type="button"
              onClick={openChainModal}
              aria-label={`Network: ${chain.name}. Switch network`}
              className={cn(buttonClass(block ? "neutral" : "pill"), "w-11 px-0")}
            >
              {chain.hasIcon && chain.iconUrl ? (
                <img alt="" src={chain.iconUrl} className="size-5 rounded-full" />
              ) : (
                <span className="text-xs">{chain.name?.slice(0, 3)}</span>
              )}
            </button>
            <button
              type="button"
              onClick={openAccountModal}
              className={cn(buttonClass(block ? "neutral" : "pill", { block }), "font-mono text-caption")}
            >
              {account.displayName}
            </button>
          </div>
        );
      }}
    </ConnectButton.Custom>
  );
}

// Which collateral a market page quotes in, on Gnosis: its base token or WXDAI
function CurrencySwitch({ chainId }) {
  const { selectedCurrency, setSelectedCurrency, baseTokenSymbol, allowWXDAI } = useCurrency();
  if (chainId !== 100 || !allowWXDAI || !baseTokenSymbol) return null;
  return (
    <div role="radiogroup" aria-label="Collateral" className="flex h-11 items-center gap-0.5 rounded-full bg-surface p-1 shadow-elev-1">
      {[baseTokenSymbol, "WXDAI"].map((symbol) => (
        <button
          key={symbol}
          type="button"
          role="radio"
          aria-checked={selectedCurrency === symbol}
          onClick={() => setSelectedCurrency(symbol)}
          className={cn(
            "h-9 rounded-full px-3 text-caption font-medium transition-colors",
            selectedCurrency === symbol ? "bg-surface-3 text-fg" : "text-fg-2 hover:text-fg",
          )}
        >
          {symbol}
        </button>
      ))}
    </div>
  );
}
