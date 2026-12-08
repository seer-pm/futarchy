/**
 * Why a market may not be what its page shows (useCategoricalMarket warnings,
 * utils/proposalFamily.js reliabilityWarnings), above the market as Seer shows
 * its unofficial-factory and Reality discrepancy alerts. Nothing when there
 * are none.
 */
export default function MarketReliabilityBanner({ warnings }) {
  if (!warnings?.length) return null;
  return (
    <div role="alert" className="mb-8 px-4 py-3 rounded-2xl border-2 border-futarchyGold7 bg-futarchyGold3 text-futarchyGold11 dark:bg-futarchyGold11/20 dark:text-futarchyGold7">
      <p className="text-sm font-semibold">Proceed with caution: this market may not be what it shows</p>
      <ul className="mt-2 pl-5 list-disc space-y-1 text-xs">
        {warnings.map((warning, i) => (
          <li key={`${warning.code}-${i}`} className="wrap-break-word">{warning.message}</li>
        ))}
      </ul>
    </div>
  );
}
