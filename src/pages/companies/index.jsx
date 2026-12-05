import { useEffect } from 'react';
import Head from 'next/head';
import { useRouter } from 'next/router';
import { PageLoading } from '../../components/site/PageStates';

// The organizations list moved to the home; keep old /companies links working
// (netlify.toml also 301s it).
export default function CompaniesRedirect() {
  const router = useRouter();

  useEffect(() => {
    router.replace('/');
  }, [router]);

  return (
    <>
      <Head>
        <title>Organizations | Futarchy</title>
        <meta name="robots" content="noindex" />
      </Head>
      <PageLoading />
    </>
  );
}
