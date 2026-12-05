import { describeMarketStatus, resolveMarketStatus } from '../../../../utils/proposalLifecycle';

/**
 * The market's status (utils/proposalLifecycle.js). A categorical market
 * chained over follow-up questions is won by the answer that won the last
 * question; while that question is open the market has no winner yet.
 */
export function useProposalStatus(config, timing, categorical) {
  const proposalStatus = resolveMarketStatus({
    ...config?.marketInfo,
    endTime: config?.marketInfo?.endTime || timing.marketEndTime,
  });
  const family = categorical?.resolution;
  const familyWinner = family?.winner?.node?.parent ? family.winner.label : null;
  if (family?.pending) {
    return { ...proposalStatus, state: 'awaiting_resolution', outcome: null, answer: null, showCountdown: false, ...describeMarketStatus('awaiting_resolution') };
  }
  if (familyWinner) {
    return { ...proposalStatus, outcome: null, answer: familyWinner, ...describeMarketStatus('resolved', null, familyWinner) };
  }
  return proposalStatus;
}

/** The badge the page shows for a status: the design's words, with the answer of a categorical winner */
export function statusBadge(status) {
  if (status.state === 'resolved') {
    if (status.outcome === 'yes') return { word: 'Passed', tone: 'pass' };
    if (status.outcome === 'no') return { word: 'Rejected', tone: 'fail' };
    if (status.outcome === 'invalid') return { word: 'Invalid', tone: 'neutral' };
    return { word: status.answer ? `Won: ${status.answer}` : 'Resolved', tone: 'neutral' };
  }
  if (status.state === 'awaiting_resolution') return { word: 'Closed, awaiting answer', tone: 'neutral' };
  return { word: 'Open', tone: 'violet' };
}
