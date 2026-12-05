import Link from 'next/link';
import { AppShell, MoreArrow, PageTitle, moreLinkClass } from '@seer-pm/ui-kit';
import { useSiteHeader } from './siteHeader';

/**
 * A page that is still deciding what to show, or about to redirect: the site's
 * header and footer around a spinner, so the bar stays put when the real page
 * replaces it.
 */
export function PageLoading({ label = 'Loading' }) {
  return (
    <AppShell header={useSiteHeader()} mainClassName="grid place-items-center">
      <div role="status" className="grid justify-items-center gap-3 py-24 text-caption text-fg-2">
        <span aria-hidden className="size-8 animate-spin rounded-full border-2 border-violet border-t-transparent motion-reduce:animate-none" />
        {label}
      </div>
    </AppShell>
  );
}

/** A page or market that does not exist, with the way back to the organizations */
export function PageNotFound({ title = 'Page not found', lead = "We couldn't find what you were looking for." }) {
  return (
    <AppShell header={useSiteHeader()}>
      <PageTitle title={title} lead={lead} />
      <Link href="/" className={`${moreLinkClass} mt-6`}>See all organizations <MoreArrow /></Link>
    </AppShell>
  );
}
