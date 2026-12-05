import { useEffect, useState } from 'react';
import Head from 'next/head';
import { PageLoading, PageNotFound } from '../components/site/PageStates';

// Match /market/<addr>, /markets/<addr>, /market/<addr>/, optional trailing slash
// and preserve any query string / hash.
const MARKET_PATH = /^\/markets?\/(0x[0-9a-fA-F]{40})\/?$/;

// Retired routes that should land on the home. netlify.toml 301s
// these on the deployed site; this covers any other static host.
const LEGACY_COMPANY_LIST_PATH = /^\/gnosis\/milestones(\/.*)?$/;

export default function Custom404() {
  const [redirecting, setRedirecting] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (LEGACY_COMPANY_LIST_PATH.test(window.location.pathname)) {
      setRedirecting(true);
      window.location.replace('/');
      return;
    }
    const m = window.location.pathname.match(MARKET_PATH);
    if (!m) return;

    const address = m[1];
    const search = window.location.search || '';
    const hash = window.location.hash || '';
    const sep = search ? '&' : '?';
    setRedirecting(true);
    window.location.replace(`/market${search}${sep}proposalId=${address}${hash}`);
  }, []);

  return (
    <>
      <Head>
        <title>{redirecting ? 'Loading market…' : 'Page not found'} — Futarchy</title>
        <meta name="robots" content="noindex" />
      </Head>
      {redirecting ? <PageLoading label="Loading…" /> : <PageNotFound />}
    </>
  );
}
