import { WagmiAdapter } from "@reown/appkit-adapter-wagmi";
import { reconnect } from "wagmi/actions";
import { createAppKit } from "@reown/appkit/react";
import { defineChain } from "viem";

const projectId = import.meta.env.VITE_REOWN_PROJECT_ID;

if (!projectId) {
  throw new Error("REOWN_PROJECT_ID is required to enable wallet connections.");
}

export const robinhoodChain = defineChain({
  id: 4663,
  name: "Robinhood Chain",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: ["https://rpc.mainnet.chain.robinhood.com"] } },
  blockExplorers: {
    default: { name: "Robinhood Explorer", url: "https://robinhoodchain.blockscout.com" },
  },
});

export const arithmosChain = defineChain({
  id: 7_777_002,
  name: "Arithmos",
  nativeCurrency: { name: "ARITHMOS", symbol: "ARITHM", decimals: 18 },
  rpcUrls: { default: { http: ["https://rpc.arithmos.fun"] } },
  blockExplorers: {
    default: { name: "Arithmos Explorer", url: "https://explorer.arithmos.fun" },
  },
});

const networks: [typeof robinhoodChain, typeof arithmosChain] = [robinhoodChain, arithmosChain];
const adapter = new WagmiAdapter({ projectId, networks });

export const reownAppKit = createAppKit({
  adapters: [adapter],
  projectId,
  networks,
  defaultNetwork: robinhoodChain,
  defaultAccountTypes: { eip155: "eoa" },
  metadata: {
    name: "Arithmos Ledger",
    description: "Connect a wallet to use Arithmos Ledger.",
    url: window.location.origin,
    icons: [`${window.location.origin}${import.meta.env.BASE_URL}arithmos-logo.png`],
  },
  themeMode: "light",
  themeVariables: {
    "--w3m-accent": "#14796f",
    "--w3m-border-radius-master": "0px",
  },
  allWallets: "SHOW",
  enableReconnect: true,
  // Let the app onboarding switch from a connected wallet's current chain;
  // this avoids trapping users in AppKit's unsupported-chain prompt.
  allowUnsupportedChain: true,
  features: {
    analytics: false,
    email: false,
    socials: false,
    swaps: false,
    onramp: false,
    connectMethodsOrder: ["wallet"],
    connectorTypeOrder: ["injected", "recent", "featured", "walletConnect"],
  },
});

export const wagmiConfig = adapter.wagmiConfig;

const sleep = (ms: number) => new Promise(resolve => window.setTimeout(resolve, ms));

async function waitForSettledStatus(maxMs: number) {
  const started = Date.now();
  while ((wagmiConfig.state.status === "reconnecting" || wagmiConfig.state.status === "connecting") && Date.now() - started < maxMs) {
    await sleep(150);
  }
}

/**
 * Brings AppKit back in line with wagmi when the two disagree, which happens on phones after the
 * browser was frozen while the user approved in a wallet app.
 * - wagmi holds a live connection that AppKit does not show: reconnect so AppKit picks it up.
 * - wagmi still points at a connector with no live connection (an interrupted session): clear that
 *   pointer only when `clearStale` is set, so the next connect is not refused as "already connected".
 * Returns true when a wallet is connected afterwards.
 */
export async function syncWalletConnection({ clearStale = false } = {}): Promise<boolean> {
  try {
    await waitForSettledStatus(clearStale ? 3000 : 1500);
    const { current, connections } = wagmiConfig.state;
    if (current && connections.has(current)) {
      if (!reownAppKit.getIsConnectedState()) {
        await reconnect(wagmiConfig);
        const started = Date.now();
        while (!reownAppKit.getIsConnectedState() && Date.now() - started < 2000) await sleep(150);
      }
      return reownAppKit.getIsConnectedState();
    }
    if (clearStale && current) {
      wagmiConfig.setState(state => ({ ...state, current: null, status: state.connections.size ? state.status : "disconnected" }));
    }
  } catch {
    // Best effort: opening the wallet picker still works when the sync fails.
  }
  return reownAppKit.getIsConnectedState();
}

export const isAlreadyConnectedError = (error: unknown) =>
  error instanceof Error && (error.name === "ConnectorAlreadyConnectedError" || /connector already connected/i.test(error.message));

/**
 * Switches the connected wallet through AppKit (wagmi switchChain), which adds the chain when the
 * wallet does not know it and handles WalletConnect sessions on phones. Returns false when AppKit
 * is not the active connection, so the caller can fall back to a direct wallet request.
 */
export async function switchChainViaAppKit(chainId: number): Promise<boolean> {
  if (!reownAppKit.getIsConnectedState()) return false;
  const network = networks.find(item => item.id === chainId);
  if (!network) return false;
  // WalletConnect: switch through the session provider itself (the caller's direct request), so the
  // provider that signs later is really on the new chain; AppKit alone can update only its own state.
  const provider = reownAppKit.getWalletProvider() as { isWalletConnect?: boolean } | undefined;
  if (provider?.isWalletConnect) return false;
  await reownAppKit.switchNetwork(network, { throwOnFailure: true });
  return true;
}

