import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import Head from 'next/head';
import Link from 'next/link';
import { useConnectModal } from '@rainbow-me/rainbowkit';
import { useAccount } from 'wagmi';
import { ethers } from 'ethers';
import {
  AppShell,
  Badge,
  Breadcrumbs,
  Button,
  ChainDot,
  DetailList,
  DisclosureButton,
  Icon,
  MoreArrow,
  Notice,
  PageTitle,
  SectionHeader,
  Segmented,
  cn,
  moreLinkClass,
} from '@seer-pm/ui-kit';

import QuietLinks from '../../components/site/QuietLinks';
import { useSiteHeader } from '../../components/site/siteHeader';
import { formatDate } from '../../components/futarchyFi/home/parts';
import { getMarketUrl } from '../../utils/urlUtils';
import {
  ERC20_ABI,
  FLM_MANAGER_ABI,
  FULCRUM_TICK_LOWER,
  FULCRUM_TICK_UPPER,
  encodeAddParams,
  encodeDualExitParams,
  encodeExitParams,
  formatTokenAmount,
  getBrowserProvider,
  getFlmConfigBySlug,
  getFlmConfigs,
  getGnosisExplorerAddressUrl,
  getGnosisExplorerTxUrl,
  getReadOnlyGnosisProvider,
  isConfiguredAddress,
  parseTokenAmount,
  shortAddress,
} from '../../utils/flm';

const DEFAULT_DEADLINE_SECONDS = 1800;
const ZERO = ethers.constants.Zero;
const GNOSIS = 100;

const fieldClass = 'h-12 w-full rounded-card bg-surface-2 px-4 font-mono text-ui text-fg shadow-[inset_0_0_0_1px_var(--input-border)] outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--focus)] disabled:opacity-60';

function nextDeadline() {
  return String(Math.floor(Date.now() / 1000) + DEFAULT_DEADLINE_SECONDS);
}

// Pool liquidity is the raw Uniswap-style L, not a token amount
function formatLiquidity(value) {
  return value.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function formatShare(part, total) {
  if (!total.gt(0) || !part.gt(0)) return null;
  const bps = part.mul(10000).div(total).toNumber();
  return bps < 1 ? '<0.01%' : `${(bps / 100).toFixed(2)}%`;
}

async function readOr(contractCall, fallback) {
  try {
    return await contractCall();
  } catch {
    return fallback;
  }
}

function safeParseAmount(value, decimals) {
  try {
    return parseTokenAmount(value, decimals);
  } catch {
    return ZERO;
  }
}

/** An amount field with its unit inside, and the wallet's balance with Max below */
function AmountField({ label, unit, value, onChange, available, onMax }) {
  const id = useId();
  return (
    <div className="grid gap-2">
      <label htmlFor={id} className="text-caption font-medium">{label}</label>
      <div className="flex h-12 items-center gap-2 rounded-card bg-surface-2 px-4 shadow-[inset_0_0_0_1px_var(--input-border)] focus-within:shadow-[inset_0_0_0_2px_var(--focus)]">
        <input
          id={id}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder="0.00"
          className="h-full w-0 min-w-0 flex-1 bg-transparent font-mono text-body outline-none"
        />
        <span className="text-caption text-fg-2">{unit}</span>
      </div>
      {available !== undefined && (
        <p className="flex items-center justify-between gap-3 text-xs text-fg-2">
          <span>In wallet <span className="font-mono tabular-nums text-fg">{available}</span></span>
          {onMax && (
            <button type="button" onClick={onMax} className="h-8 cursor-pointer rounded-full bg-surface-2 px-3 text-caption text-fg hover:bg-surface-3">Max</button>
          )}
        </p>
      )}
    </div>
  );
}

/** A plain field for the advanced settings */
function Field({ label, value, onChange, placeholder = '0', inputMode = 'decimal' }) {
  const id = useId();
  return (
    <div className="grid min-w-0 gap-1.5">
      <label htmlFor={id} className="text-caption text-fg-2">{label}</label>
      <input
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        inputMode={inputMode}
        autoComplete="off"
        className={fieldClass}
      />
    </div>
  );
}

/** Settings most deposits and withdrawals leave alone, folded away */
function Advanced({ children }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div>
      <DisclosureButton open={open} onToggle={() => setOpen(!open)} controls={id}>Advanced settings</DisclosureButton>
      <div id={id} hidden={!open} className="mt-2 grid grid-cols-2 gap-3">
        {children}
      </div>
    </div>
  );
}

