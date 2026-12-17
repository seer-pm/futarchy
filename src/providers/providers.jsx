"use client";

import React from "react";
import {
  RainbowKitProvider,
  connectorsForWallets,
  darkTheme,
  Theme,
} from "@rainbow-me/rainbowkit";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { WagmiProvider, createConfig, createConnector } from "wagmi";
import { injected } from "wagmi/connectors";
import { mainnet, gnosis } from "wagmi/chains";
import {
  metaMaskWallet,
  walletConnectWallet,
  trustWallet,
  rainbowWallet,
  safeWallet,
  injectedWallet,
} from '@rainbow-me/rainbowkit/wallets';
import SafeAutoConnector from '../components/futarchyFi/SafeAutoConnector';
import RecentWalletReconnector from '../components/futarchyFi/RecentWalletReconnector';
import { rpcTransport } from '../utils/rpcClient';
import { SubgraphRefreshProvider } from '../contexts/SubgraphRefreshContext';

const chains = [mainnet, gnosis];
const projectId = "76fa3deb89f7aa56f09cf1ac472eccb4";

// Enhanced app metadata for better mobile wallet recognition
const appMetadata = {
  appName: 'Futarchy',
  projectId,
  chains,
  metadata: {
    name: 'Futarchy',
    description: 'Decentralized prediction markets platform',
    url: typeof window !== 'undefined' ? window.location.origin : 'https://futarchy.seer.pm',
    icons: [
      typeof window !== 'undefined' ? `${window.location.origin}/assets/favicon.svg` : 'https://futarchy.seer.pm/assets/favicon.svg'
    ],
  }
};

// RainbowKit's MetaMask entry drives window.ethereum through the MetaMask SDK
// whenever that object claims `isMetaMask`, and other extensions claim it too
// (Rabby does, and then answers every request meant for MetaMask). On desktop
// the MetaMask extension announces itself over EIP-6963 (rdns io.metamask) and
// wagmi builds a connector for exactly that provider, so the SDK connector is
// dropped there. It stays on mobile, where it deep-links into the MetaMask app,
// and on desktops with nothing claiming MetaMask, where it shows the QR flow.
const isMobileDevice = () => typeof navigator !== 'undefined' && (
  /android|iphone|ipad|ipod/i.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
);

const eip6963MetaMaskWallet = (params) => {
  const wallet = metaMaskWallet(params);
  if (wallet.qrCode || isMobileDevice()) return wallet;
  return { ...wallet, hidden: () => true };
};

// A wallet's own in-app browser on a phone (Ambire, Rabby, Coinbase...)
// injects its provider, but RainbowKit's mobile list shows only the wallets
// configured here, not the ones announced over EIP-6963 as on desktop. So a
// phone with an injected provider gets it as Browser Wallet.
//
// It connects with eth_requestAccounts alone. wagmi's injected connector first
// asks for wallet_requestPermissions to show an account picker
// (shimDisconnect), and Ambire Mobile never answers that request, so the tap
// did nothing.
const mobileInjectedWallet = () => {
  const wallet = injectedWallet();
  if (!(isMobileDevice() && typeof window !== 'undefined' && window.ethereum)) return { ...wallet, hidden: () => true };
  return {
    ...wallet,
    createConnector: (walletDetails) => createConnector((config) => ({
      ...injected({ shimDisconnect: false })(config),
      ...walletDetails,
    })),
  };
};

// Configure wallets with better mobile support
const connectors = connectorsForWallets([
  {
    groupName: 'Popular',
    wallets: [
      ({ chains, projectId }) => safeWallet({
        chains,
        projectId,
        allowedDomains: [/gnosis-safe.io$/, /app.safe.global$/, /.*\.trycloudflare\.com$/, /.*\.ngrok-free\.app$/, /.*\.ngrok\.io$/],
      }),
      mobileInjectedWallet,
      eip6963MetaMaskWallet,
      walletConnectWallet,
      trustWallet,
      rainbowWallet,
    ]
  }
], appMetadata);

// Create a new QueryClient instance
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 1000 * 60 * 5, // 5 minutes
      retry: 2,
    },
  },
});

// The configured endpoint first, public ones behind it, with JSON-RPC
// batching; reverts never move a request to another endpoint. See
// utils/rpcClient.js.
const ethereumTransport = rpcTransport(mainnet.id);
const gnosisTransport = rpcTransport(gnosis.id);

// Create a new WagmiConfig instance
const wagmiConfig = createConfig({
  connectors,
  chains,
  transports: {
    [mainnet.id]: ethereumTransport,
    [gnosis.id]: gnosisTransport,

  },
  // Defer rehydration of the persisted connection to a post-mount effect so the
  // first client render matches the server HTML (avoids hydration mismatches).
  ssr: true,
});

const customTheme = {
  blurs: {
    modalOverlay: 'small',
  },
  colors: {
    accentColor: '#1F1F1F',
    accentColorForeground: '#FFFFFF',
    modalBackground: '#FFFFFF',
    modalText: '#1F1F1F',
  },
  fonts: {
    body: 'Oxanium, sans-serif',
  },
  radii: {
    modal: '8px',
    connectButton: '8px',
    menuButton: '8px',
  },
};

const Providers = ({ children }) => {
  return (
    <WagmiProvider config={wagmiConfig} reconnectOnMount={false}>
      <QueryClientProvider client={queryClient}>
        <RainbowKitProvider
          chains={chains}
          locale="en-US"
          modalSize="compact"
          theme={darkTheme({
            borderRadius: 'small',
            fontStack: 'system',
            overlayBlur: 'small',
            accentColor: '#1F1F1F',
          })}
          showRecentTransactions={true}
          appInfo={{
            appName: 'Futarchy',
            learnMoreUrl: '#',
            disclaimer: () => (
              <div style={{ padding: '16px', textAlign: 'center' }}>
                <p style={{ margin: 0, fontSize: '14px', color: '#666' }}>
                  By connecting your wallet, you agree to our terms and acknowledge the risks of using prediction markets.
                </p>
              </div>
            ),
          }}
          initialChain={gnosis}
          coolMode={false}
        >
          <RecentWalletReconnector />
          <SafeAutoConnector />
          <SubgraphRefreshProvider>
            {children}
          </SubgraphRefreshProvider>
        </RainbowKitProvider>
      </QueryClientProvider>
    </WagmiProvider>
  );
};

export default Providers;
