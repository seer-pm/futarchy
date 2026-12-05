import { useCallback, useEffect, useMemo, useState } from 'react';
import { useConnectModal } from '@rainbow-me/rainbowkit';
import {
  useAccount,
  useChainId,
  usePublicClient,
  useSwitchChain,
  useWaitForTransactionReceipt,
  useWriteContract,
} from 'wagmi';
import { Badge, Button, ChainDot, DetailList, Icon, Notice, SectionHeader, cn } from '@seer-pm/ui-kit';
import { addressesEqual, formatValue, getErrorMessage, shortAddress } from '../utils';

const panelClass = 'grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4 rounded-card bg-surface p-6 shadow-elev-1';

/** A full value in mono, linked to the explorer when it has a page there */
function Value({ children, href }) {
  const text = <span className="font-mono text-caption">{children}</span>;
  if (!href) return text;
  return (
    <a href={href} target="_blank" rel="noreferrer" className="inline-flex items-start gap-1 text-link no-underline hover:underline">
      {text}
      <Icon name="external-link" size={14} className="mt-0.5 shrink-0" />
    </a>
  );
}

/** One check: what it reads, what it found, and whether it passed */
function CheckRow({ label, state, detail, code = false }) {
  const [tone, text] = state === 'pass' ? ['pos', 'Pass'] : state === 'fail' ? ['neg', 'Fail'] : ['neutral', 'Pending'];

  return (
    <li className="flex min-w-0 items-start justify-between gap-4 py-3 first:pt-0 last:pb-0">
      <div className="grid min-w-0 gap-1">
        <p className="text-ui font-medium">{label}</p>
        {detail && <p className={cn('text-xs text-fg-2 [overflow-wrap:anywhere]', code && 'font-mono')}>{detail}</p>}
      </div>
      <Badge tone={tone}>{text}</Badge>
    </li>
  );
}

