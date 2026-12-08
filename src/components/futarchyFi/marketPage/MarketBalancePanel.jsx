import { useConnectModal } from '@rainbow-me/rainbowkit';
import { Button, cn, moreLinkClass } from '@seer-pm/ui-kit';
import { formatBalance } from '../../../utils/formatters';
import { useContractConfig } from '../../../hooks/useContractConfig';
import { formatWith } from '../../../utils/precisionFormatter';

const amount = (v) => formatWith(parseFloat(v || '0'), 'balance');

/**
 * One token of the market: the wallet's balance with a link to get more,
 * then its pass and fail tokens. Mergeable is min(pass, fail), what merges
 * back into the token; without it a wallet holding only pass tokens would
 * read as "0 GNO".
 */
function TokenRow({ symbol, wallet, pass, fail, getUrl }) {
    const mergeable = Math.min(parseFloat(pass || 0), parseFloat(fail || 0));
    return (
        <div className="grid gap-1 py-3 first:pt-0 last:pb-0">
            <p className="flex items-baseline justify-between gap-3 text-ui">
                <b className="font-medium">{symbol}</b>
                <a href={getUrl} target="_blank" rel="noopener noreferrer" className="font-mono text-caption tabular-nums text-fg no-underline hover:underline" title={`Get ${symbol}`}>
                    {amount(wallet)} in wallet ↗
                </a>
            </p>
            <p className="flex flex-wrap justify-between gap-x-3 font-mono text-caption tabular-nums">
                <span className="text-pass">Pass {amount(pass)}</span>
                <span className="text-fail">Fail {amount(fail)}</span>
                <span className="text-fg-2" title={`min(pass, fail): the ${symbol} you can merge back`}>{amount(mergeable)} mergeable</span>
            </p>
        </div>
    );
}

function Note({ children, action }) {
    return (
        <div className="grid justify-items-start gap-2 rounded-card bg-surface-2 p-4 text-caption text-fg-2">
            <p>{children}</p>
            {action}
        </div>
    );
}

/** The wallet's tokens in this market, with split and merge */
const MarketBalancePanel = ({
    positions,
    address,
    handleOpenCollateralModal,
    isLoadingPositions = false,
    balanceError = null,
    refetchBalances = null,
    proposalId,
}) => {
    const { config } = useContractConfig(proposalId);
    const { openConnectModal } = useConnectModal();

    const currency = config?.BASE_TOKENS_CONFIG?.currency?.symbol || (Number(config?.chainId) === 1 ? 'USDS' : 'sDAI');
    const company = config?.BASE_TOKENS_CONFIG?.company?.symbol || 'COMPANY';
    const chainId = config?.chainId || 100;
    const urlOf = (token) => token?.getTokenUrl || `https://swap.cow.fi/#/${chainId}/swap/_/${token?.address}`;

    // Outcome positions held unwrapped (ERC1155) cannot be traded or merged here
    const unwrapped = [
        [positions?.currencyYes?.unwrapped, `pass ${currency}`],
        [positions?.currencyNo?.unwrapped, `fail ${currency}`],
        [positions?.companyYes?.unwrapped, `pass ${company}`],
        [positions?.companyNo?.unwrapped, `fail ${company}`],
    ].filter(([v]) => parseFloat(v) > 0);

    const retry = refetchBalances && <button type="button" onClick={refetchBalances} className={cn(moreLinkClass, 'min-h-0 cursor-pointer')}>Try again</button>;

    let body;
    if (!address) {
        body = <Note action={openConnectModal && <Button small variant="secondary" onClick={openConnectModal}>Connect wallet</Button>}>Connect a wallet to see your positions.</Note>;
    } else if (balanceError && !positions?.wxdai) {
        body = <Note action={retry}>Couldn&apos;t load balances: {balanceError || 'RPC connection failed'}</Note>;
    } else if (isLoadingPositions || !positions?.wxdai) {
        body = <div aria-busy="true" aria-label="Loading balances" className="h-28 animate-pulse rounded-card bg-surface-2" />;
    } else {
        body = (
            <>
                {balanceError && <Note action={retry}>Couldn&apos;t refresh balances; showing the last known values.</Note>}
                <div className="divide-y divide-line">
                    <TokenRow symbol={currency} wallet={positions.wxdai} pass={positions.currencyYes?.total} fail={positions.currencyNo?.total} getUrl={urlOf(config?.BASE_TOKENS_CONFIG?.currency)} />
                    <TokenRow symbol={company} wallet={positions.faot} pass={positions.companyYes?.total} fail={positions.companyNo?.total} getUrl={urlOf(config?.BASE_TOKENS_CONFIG?.company)} />
                </div>
                <div className="grid grid-cols-2 gap-2">
                    <Button variant="secondary" onClick={() => handleOpenCollateralModal('add')}>Split</Button>
                    <Button variant="secondary" onClick={() => handleOpenCollateralModal('remove')}>Merge</Button>
                </div>
                {unwrapped.length > 0 && (
                    <p className="text-xs text-fg-2">
                        Held unwrapped, not counted above and not tradable here: {unwrapped.map(([v, label]) => `${formatBalance(v, '')} ${label}`).join(', ')}
                    </p>
                )}
            </>
        );
    }

    return (
        <section aria-labelledby="pp-positions" className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4 rounded-card bg-surface p-6 shadow-elev-1">
            <div className="grid gap-1">
                <h2 id="pp-positions" className="text-lead font-medium">Your positions</h2>
                <p className="text-xs text-fg-2">Split mints pass and fail tokens; merge turns them back.</p>
            </div>
            {body}
        </section>
    );
};

export default MarketBalancePanel;
