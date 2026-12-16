import { describeMarketStatus, resolveMarketStatus } from '../../../../utils/proposalLifecycle';
import { useRealityAnswer } from './useRealityAnswer';

/**
 * The market's status (utils/proposalLifecycle.js). A categorical market
 * chained over follow-up questions is won by the answer that won the last
 * question; while that question is open the market has no winner yet. The
 * family is read again while the page is open and the config only on load,
 * so a family that resolved since then decides the root's winner too.
 * reality is the answer its Reality question holds (useRealityAnswer), null
 * once the market is resolved.
 */
export function useProposalStatus(config, timing, categorical) {
  const proposalStatus = resolveMarketStatus({
    ...config?.marketInfo,
    endTime: config?.marketInfo?.endTime || timing.marketEndTime,
  });
  const family = categorical?.resolution;
  const winner = family?.winner && (family.winner.node?.parent || proposalStatus.state !== 'resolved') ? family.winner : null;
  let status = proposalStatus;
  if (family?.pending) {
    status = { ...proposalStatus, state: 'awaiting_resolution', outcome: null, answer: null, showCountdown: false, ...describeMarketStatus('awaiting_resolution') };
  } else if (winner) {
    // The last paid slot is INVALID when its index is past the answers
    const last = family.paid[family.paid.length - 1];
    const invalid = last.index === last.node.proposal.outcomes.length;
    const answer = invalid ? null : winner.label;
    const outcome = invalid ? 'invalid' : null;
    status = { ...proposalStatus, state: 'resolved', outcome, answer, showCountdown: false, ...describeMarketStatus('resolved', outcome, answer) };
  }
  const reality = useRealityAnswer(config, categorical, status);
  // Reported on-chain since the config was read
  if (reality?.reported?.resolved && status.state !== 'resolved') {
    return {
      ...resolveMarketStatus({
        ...config?.marketInfo,
        endTime: config?.marketInfo?.endTime || timing.marketEndTime,
        onChainResolution: reality.reported,
      }),
      reality: null,
    };
  }
  return { ...status, reality };
}

/**
 * The badge the page shows for a status: the design's words, with the answer
 * of a categorical winner. While Reality holds an answer the market has not
 * resolved by yet, Seer's words for where that answer stands (STATUS_TEXTS in
 * seer-pm/demo packages/seer-pm-sdk/src/market-texts.ts).
 */
export function statusBadge(status) {
  if (status.state === 'resolved') {
    if (status.outcome === 'yes') return { word: 'Passed', tone: 'pass' };
    if (status.outcome === 'no') return { word: 'Rejected', tone: 'fail' };
    if (status.outcome === 'invalid') return { word: 'Invalid', tone: 'neutral' };
    return { word: status.answer ? `Won: ${status.answer}` : 'Resolved', tone: 'neutral' };
  }
  const reality = status.reality;
  if (reality?.pendingArbitration) return { word: 'In dispute', tone: 'neutral' };
  // Final as "answered too soon": resolve() reverts until the question is reopened
  if (reality?.final && reality.tooSoon) return { word: 'Needs reopening', tone: 'neutral' };
  if (reality?.final) return { word: 'Pending execution', tone: 'neutral' };
  if (reality) return { word: 'Waiting for answer', tone: 'neutral' };
  if (status.state === 'awaiting_resolution') return { word: 'Closed, awaiting answer', tone: 'neutral' };
  return { word: 'Open', tone: 'violet' };
}