export default function OpsActionCard({ action }) {
  const { address, isConnected } = useAccount();
  const { openConnectModal } = useConnectModal();
  const chainId = useChainId();
  const publicClient = usePublicClient({ chainId: action.chainId });
  const { switchChainAsync, isPending: isSwitching } = useSwitchChain();
  const { writeContract, data: hash, error: writeError, isPending: isWritePending } = useWriteContract();
  const { isLoading: isReceiptLoading, isSuccess: isReceiptSuccess } = useWaitForTransactionReceipt({
    hash,
    chainId: action.chainId,
  });

  const [checks, setChecks] = useState({
    loading: true,
    registryOwner: null,
    factoryProposal: null,
    postcheck: null,
    error: null,
  });
  const [simulation, setSimulation] = useState({ status: 'idle', error: null });

  const connectedSignerOk = useMemo(
    () => addressesEqual(address, action.requiredSigner),
    [address, action.requiredSigner]
  );
  const chainOk = chainId === action.chainId;

  const loadChecks = useCallback(async () => {
    if (!publicClient) return;

    setChecks((current) => ({ ...current, loading: true, error: null }));

    try {
      const owner = await publicClient.readContract({
        address: action.reads.registryOwner.address,
        abi: action.reads.registryOwner.abi,
        functionName: action.reads.registryOwner.functionName,
      });

      const marketsCount = await publicClient.readContract({
        address: action.reads.factoryProposal.address,
        abi: action.reads.factoryProposal.abi,
        functionName: action.reads.factoryProposal.countFunctionName,
      });

      let proposalAddress = null;
      let proposalError = null;
      if (BigInt(marketsCount) > action.reads.factoryProposal.args[0]) {
        try {
          proposalAddress = await publicClient.readContract({
            address: action.reads.factoryProposal.address,
            abi: action.reads.factoryProposal.abi,
            functionName: action.reads.factoryProposal.functionName,
            args: action.reads.factoryProposal.args,
          });
        } catch (error) {
          proposalError = getErrorMessage(error);
        }
      }

      const postcheckResult = await publicClient.readContract({
        address: action.reads.postcheck.address,
        abi: action.reads.postcheck.abi,
        functionName: action.reads.postcheck.functionName,
        args: action.reads.postcheck.args,
      });
      const [linkedId, linkedExists] = postcheckResult;

      setChecks({
        loading: false,
        registryOwner: {
          value: owner,
          pass: addressesEqual(owner, action.reads.registryOwner.expected),
        },
        factoryProposal: {
          marketsCount,
          value: proposalAddress,
          error: proposalError,
          pass: addressesEqual(proposalAddress, action.reads.factoryProposal.expected),
        },
        postcheck: {
          id: linkedId,
          exists: linkedExists,
          pass: Boolean(linkedExists && BigInt(linkedId) === action.reads.postcheck.expected.id),
        },
        error: null,
      });
    } catch (error) {
      setChecks({
        loading: false,
        registryOwner: null,
        factoryProposal: null,
        postcheck: null,
        error: getErrorMessage(error),
      });
    }
  }, [action, publicClient]);

  useEffect(() => {
    loadChecks();
  }, [loadChecks, isReceiptSuccess]);

  const prechecksPass = Boolean(checks.registryOwner?.pass && checks.factoryProposal?.pass);
  const actionComplete = Boolean(checks.postcheck?.pass);
  const canSimulate = Boolean(isConnected && connectedSignerOk && chainOk && prechecksPass && !actionComplete && publicClient);

  useEffect(() => {
    let cancelled = false;

    async function simulate() {
      if (!canSimulate) {
        setSimulation({ status: 'idle', error: null });
        return;
      }

      setSimulation({ status: 'loading', error: null });
      try {
        await publicClient.simulateContract({
          address: action.target,
          abi: action.abi,
          functionName: action.functionName,
          args: action.args,
          account: address,
        });
        if (!cancelled) setSimulation({ status: 'success', error: null });
      } catch (error) {
        if (!cancelled) setSimulation({ status: 'error', error: getErrorMessage(error) });
      }
    }

    simulate();
    return () => {
      cancelled = true;
    };
  }, [action, address, canSimulate, publicClient]);

  const disabledReason = useMemo(() => {
    if (actionComplete) return 'Action already complete';
    if (!isConnected) return 'Connect wallet';
    if (!chainOk) return 'Switch to Gnosis Chain';
    if (!connectedSignerOk) return 'Connected wallet is not the required signer';
    if (checks.loading) return 'Loading checks';
    if (checks.error) return 'Checks failed';
    if (!prechecksPass) return 'Prechecks must pass';
    if (simulation.status === 'loading') return 'Simulating transaction';
    if (simulation.status !== 'success') return 'Simulation must pass';
    return '';
  }, [
    actionComplete,
    chainOk,
    checks.error,
    checks.loading,
    connectedSignerOk,
    isConnected,
    prechecksPass,
    simulation.status,
  ]);

  const handleSwitchChain = async () => {
    await switchChainAsync({ chainId: action.chainId });
  };

  const handleSign = () => {
    writeContract({
      address: action.target,
      abi: action.abi,
      functionName: action.functionName,
      args: action.args,
      chainId: action.chainId,
    });
  };

  const headingId = `ops-${action.id}`;
  const signing = isWritePending || isReceiptLoading;

  return (
    <section data-ops-action-card aria-labelledby={headingId} className="min-w-0">
      <SectionHeader
        id={headingId}
        title={action.title}
        aside={<Button small variant="ghost" onClick={loadChecks} disabled={checks.loading}>{checks.loading ? 'Checking…' : 'Refresh'}</Button>}
      />
      <p className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-fg-2">
        <Badge tone={actionComplete ? 'pos' : 'warn'}>{actionComplete ? 'Complete' : 'Pending'}</Badge>
        <ChainDot chainId={action.chainId} />
        <span className="font-mono">{action.targetLabel}.{action.functionName}</span>
      </p>
      <p className="mb-6 max-w-[70ch] text-ui text-fg-2">{action.description}</p>

      <div className="grid grid-cols-1 items-start gap-6 md:grid-cols-[minmax(0,1fr)_320px] lg:grid-cols-[minmax(0,1fr)_360px] lg:gap-8">
        <div className="grid min-w-0 gap-6">
          <div className={panelClass}>
            <h3 className="text-lead font-medium">Transaction</h3>
            <DetailList
              rows={[
                {
                  key: 'contract',
                  label: 'Contract',
                  value: <Value href={action.explorerLinks.target}>{action.targetLabel} {action.target}</Value>,
                },
                { key: 'function', label: 'Function', value: <Value>{action.functionName}</Value> },
                ...action.displayArgs.map((arg) => ({ key: arg.label, label: arg.label, value: <Value>{arg.value}</Value> })),
                {
                  key: 'signer',
                  label: 'Required signer',
                  value: <Value href={action.explorerLinks.requiredSigner}>{action.requiredSigner}</Value>,
                },
              ]}
            />
          </div>

          <div className={panelClass}>
            <h3 className="text-lead font-medium">Checks</h3>
            <ul className="divide-y divide-line">
              <CheckRow
                label="Registry owner"
                state={checks.registryOwner?.pass ? 'pass' : checks.registryOwner ? 'fail' : 'pending'}
                code={Boolean(checks.registryOwner)}
                detail={
                  checks.registryOwner
                    ? `owner() = ${checks.registryOwner.value}`
                    : 'Reads SnapshotLinkRegistry.owner()'
                }
              />
              <CheckRow
                label="Factory id points to expected market"
                state={checks.factoryProposal?.pass ? 'pass' : checks.factoryProposal ? 'fail' : 'pending'}
                code={Boolean(checks.factoryProposal)}
                detail={
                  checks.factoryProposal
                    ? checks.factoryProposal.value
                      ? `proposals(${formatValue(action.reads.factoryProposal.args[0])}) = ${checks.factoryProposal.value}`
                      : `marketsCount() = ${formatValue(checks.factoryProposal.marketsCount)}; expected id is not available yet`
                    : 'Verifies the FutarchyFactory id before enabling signing'
                }
              />
              <CheckRow
                label="Snapshot link postcheck"
                state={checks.postcheck?.pass ? 'pass' : checks.postcheck ? 'fail' : 'pending'}
                code={Boolean(checks.postcheck)}
                detail={
                  checks.postcheck
                    ? `getFutarchyId(snapshotId) = (${formatValue(checks.postcheck.id)}, ${formatValue(checks.postcheck.exists)})`
                    : 'Reads the current SnapshotLinkRegistry mapping'
                }
              />
              <CheckRow
                label="Simulation"
                state={
                  simulation.status === 'success'
                    ? 'pass'
                    : simulation.status === 'error'
                      ? 'fail'
                      : 'pending'
                }
                detail={
                  simulation.status === 'success'
                    ? 'Transaction simulation passed for the connected signer'
                    : simulation.error || 'Simulation runs only after wallet, chain, and prechecks pass'
                }
              />
            </ul>
            {checks.error && <Notice tone="neg">{checks.error}</Notice>}
          </div>
        </div>

        <aside aria-label={`Sign: ${action.title}`} className={`${panelClass} md:sticky md:top-24`}>
          <div className="grid gap-1">
            <h3 className="text-lead font-medium">Sign</h3>
            <p className="text-xs text-fg-2">
              Sends only the decoded transaction shown here. It never builds calldata from user input.
            </p>
          </div>
          <DetailList
            rows={[
              {
                key: 'connected',
                label: 'Connected',
                value: isConnected
                  ? <Badge tone={connectedSignerOk ? 'pos' : 'neg'}><span className="font-mono">{shortAddress(address)}</span></Badge>
                  : <span className="text-fg-2">Not connected</span>,
              },
              {
                key: 'required',
                label: 'Required',
                value: <Value href={action.explorerLinks.requiredSigner}>{shortAddress(action.requiredSigner)}</Value>,
              },
            ]}
          />

          {!isConnected ? (
            openConnectModal && <Button variant="primary" block onClick={openConnectModal}>Connect wallet</Button>
          ) : !chainOk ? (
            <Button variant="primary" block onClick={handleSwitchChain} disabled={isSwitching}>
              {isSwitching ? 'Switching…' : `Switch to ${action.chainName}`}
            </Button>
          ) : (
            <Button variant="primary" block onClick={handleSign} disabled={Boolean(disabledReason) || signing}>
              {signing ? 'Waiting for wallet…' : 'Sign transaction'}
            </Button>
          )}

          {isConnected && disabledReason && <Notice>{disabledReason}</Notice>}
          {writeError && <Notice tone="neg">{getErrorMessage(writeError)}</Notice>}
          {hash && (
            <Notice tone="pos" title="Transaction submitted">
              <a href={`https://gnosisscan.io/tx/${hash}`} target="_blank" rel="noreferrer" className="font-mono text-xs text-link">
                {hash}
              </a>
              <p className="mt-1 text-xs">{isReceiptSuccess ? 'Receipt confirmed. Postcheck refreshed.' : 'Waiting for receipt.'}</p>
            </Notice>
          )}
        </aside>
      </div>
    </section>
  );
}
