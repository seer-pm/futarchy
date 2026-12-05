import { Button } from '@seer-pm/ui-kit';

/**
 * Takes the place of the outcomes and trade panels while a categorical
 * proposal's family is read (useCategoricalMarket isCategoricalPending): the
 * proposal is known to be categorical, but its answers, chained questions
 * included, are not, so neither the YES/NO panels nor a partial list of
 * answers would be right. When the last read failed it says so; the hook
 * tries again by itself, and Retry does it now.
 */
const CategoricalStatusCard = ({ categorical, title = 'Outcomes' }) => {
  const { familyError, retryFamily } = categorical;
  return (
    <section className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4 rounded-card bg-surface p-6 shadow-elev-1">
      <h2 className="text-lead font-medium">{title}</h2>
      {familyError ? (
        <div role="alert" className="grid justify-items-start gap-2 rounded-card bg-surface-2 p-4 text-caption text-fg-2">
          <p className="text-ui font-medium text-fail">Could not load the market&apos;s answers</p>
          <p className="max-w-md wrap-break-word">{familyError}</p>
          <p>Trying again every few seconds.</p>
          <Button small variant="secondary" onClick={retryFamily}>Retry now</Button>
        </div>
      ) : (
        <div role="status" aria-busy="true" className="grid gap-3">
          <p className="text-caption text-fg-2">Loading the market&apos;s answers…</p>
          <div className="h-12 animate-pulse rounded-card bg-surface-2" />
          <div className="h-12 animate-pulse rounded-card bg-surface-2" />
        </div>
      )}
    </section>
  );
};

export default CategoricalStatusCard;
