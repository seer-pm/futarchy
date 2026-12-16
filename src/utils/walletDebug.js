// TEMPORARY diagnostic for the phone Browser Wallet (Ambire's in-app browser).
// Not for merging. Shows on screen what the page sees of the injected wallet,
// every request the Browser Wallet connector sends, and errors RainbowKit
// swallows, so a screenshot from the phone tells where connecting stops.
import { createConnector } from 'wagmi';
import { injected } from 'wagmi/connectors';

let panel = null;
const pending = [];
const t0 = typeof performance !== 'undefined' ? performance.now() : 0;

function short(value) {
  try {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    return text && text.length > 160 ? `${text.slice(0, 160)}…` : text;
  } catch {
    return String(value);
  }
}

function show(line) {
  if (!panel) {
    pending.push(line);
    return;
  }
  const row = document.createElement('div');
  row.textContent = line;
  panel.appendChild(row);
  panel.scrollTop = panel.scrollHeight;
}

export function walletLog(...parts) {
  show(`${((performance.now() - t0) / 1000).toFixed(1)}s ${parts.map(short).join(' ')}`);
}

function mountPanel() {
  if (panel || typeof document === 'undefined' || !document.body) return;
  panel = document.createElement('div');
  panel.setAttribute('style', 'position:fixed;left:0;right:0;top:0;max-height:35vh;overflow:auto;z-index:2147483647;background:rgba(0,0,0,.85);color:#7CFC9A;font:11px/1.35 monospace;padding:6px;white-space:pre-wrap;word-break:break-all;pointer-events:none');
  document.body.appendChild(panel);
  pending.splice(0).forEach(show);
}

function describe(ethereum) {
  if (!ethereum) return 'none';
  return {
    isMetaMask: !!ethereum.isMetaMask,
    isAmbire: !!ethereum.isAmbire,
    providers: Array.isArray(ethereum.providers) ? ethereum.providers.length : 0,
    chainId: ethereum.chainId,
  };
}

if (typeof window !== 'undefined') {
  walletLog('UA', navigator.userAgent);
  walletLog('window.ethereum at load', describe(window.ethereum), 'RNWebView', !!window.ReactNativeWebView);
  window.addEventListener('eip6963:announceProvider', (event) => walletLog('6963 announce', event.detail?.info?.rdns, event.detail?.info?.name));
  window.addEventListener('error', (event) => walletLog('window error', event.message));
  window.addEventListener('unhandledrejection', (event) => walletLog('unhandled', event.reason?.code, event.reason?.message || event.reason));
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountPanel);
  else setTimeout(mountPanel);
}

// The injected provider with every request logged, read from window.ethereum
// when used rather than once at load
function loggedProvider() {
  const ethereum = window.ethereum;
  if (!ethereum) return undefined;
  return new Proxy(ethereum, {
    get(target, prop) {
      const value = Reflect.get(target, prop);
      if (prop !== 'request') return typeof value === 'function' ? value.bind(target) : value;
      return async (args) => {
        walletLog('→', args?.method, args?.params ?? '');
        try {
          const result = await value.call(target, args);
          walletLog('←', args?.method, result);
          return result;
        } catch (error) {
          walletLog('✗', args?.method, error?.code, error?.message);
          throw error;
        }
      };
    },
  });
}

/** RainbowKit's Browser Wallet with a connector that logs each step. */
export function debugBrowserWallet(wallet) {
  return {
    ...wallet,
    createConnector: (walletDetails) => createConnector((config) => {
      const base = injected({ shimDisconnect: false, target: () => ({ id: walletDetails.rkDetails.id, name: walletDetails.rkDetails.name, provider: loggedProvider() }) })(config);
      return {
        ...base,
        ...walletDetails,
        async connect(parameters) {
          walletLog('connect start', parameters ?? {});
          try {
            const result = await base.connect.call(this, parameters);
            walletLog('connect ok', result);
            return result;
          } catch (error) {
            walletLog('connect error', error?.name, error?.code, error?.shortMessage || error?.message);
            throw error;
          }
        },
        async getChainId() {
          try {
            const chainId = await base.getChainId.call(this);
            walletLog('getChainId', chainId);
            return chainId;
          } catch (error) {
            walletLog('getChainId error', error?.code, error?.message);
            throw error;
          }
        },
      };
    }),
  };
}
