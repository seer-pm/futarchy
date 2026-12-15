import { Component, useMemo, useState } from 'react';
import { useAccount, useConfig } from 'wagmi';
import { useConnectModal } from '@rainbow-me/rainbowkit';
import { signIn } from '@seer-pm/sdk/sign-in';
import { Discussion, createDiscussionsClient, userFromAddress } from '@seer-pm/discussions';
import { Button, SectionHeader } from '@seer-pm/ui-kit';

// Seer hosts the comments, so a proposal's thread is the same one Seer would
// show for that address, and a Seer sign-in token works for it
const SEER_URL = 'https://app.seer.pm';
const TOKEN_KEY = 'seer-discussions-token';

/** The saved Seer token when it belongs to `address` and has not expired, else ''. */
function savedToken(address) {
  if (!address || typeof window === 'undefined') return '';
  try {
    const saved = JSON.parse(window.localStorage.getItem(TOKEN_KEY) || 'null');
    if (saved?.address !== address.toLowerCase()) return '';
    const { exp } = JSON.parse(atob(saved.token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    // A minute of margin so a post does not fail on a token about to expire
    return exp * 1000 > Date.now() + 60_000 ? saved.token : '';
  } catch {
    return '';
  }
}

function DiscussionButton({ children, variant = 'primary', isLoading, type = 'button', disabled, onClick }) {
  return (
    <Button variant={variant === 'secondary' ? 'secondary' : 'primary'} small type={type} disabled={disabled || isLoading} aria-busy={isLoading || undefined} onClick={onClick}>
      {children}
    </Button>
  );
}

class CommentsBoundary extends Component {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error) { console.error('[ProposalComments]', error); }
  render() {
    return this.state.failed
      ? <p className="text-sm text-fg-2">Comments could not load. <a className="text-link underline" href={this.props.seerHref} target="_blank" rel="noopener noreferrer">Open them on Seer</a>.</p>
      : this.props.children;
  }
}

/**
 * Seer's comments for a proposal. For a categorical proposal pass the root
 * proposal, so every answer shares one thread. Reading needs no wallet;
 * posting asks the wallet to sign in to Seer once an hour.
 */
const ProposalComments = ({ proposalAddress, chainId }) => {
  const { address, chainId: walletChainId, isConnected } = useAccount();
  const wagmiConfig = useConfig();
  const { openConnectModal } = useConnectModal();
  // Bumped after a sign-in to render again with the new token
  const [, setSignInCount] = useState(0);
  const token = savedToken(address);

  const marketId = proposalAddress?.toLowerCase();
  const client = useMemo(() => marketId && createDiscussionsClient({
    baseUrl: SEER_URL,
    marketId,
    chainId,
    getAccessToken: () => savedToken(address),
  }), [marketId, chainId, address]);

  if (!client) return null;

  const requestConnect = async () => {
    if (!isConnected || !address || !walletChainId) {
      openConnectModal?.();
      return;
    }
    try {
      const { token: newToken } = await signIn({ address, chainId: walletChainId, endpoint: `${SEER_URL}/.netlify/functions/sign-in` }, wagmiConfig);
      window.localStorage.setItem(TOKEN_KEY, JSON.stringify({ address: address.toLowerCase(), token: newToken }));
      setSignInCount((n) => n + 1);
    } catch (error) {
      // A rejected signature leaves the reader signed out; onRequestConnect must not reject
      console.warn('[ProposalComments] Seer sign-in failed', error);
    }
  };

  return (
    <section id="pp-comments-section" aria-labelledby="pp-comments" className="mt-12 scroll-mt-24">
      <SectionHeader id="pp-comments" title="Comments" />
      <CommentsBoundary seerHref={SEER_URL}>
        <Discussion
          client={client}
          user={token ? userFromAddress(address) : null}
          onRequestConnect={requestConnect}
          components={{ Button: DiscussionButton }}
          className="rounded-card shadow-elev-1"
        />
      </CommentsBoundary>
    </section>
  );
};

export default ProposalComments;
