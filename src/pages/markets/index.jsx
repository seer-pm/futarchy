import { useEffect } from 'react';
import Head from 'next/head';
import { useRouter } from 'next/router';
import { PageLoading } from '../../components/site/PageStates';

// There is no market index: every market lives at /markets/<address>.
// Send bare /markets visits to the home (netlify.toml also 301s it).
export default function MarketsIndexRedirect() {
  const router = useRouter();

  useEffect(() => {
    router.replace('/');
  }, [router]);

  return (
    <>
      <Head>
        <title>Markets | Futarchy</title>
        <meta name="robots" content="noindex" />
      </Head>
      <PageLoading />
    </>
  );
}
