// TEMPORARY diagnostic for the phone Browser Wallet (Ambire's in-app browser).
// Not for merging. Shows on screen what the page sees of the injected wallet,
// every request the Browser Wallet connector sends, and errors RainbowKit
// swallows, so a screenshot from the phone tells where connecting stops.
import { createConnector } from 'wagmi';
import { injected } from 'wagmi/connectors';

let panel = null;
let announced = null;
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
  mountButtons();
}

// Ask a provider directly, outside RainbowKit and wagmi, and log the answer or
// that it is still waiting
function direct(label, provider, method) {
  if (!provider) {
    walletLog(label, 'no provider');
    return;
  }
  let done = false;
  walletLog(label, '→', method);
  setTimeout(() => { if (!done) walletLog(label, method, 'still waiting after 15s'); }, 15000);
  Promise.resolve()
    .then(() => provider.request({ method }))
    .then((result) => { done = true; walletLog(label, '←', method, result); })
    .catch((error) => { done = true; walletLog(label, '✗', method, error?.code, error?.message); });
}

function state() {
  const e = window.ethereum;
  walletLog('visibility', document.visibilityState, 'readyState', document.readyState);
  walletLog('ethereum state', e && { chainId: e.chainId, selected: e.selectedAddress, initialized: e._initialized, connected: e._isConnected, unlocked: e._isUnlocked, st: e._state });
  walletLog('ambire', !!window.ambire, 'ambire === 6963', !!announced && announced === window.ambire);
}

function mountButtons() {
  const bar = document.createElement('div');
  bar.setAttribute('style', 'position:fixed;right:4px;top:36vh;z-index:2147483647;display:flex;gap:4px');
  [
    ['A ethereum', () => direct('A', window.ethereum, 'eth_requestAccounts')],
    ['B 6963', () => direct('B', announced, 'eth_requestAccounts')],
    ['state', state],
  ].forEach(([label, onClick]) => {
    const button = document.createElement('button');
    button.textContent = label;
    button.setAttribute('style', 'font:12px monospace;padding:8px 10px;background:#7CFC9A;color:#000;border:0;border-radius:6px');
    button.addEventListener('click', onClick);
    bar.appendChild(button);
  });
  document.body.appendChild(bar);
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
  walletLog('window.ethereum at load', describe(window.ethereum), 'RNWebView', !!window.ReactNativeWebView, 'visibility', document.visibilityState);
  document.addEventListener('visibilitychange', () => walletLog('visibility', document.visibilityState));
  window.addEventListener('eip6963:announceProvider', (event) => {
    walletLog('6963 announce', event.detail?.info?.rdns, event.detail?.info?.name);
    announced = event.detail?.provider || announced;
  });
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