/** The chain AppKit last saw for the connected wallet, used when a wallet is slow to answer eth_chainId. */
export function appKitChainId(): number | null {
  const value = Number(reownAppKit.getChainId());
  return reownAppKit.getIsConnectedState() && Number.isInteger(value) && value > 0 ? value : null;
}

// ---------------------------------------------------------------- phone wallet prompts
// On a phone connected through WalletConnect, a request (switch network, sign, send) waits in the
// wallet app. We open that app right away and show an "Open wallet" banner while a request waits.

const PROMPT_METHODS = new Set([
  "eth_sendTransaction", "eth_signTypedData_v4", "eth_signTypedData", "personal_sign", "eth_sign",
  "wallet_switchEthereumChain", "wallet_addEthereumChain", "wallet_sendCalls", "wallet_requestPermissions",
]);
let pendingPrompts = 0;
const promptListeners = new Set<() => void>();
const notifyPrompts = () => promptListeners.forEach(listener => listener());

export function subscribeWalletPrompts(listener: () => void) {
  promptListeners.add(listener);
  return () => { promptListeners.delete(listener); };
}
export const walletPromptPending = () => pendingPrompts > 0;

const isPhone = () => typeof navigator !== "undefined" && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

/** The wallet app chosen when connecting over WalletConnect on a phone, if any. */
export function walletAppLink(): { name: string; href: string } | null {
  if (!isPhone()) return null;
  try {
    const raw = window.localStorage.getItem("WALLETCONNECT_DEEPLINK_CHOICE");
    const value = raw ? JSON.parse(raw) as { name?: unknown; href?: unknown } : null;
    if (!value || typeof value.href !== "string" || !value.href) return null;
    return { name: typeof value.name === "string" && value.name ? value.name : "wallet", href: value.href };
  } catch {
    return null;
  }
}

/** Opens the connected wallet app. Call it from a tap (or within a few seconds of one). */
export function openWalletApp() {
  const link = walletAppLink();
  if (!link) return false;
  if (/^https?:\/\//i.test(link.href)) window.open(link.href, "_blank", "noopener,noreferrer");
  else window.location.href = link.href;
  return true;
}

/** Tracks a request that needs the wallet app, and brings that app forward on phones. */
export function trackWalletPrompt<T>(request: Promise<T>): Promise<T> {
  pendingPrompts += 1;
  notifyPrompts();
  // WalletConnect also tries to open the wallet; if it could not (the page still has focus), open it here,
  // shortly after the request is published and while the tap still counts as user activation.
  window.setTimeout(() => {
    if (pendingPrompts > 0 && document.visibilityState === "visible" && document.hasFocus()) openWalletApp();
  }, 900);
  const done = () => { pendingPrompts = Math.max(0, pendingPrompts - 1); notifyPrompts(); };
  request.then(done, done);
  return request;
}

type RequestingProvider = { request(args: { method: string; params?: unknown }): Promise<unknown> };

/** Wraps a WalletConnect provider so every wallet-app request is tracked (no change for browser wallets). */
export function withWalletPrompts<P extends RequestingProvider>(provider: P): P {
  if (!(provider as { isWalletConnect?: boolean }).isWalletConnect) return provider;
  return new Proxy(provider, {
    get(target, property, receiver) {
      if (property === "request") {
        return (args: { method: string; params?: unknown }) => {
          const result = target.request(args);
          return PROMPT_METHODS.has(args?.method) ? trackWalletPrompt(result) : result;
        };
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

// ---------------------------------------------------------------- phones: wallet browser only

/** A wallet app's built-in browser injects a provider (window.ethereum or an EIP-6963 announcement). */
function hasInjectedWallet() {
  const w = window as unknown as { ethereum?: unknown; okxwallet?: unknown; trustwallet?: unknown };
  return Boolean(w.ethereum || w.okxwallet || w.trustwallet);
}
/** A phone browser without a wallet (Chrome, Safari...): send the user to their wallet app's browser. */
export const isPhoneOutsideWallet = () => isPhone() && !hasInjectedWallet();
/** A phone, inside a wallet app's browser. */
export const isPhoneWalletBrowser = () => isPhone() && hasInjectedWallet();

/** Connects the wallet built into this browser in one tap (no wallet list). */
export async function connectInjectedWallet() {
  const { connect } = await import("wagmi/actions");
  const connectors = wagmiConfig.connectors;
  const connector = connectors.find(item => item.type === "injected" && item.id !== "injected")
    ?? connectors.find(item => item.id === "injected")
    ?? connectors.find(item => item.type === "injected");
  if (!connector) throw new Error("No wallet was found in this browser.");
  await connect(wagmiConfig, { connector });
}
