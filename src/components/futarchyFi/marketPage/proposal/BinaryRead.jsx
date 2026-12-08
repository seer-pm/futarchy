import { SectionHeader } from '@seer-pm/ui-kit';
import { gapPct } from '../../../../utils/futarchySignal';
import TwoFutures from '../../home/TwoFutures';
import { useOnChainTwap } from '../showcase/useOnChainTwap';
import SignalReadout, { pricesNote } from './SignalReadout';

/**
 * The read of a pass/fail proposal and its two futures.
 *
 * The lead number follows the lists (services/futarchyHome.js): an open
 * proposal reads its live pool prices; a closed one the TWAP of its ended
 * window, else the hour it closed in, since pools keep trading after close.
 * The TWAP box reads the pools' oracle on chain; when the oracle no longer
 * holds an ended window (Uniswap's buffer is short), it falls back to the
 * candles the lists use.
 *
 * @param summary  useProposalSummary
 * @param live     { yes, no } live pool prices (useLivePoolPrices)
 */
export default function BinaryRead({ config, summary, live, status }) {
    const p = summary.proposal;
    const unit = p.currency || '';
    const twapPools = [
        { key: 'yes', pool: config?.POOL_CONFIG_YES, companyTokenAddress: config?.metadata?.companyTokens?.yes?.wrappedCollateralTokenAddress || null, invert: config?.marketInfo?.invertTwapPoolYes ?? null },
        { key: 'no', pool: config?.POOL_CONFIG_NO, companyTokenAddress: config?.metadata?.companyTokens?.no?.wrappedCollateralTokenAddress || null, invert: config?.marketInfo?.invertTwapPoolNo ?? null },
    ];
    const onChain = useOnChainTwap(p.chainId, p.twapWindow, twapPools);

    const open = status.state === 'active';
    const signal = !open && p.signal?.source !== 'last prices' ? p.signal : null;
    const gap = signal
        ? {
            value: signal.value,
            caption: signal.source === 'TWAP' ? 'TWAP gap, pass minus fail' : 'Gap at close, pass minus fail',
            // The TWAP marker already shows a TWAP lead
            mark: signal.source === 'TWAP' ? null : 'at close',
            note: pricesNote(p.pass, p.fail, unit, signal.source === 'TWAP' ? 'mean over the TWAP window' : 'mean of the hour it closed'),
        }
        : {
            value: gapPct(live.yes, live.no),
            caption: open ? 'Gap now, pass minus fail' : 'Gap, pass minus fail',
            mark: open ? 'now' : 'last',
            note: pricesNote(live.yes, live.no, unit, open ? 'live pool prices' : 'last pool prices'),
        };

    const onChainGap = onChain.prices ? gapPct(onChain.prices[0], onChain.prices[1]) : null;
    const candleGap = onChain.phase === 'ended' && (onChain.error || !onChain.supported) ? p.twap?.gap ?? null : null;
    const twap = {
        phase: onChain.phase,
        startUnix: onChain.startUnix,
        endUnix: onChain.endUnix,
        value: onChainGap ?? candleGap,
        source: onChainGap === null && candleGap !== null ? 'candles' : 'chain',
        error: onChain.error || (!onChain.supported && candleGap === null ? 'unsupported' : null),
    };

    return (
        <>
            <SignalReadout gap={gap} twap={twap} rule={p.rule} />
            <section aria-labelledby="pp-futures" className="mt-12">
                <SectionHeader id="pp-futures" title="Two futures" aside={p.token && p.currency ? <span className="text-caption text-fg-2">{p.currency} per {p.token}</span> : null} />
                <div className="relative rounded-panel bg-surface p-3 md:p-4">
                    {summary.candles?.yes.length && summary.candles?.no.length ? (
                        <TwoFutures proposal={p} candles={summary.candles} />
                    ) : (
                        <p className="py-16 text-center text-ui text-fg-2">
                            {summary.candles ? 'No price history yet: the indexer has no trades in these pools.' : 'Loading price history…'}
                        </p>
                    )}
                </div>
            </section>
        </>
    );
}
