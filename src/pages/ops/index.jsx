import Head from 'next/head';
import { AppShell, Notice, PageTitle } from '@seer-pm/ui-kit';
import { useSiteHeader } from '../../components/site/siteHeader';
import OpsActionCard from '../../ops/components/OpsActionCard';
import { opsActions } from '../../ops/actions';

export default function OpsPage() {
  const header = useSiteHeader();

  return (
    <AppShell header={header}>
      <Head>
        <title>Ops Signer | Futarchy</title>
        <meta
          name="description"
          content="Futarchy administrative signer for typed, prechecked owner actions."
        />
        <meta name="robots" content="noindex,nofollow" />
      </Head>

      <header className="mb-8 grid gap-6">
        <div>
          <p className="mb-3 text-caption text-fg-2">Futarchy ops</p>
          <PageTitle
            title="Typed action signer"
            lead="Connect the authorized wallet and sign only repo-backed administrative actions. This page does not accept arbitrary calldata or mutable action definitions."
          />
        </div>
        <Notice title="Safety model" className="max-w-[80ch]">
          Action types, ABIs, target contracts, arguments, required signers, prechecks, and postchecks are defined
          in the repository. Signing is enabled only after wallet, chain, precheck, and simulation gates pass.
        </Notice>
      </header>

      <div className="grid gap-16">
        {opsActions.map((action) => (
          <OpsActionCard key={action.id} action={action} />
        ))}
      </div>
    </AppShell>
  );
}