/** A figure with its label above, as in the proposal's read */
function Stat({ label, value }) {
  return (
    <div className="grid content-start gap-1">
      <dt className="text-caption text-fg-2">{label}</dt>
      <dd className="m-0 font-mono text-lead tabular-nums [overflow-wrap:anywhere]">{value}</dd>
    </div>
  );
}

function AddressLink({ address }) {
  const href = getGnosisExplorerAddressUrl(address);
  if (!href) return <span className="text-fg-2">Not set</span>;

  return (
    <a href={href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-mono text-link no-underline hover:underline">
      {shortAddress(address)}
      <Icon name="external-link" size={14} />
    </a>
  );
}

function TxStatus({ status }) {
  if (!status.message) return null;

  const href = getGnosisExplorerTxUrl(status.hash);
  const tone = { error: 'neg', success: 'pos' }[status.type] || 'info';

  return (
    <Notice tone={tone}>
      {status.message}
      {href && (
        <>
          {' '}
          <a href={href} target="_blank" rel="noreferrer" className="font-medium text-link">View transaction ↗</a>
        </>
      )}
    </Notice>
  );
}

const panelClass = 'grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4 rounded-card bg-surface p-6 shadow-elev-1';

export default function FlmPage({ config }) {
  const { address } = useAccount();
  const header = useSiteHeader();
  const { openConnectModal } = useConnectModal();
  const [tab, setTab] = useState('add');
  // Set after mount, so the static page and the first render agree
  const [now, setNow] = useState(null);
  const managerConfigured = isConfiguredAddress(config.managerAddress);
  const proposalSourceConfigured = isConfiguredAddress(config.proposalSourceAddress);

  const [deposit, setDeposit] = useState({
    companyAmount: '',
    collateralAmount: '',
    tickLower: String(FULCRUM_TICK_LOWER),
    tickUpper: String(FULCRUM_TICK_UPPER),
    amount0Min: '0',
    amount1Min: '0',
    deadline: '0',
    sqrtPriceX96: '0',
  });

  const [redeem, setRedeem] = useState({
    shares: '',
    recipient: '',
    spotAmount0Min: '0',
    spotAmount1Min: '0',
    spotDeadline: '0',
    yesAmount0Min: '0',
    yesAmount1Min: '0',
    yesDeadline: '0',
    noAmount0Min: '0',
    noAmount1Min: '0',
    noDeadline: '0',
  });

  const [readState, setReadState] = useState({
    loading: false,
    error: null,
    token: {
      symbol: config.token.symbol,
      decimals: config.token.decimals,
      balance: ZERO,
      allowance: ZERO,
    },
    collateral: {
      symbol: config.collateral.symbol,
      decimals: config.collateral.decimals,
      balance: ZERO,
      allowance: ZERO,
    },
    manager: {
      name: 'FLM',
      symbol: 'FLM',
      shareDecimals: 18,
      totalSupply: ZERO,
      walletShares: ZERO,
      spotLiquidity: ZERO,
      conditionalYesLiquidity: ZERO,
      conditionalNoLiquidity: ZERO,
      inConditionalMode: false,
      activeProposal: ethers.constants.AddressZero,
    },
  });

  const [txStatus, setTxStatus] = useState({ type: 'idle', message: '', hash: '' });
  const [pendingAction, setPendingAction] = useState('');

  useEffect(() => {
    if (!address) return;
    setRedeem((current) => current.recipient ? current : { ...current, recipient: address });
  }, [address]);

  useEffect(() => {
    setNow(Math.floor(Date.now() / 1000));
    const deadline = nextDeadline();
    setDeposit((current) => current.deadline !== '0' ? current : { ...current, deadline });
    setRedeem((current) => {
      if (current.spotDeadline !== '0' || current.yesDeadline !== '0' || current.noDeadline !== '0') {
        return current;
      }

      return {
        ...current,
        spotDeadline: deadline,
        yesDeadline: deadline,
        noDeadline: deadline,
      };
    });
  }, []);

  const refreshPositions = useCallback(async () => {
    if (!managerConfigured) {
      setReadState((current) => ({
        ...current,
        loading: false,
        error: null,
      }));
      return;
    }

    setReadState((current) => ({ ...current, loading: true, error: null }));

    try {
      const provider = getReadOnlyGnosisProvider();
      const manager = new ethers.Contract(config.managerAddress, FLM_MANAGER_ABI, provider);
      const companyToken = new ethers.Contract(config.token.address, ERC20_ABI, provider);
      const collateralToken = new ethers.Contract(config.collateral.address, ERC20_ABI, provider);
      const wallet = address || ethers.constants.AddressZero;

      const [
        managerName,
        managerSymbol,
        shareDecimals,
        totalSupply,
        walletShares,
        spotLiquidity,
        conditionalYesLiquidity,
        conditionalNoLiquidity,
        inConditionalMode,
        activeProposal,
        companySymbol,
        companyDecimals,
        companyBalance,
        companyAllowance,
        collateralSymbol,
        collateralDecimals,
        collateralBalance,
        collateralAllowance,
      ] = await Promise.all([
        readOr(() => manager.name(), 'FLM'),
        readOr(() => manager.symbol(), 'FLM'),
        readOr(() => manager.decimals(), 18),
        readOr(() => manager.totalSupply(), ZERO),
        address ? readOr(() => manager.balanceOf(wallet), ZERO) : ZERO,
        readOr(() => manager.spotLiquidity(), ZERO),
        readOr(() => manager.conditionalYesLiquidity(), ZERO),
        readOr(() => manager.conditionalNoLiquidity(), ZERO),
        readOr(() => manager.inConditionalMode(), false),
        readOr(() => manager.activeProposal(), ethers.constants.AddressZero),
        readOr(() => companyToken.symbol(), config.token.symbol),
        readOr(() => companyToken.decimals(), config.token.decimals),
        address ? readOr(() => companyToken.balanceOf(wallet), ZERO) : ZERO,
        address ? readOr(() => companyToken.allowance(wallet, config.managerAddress), ZERO) : ZERO,
        readOr(() => collateralToken.symbol(), config.collateral.symbol),
        readOr(() => collateralToken.decimals(), config.collateral.decimals),
        address ? readOr(() => collateralToken.balanceOf(wallet), ZERO) : ZERO,
        address ? readOr(() => collateralToken.allowance(wallet, config.managerAddress), ZERO) : ZERO,
      ]);

      setReadState({
        loading: false,
        error: null,
        token: {
          symbol: companySymbol,
          decimals: companyDecimals,
          balance: companyBalance,
          allowance: companyAllowance,
        },
        collateral: {
          symbol: collateralSymbol,
          decimals: collateralDecimals,
          balance: collateralBalance,
          allowance: collateralAllowance,
        },
        manager: {
          name: managerName,
          symbol: managerSymbol,
          shareDecimals,
          totalSupply,
          walletShares,
          spotLiquidity,
          conditionalYesLiquidity,
          conditionalNoLiquidity,
          inConditionalMode,
          activeProposal,
        },
      });
    } catch (error) {
      setReadState((current) => ({
        ...current,
        loading: false,
        error: error.message || 'Unable to read liquidity manager position state.',
      }));
    }
  }, [address, config, managerConfigured]);

  useEffect(() => {
    refreshPositions();
  }, [refreshPositions]);

  const amountChecks = useMemo(() => {
    const companyAmount = safeParseAmount(deposit.companyAmount, readState.token.decimals);
    const collateralAmount = safeParseAmount(deposit.collateralAmount, readState.collateral.decimals);
    const shareAmount = safeParseAmount(redeem.shares, readState.manager.shareDecimals);

    return {
      companyAmount,
      collateralAmount,
      shareAmount,
      needsCompanyApproval: companyAmount.gt(0) && readState.token.allowance.lt(companyAmount),
      needsCollateralApproval: collateralAmount.gt(0) && readState.collateral.allowance.lt(collateralAmount),
      hasDepositAmount: companyAmount.gt(0) || collateralAmount.gt(0),
      hasShares: shareAmount.gt(0),
    };
  }, [deposit, readState, redeem.shares]);

  const depositsDisabledInConditionalMode = readState.manager.inConditionalMode;
  const depositActionDisabled = !managerConfigured
    || !address
    || Boolean(pendingAction)
    || !amountChecks.hasDepositAmount
    || amountChecks.needsCompanyApproval
    || amountChecks.needsCollateralApproval
    || depositsDisabledInConditionalMode;
  const approvalActionDisabled = !managerConfigured
    || !address
    || Boolean(pendingAction)
    || depositsDisabledInConditionalMode;

  const updateDeposit = (field, value) => {
    setDeposit((current) => ({ ...current, [field]: value }));
  };

  const updateRedeem = (field, value) => {
    setRedeem((current) => ({ ...current, [field]: value }));
  };

  const runWalletAction = async (actionName, callback) => {
    setPendingAction(actionName);
    setTxStatus({ type: 'info', message: 'Waiting for wallet confirmation.', hash: '' });

    try {
      const provider = await getBrowserProvider();
      const signer = provider.getSigner();
      const tx = await callback(signer);
      setTxStatus({ type: 'info', message: 'Transaction submitted.', hash: tx.hash });
      await tx.wait();
      setTxStatus({ type: 'success', message: 'Transaction confirmed.', hash: tx.hash });
      await refreshPositions();
    } catch (error) {
      setTxStatus({
        type: 'error',
        message: error?.data?.message || error?.reason || error?.message || 'Transaction failed.',
        hash: '',
      });
    } finally {
      setPendingAction('');
    }
  };

  const approveToken = (kind) => {
    const tokenConfig = kind === 'company' ? config.token : config.collateral;
    const amount = kind === 'company' ? amountChecks.companyAmount : amountChecks.collateralAmount;

    return runWalletAction(`approve-${kind}`, async (signer) => {
      if (!managerConfigured) throw new Error('Liquidity manager is not configured.');
      if (amount.lte(0)) throw new Error('Enter an approval amount first.');

      const token = new ethers.Contract(tokenConfig.address, ERC20_ABI, signer);
      return token.approve(config.managerAddress, amount);
    });
  };

  const depositToSpot = () => {
    return runWalletAction('deposit', async (signer) => {
      if (!managerConfigured) throw new Error('Liquidity manager is not configured.');
      if (depositsDisabledInConditionalMode) {
        throw new Error('Cannot deposit while the manager is in conditional mode.');
      }
      if (!amountChecks.hasDepositAmount) throw new Error('Enter a deposit amount first.');
      if (amountChecks.needsCompanyApproval || amountChecks.needsCollateralApproval) {
        throw new Error('Approve the deposit tokens first.');
      }

      const manager = new ethers.Contract(config.managerAddress, FLM_MANAGER_ABI, signer);
      const addData = encodeAddParams({
        tickLower: deposit.tickLower,
        tickUpper: deposit.tickUpper,
        amount0Min: deposit.amount0Min,
        amount1Min: deposit.amount1Min,
        deadline: deposit.deadline,
        sqrtPriceX96: deposit.sqrtPriceX96,
      });

      return manager['depositToSpot(uint256,uint256,bytes)'](
        amountChecks.companyAmount,
        amountChecks.collateralAmount,
        addData
      );
    });
  };

  const redeemShares = () => {
    return runWalletAction('redeem', async (signer) => {
      if (!managerConfigured) throw new Error('Liquidity manager is not configured.');
      if (!amountChecks.hasShares) throw new Error('Enter a share amount first.');
      if (!isConfiguredAddress(redeem.recipient)) throw new Error('Enter a valid recipient address.');

      const manager = new ethers.Contract(config.managerAddress, FLM_MANAGER_ABI, signer);
      const spotExitData = encodeExitParams({
        amount0Min: redeem.spotAmount0Min,
        amount1Min: redeem.spotAmount1Min,
        deadline: redeem.spotDeadline,
      });
      const yesExitData = encodeExitParams({
        amount0Min: redeem.yesAmount0Min,
        amount1Min: redeem.yesAmount1Min,
        deadline: redeem.yesDeadline,
      });
      const noExitData = encodeExitParams({
        amount0Min: redeem.noAmount0Min,
        amount1Min: redeem.noAmount1Min,
        deadline: redeem.noDeadline,
      });

      return manager.redeem(
        amountChecks.shareAmount,
        redeem.recipient,
        false,
        spotExitData,
        encodeDualExitParams(yesExitData, noExitData)
      );
    });
  };

  const proposal = config.activeProposal;
  const { manager, token, collateral } = readState;
  const configured = managerConfigured && proposalSourceConfigured;
  const status = config.status.charAt(0).toUpperCase() + config.status.slice(1);
  const walletShare = formatShare(manager.walletShares, manager.totalSupply);
  // flm.json lists the futarchy.fi organization first and Seer's copy, the one the site shows, last
  const orgHref = `/milestones?company_id=${config.organizationAddresses[config.organizationAddresses.length - 1]}`;
  const closed = now !== null && proposal.closeTimestamp < now;
  const connect = openConnectModal && <Button variant="primary" block onClick={openConnectModal}>Connect wallet</Button>;

  return (
    <AppShell header={header}>
      <Head>
        <title>{`${config.organizationName} Liquidity Manager | Futarchy`}</title>
        <meta
          name="description"
          content={`${config.organizationName} liquidity manager for the ${config.pair} futarchy market pair.`}
        />
        <meta name="robots" content="noindex,nofollow" />
      </Head>

      <Breadcrumbs
        Link={Link}
        items={[
          { label: 'Organizations', href: '/' },
          { label: config.organizationName, href: orgHref },
          { label: 'Liquidity manager' },
        ]}
      />

      <header className="mb-8">
        <p className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-fg-2">
          <b className="font-mono text-ui font-medium text-fg">FLM</b>
          <Badge tone={manager.inConditionalMode ? 'violet' : 'neutral'}>
            {manager.inConditionalMode ? 'Conditional mode' : 'Spot mode'}
          </Badge>
          <ChainDot chainId={GNOSIS} />
          <span>{config.pair}</span>
        </p>
        <PageTitle
          title={`${config.pair} liquidity`}
          lead={`The Futarchy Liquidity Manager keeps ${config.organizationName}'s ${config.pair} liquidity in the spot pool, and moves it into the pass and fail pools while an official proposal trades. Deposit both tokens for LP shares; redeem the shares to withdraw.`}
        />
      </header>

      <div className="grid grid-cols-1 items-start gap-6 md:grid-cols-[minmax(0,1fr)_320px] lg:grid-cols-[minmax(0,1fr)_360px] lg:gap-8">
        <div className="grid min-w-0 gap-12">
          <section aria-labelledby="flm-pool">
            <SectionHeader
              id="flm-pool"
              title="Pool"
              aside={(
                <Button small variant="ghost" onClick={refreshPositions} disabled={!managerConfigured || readState.loading}>
                  {readState.loading ? 'Refreshing…' : 'Refresh'}
                </Button>
              )}
            />
            <div className="grid gap-4 rounded-card bg-surface p-6 shadow-elev-1">
              <dl className="grid grid-cols-2 gap-x-6 gap-y-5 lg:grid-cols-4">
                <Stat label="Total LP shares" value={formatTokenAmount(manager.totalSupply, manager.shareDecimals)} />
                <Stat label="Spot liquidity" value={formatLiquidity(manager.spotLiquidity)} />
                <Stat label="Pass liquidity" value={formatLiquidity(manager.conditionalYesLiquidity)} />
                <Stat label="Fail liquidity" value={formatLiquidity(manager.conditionalNoLiquidity)} />
              </dl>
              <p className="text-xs text-fg-2">Liquidity is the pools&apos; raw liquidity (L), not a token amount.</p>
              {readState.error && <Notice tone="neg">{readState.error}</Notice>}
            </div>
          </section>

          <section aria-labelledby="flm-proposal">
            <SectionHeader
              id="flm-proposal"
              title="Official proposal"
              aside={<span className="text-caption text-fg-2">{closed ? 'Closed' : 'Closes'} {formatDate(proposal.closeTimestamp)}</span>}
            />
            <div className="grid gap-4 rounded-card bg-surface p-6 shadow-elev-1">
              <div className="grid gap-1">
                <b className="font-mono text-ui font-medium">{proposal.label}</b>
                <p className="text-lead leading-snug">{proposal.title}</p>
              </div>
              <DetailList
                className="border-t border-line pt-4"
                rows={[
                  { key: 'market', label: 'Market', value: <AddressLink address={proposal.marketAddress} /> },
                  { key: 'metadata', label: 'Metadata', value: <AddressLink address={proposal.proposalMetadataAddress} /> },
                  { key: 'snapshot', label: 'Snapshot ID', value: <span className="font-mono">{shortAddress(proposal.snapshotId)}</span> },
                ]}
              />
              <p className="flex flex-wrap gap-x-6">
                <Link href={getMarketUrl(proposal.marketAddress)} className={moreLinkClass}>Open the market <MoreArrow /></Link>
                {proposal.snapshotUrl && (
                  <a href={proposal.snapshotUrl} target="_blank" rel="noreferrer" className={moreLinkClass}>Snapshot vote <span aria-hidden>↗</span></a>
                )}
              </p>
            </div>
          </section>

          <section aria-labelledby="flm-contracts">
            <SectionHeader id="flm-contracts" title="Contracts" />
            <div className="rounded-card bg-surface p-6 shadow-elev-1">
              <DetailList
                rows={[
                  { key: 'manager', label: 'Manager', value: <AddressLink address={config.managerAddress} /> },
                  { key: 'source', label: 'Proposal source', value: <AddressLink address={config.proposalSourceAddress} /> },
                  { key: 'active', label: 'Active proposal on chain', value: <AddressLink address={manager.activeProposal} /> },
                  {
                    key: 'status',
                    label: 'Status',
                    value: <Badge tone={configured ? 'pos' : 'warn'}>{configured ? status : 'Pending deployment'}</Badge>,
                  },
                ]}
              />
            </div>
          </section>
        </div>

        <aside aria-label="Manage liquidity" className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3 md:sticky md:top-24">
          <section aria-labelledby="flm-liquidity" className={panelClass}>
            <div className="flex items-center justify-between gap-2">
              <h2 id="flm-liquidity" className="text-lead font-medium">Liquidity</h2>
              <span className="text-xs text-fg-2"><ChainDot chainId={GNOSIS} /></span>
            </div>

            <Segmented
              label="Add or remove liquidity"
              block
              value={tab}
              onChange={setTab}
              options={[{ value: 'add', label: 'Add' }, { value: 'remove', label: 'Remove' }]}
            />

            {!managerConfigured && <Notice tone="warn">This manager is not deployed yet.</Notice>}

            {tab === 'add' ? (
              <>
                {depositsDisabledInConditionalMode && (
                  <Notice tone="warn">Deposits are paused while this manager is in conditional mode.</Notice>
                )}
                <AmountField
                  label={config.token.symbol}
                  unit={config.token.symbol}
                  value={deposit.companyAmount}
                  onChange={(value) => updateDeposit('companyAmount', value)}
                  available={address ? formatTokenAmount(token.balance, token.decimals) : undefined}
                  onMax={() => updateDeposit('companyAmount', ethers.utils.formatUnits(token.balance, token.decimals))}
                />
                <AmountField
                  label={config.collateral.symbol}
                  unit={config.collateral.symbol}
                  value={deposit.collateralAmount}
                  onChange={(value) => updateDeposit('collateralAmount', value)}
                  available={address ? formatTokenAmount(collateral.balance, collateral.decimals) : undefined}
                  onMax={() => updateDeposit('collateralAmount', ethers.utils.formatUnits(collateral.balance, collateral.decimals))}
                />
                <Advanced>
                  <Field label="Tick lower" value={deposit.tickLower} onChange={(value) => updateDeposit('tickLower', value)} inputMode="numeric" />
                  <Field label="Tick upper" value={deposit.tickUpper} onChange={(value) => updateDeposit('tickUpper', value)} inputMode="numeric" />
                  <Field label="Amount0 min" value={deposit.amount0Min} onChange={(value) => updateDeposit('amount0Min', value)} />
                  <Field label="Amount1 min" value={deposit.amount1Min} onChange={(value) => updateDeposit('amount1Min', value)} />
                  <Field label="Deadline" value={deposit.deadline} onChange={(value) => updateDeposit('deadline', value)} inputMode="numeric" />
                  <Field label="sqrtPriceX96" value={deposit.sqrtPriceX96} onChange={(value) => updateDeposit('sqrtPriceX96', value)} inputMode="numeric" />
                </Advanced>

                <TxStatus status={txStatus} />

                {!address ? connect : (
                  <div className="grid gap-2">
                    {(amountChecks.needsCompanyApproval || amountChecks.needsCollateralApproval) && (
                      <div className="grid grid-cols-2 gap-2">
                        {amountChecks.needsCompanyApproval && (
                          <Button
                            variant="secondary"
                            block
                            className={!amountChecks.needsCollateralApproval ? 'col-span-2' : undefined}
                            onClick={() => approveToken('company')}
                            disabled={approvalActionDisabled}
                          >
                            {pendingAction === 'approve-company' ? 'Approving…' : `Approve ${config.token.symbol}`}
                          </Button>
                        )}
                        {amountChecks.needsCollateralApproval && (
                          <Button
                            variant="secondary"
                            block
                            className={!amountChecks.needsCompanyApproval ? 'col-span-2' : undefined}
                            onClick={() => approveToken('collateral')}
                            disabled={approvalActionDisabled}
                          >
                            {pendingAction === 'approve-collateral' ? 'Approving…' : `Approve ${config.collateral.symbol}`}
                          </Button>
                        )}
                      </div>
                    )}
                    <Button variant="primary" block onClick={depositToSpot} disabled={depositActionDisabled}>
                      {depositsDisabledInConditionalMode ? 'Deposits paused' : pendingAction === 'deposit' ? 'Depositing…' : 'Deposit'}
                    </Button>
                    <p className="text-xs text-fg-2">
                      Approved: <span className="font-mono tabular-nums">{formatTokenAmount(token.allowance, token.decimals)}</span> {config.token.symbol}
                      {' · '}
                      <span className="font-mono tabular-nums">{formatTokenAmount(collateral.allowance, collateral.decimals)}</span> {config.collateral.symbol}
                    </p>
                  </div>
                )}
              </>
            ) : (
              <>
                <AmountField
                  label="Shares"
                  unit="LP shares"
                  value={redeem.shares}
                  onChange={(value) => updateRedeem('shares', value)}
                  available={address ? formatTokenAmount(manager.walletShares, manager.shareDecimals) : undefined}
                  onMax={() => updateRedeem('shares', ethers.utils.formatUnits(manager.walletShares, manager.shareDecimals))}
                />
                <Field label="Recipient" value={redeem.recipient} onChange={(value) => updateRedeem('recipient', value)} placeholder="0x…" inputMode="text" />
                <Advanced>
                  <Field label="Spot amount0 min" value={redeem.spotAmount0Min} onChange={(value) => updateRedeem('spotAmount0Min', value)} />
                  <Field label="Spot amount1 min" value={redeem.spotAmount1Min} onChange={(value) => updateRedeem('spotAmount1Min', value)} />
                  <Field label="Pass amount0 min" value={redeem.yesAmount0Min} onChange={(value) => updateRedeem('yesAmount0Min', value)} />
                  <Field label="Pass amount1 min" value={redeem.yesAmount1Min} onChange={(value) => updateRedeem('yesAmount1Min', value)} />
                  <Field label="Fail amount0 min" value={redeem.noAmount0Min} onChange={(value) => updateRedeem('noAmount0Min', value)} />
                  <Field label="Fail amount1 min" value={redeem.noAmount1Min} onChange={(value) => updateRedeem('noAmount1Min', value)} />
                  <Field label="Spot deadline" value={redeem.spotDeadline} onChange={(value) => updateRedeem('spotDeadline', value)} inputMode="numeric" />
                  <Field label="Pass deadline" value={redeem.yesDeadline} onChange={(value) => updateRedeem('yesDeadline', value)} inputMode="numeric" />
                  <Field label="Fail deadline" value={redeem.noDeadline} onChange={(value) => updateRedeem('noDeadline', value)} inputMode="numeric" />
                </Advanced>

                <TxStatus status={txStatus} />

                {!address ? connect : (
                  <Button
                    variant="primary"
                    block
                    onClick={redeemShares}
                    disabled={!managerConfigured || Boolean(pendingAction) || !amountChecks.hasShares}
                  >
                    {pendingAction === 'redeem' ? 'Redeeming…' : 'Redeem'}
                  </Button>
                )}
              </>
            )}
          </section>

          <section aria-labelledby="flm-position" className={panelClass}>
            <h2 id="flm-position" className="text-lead font-medium">Your position</h2>
            {!address ? (
              <p className="rounded-card bg-surface-2 p-4 text-caption text-fg-2">Connect a wallet to see your LP shares and balances.</p>
            ) : (
              <DetailList
                rows={[
                  {
                    key: 'shares',
                    label: 'LP shares',
                    value: (
                      <span className="font-mono">
                        {formatTokenAmount(manager.walletShares, manager.shareDecimals)}
                        {walletShare && <span className="text-fg-2"> · {walletShare} of the pool</span>}
                      </span>
                    ),
                  },
                  { key: 'token', label: `${token.symbol} in wallet`, value: <span className="font-mono">{formatTokenAmount(token.balance, token.decimals)}</span> },
                  { key: 'collateral', label: `${collateral.symbol} in wallet`, value: <span className="font-mono">{formatTokenAmount(collateral.balance, collateral.decimals)}</span> },
                ]}
              />
            )}
          </section>
        </aside>
      </div>

      {config.deployment?.repo && (
        <QuietLinks links={[{ label: "Read the manager's code", href: `https://github.com/${config.deployment.repo}`, external: true }]} />
      )}
    </AppShell>
  );
}

export async function getStaticPaths() {
  return {
    paths: getFlmConfigs().map((config) => ({ params: { org: config.slug } })),
    fallback: false,
  };
}

export async function getStaticProps({ params }) {
  const config = getFlmConfigBySlug(params.org);

  if (!config) {
    return { notFound: true };
  }

  return {
    props: {
      config,
    },
  };
}
