import { useEffect, useRef, useState, type FormEvent, type ImgHTMLAttributes, type ReactNode } from "react";
import { Activity, ArrowLeftRight, LoaderCircle, BookOpen, Check, Copy, Download, ExternalLink, Factory, KeyRound, LockKeyhole, Moon, MoreHorizontal, RefreshCw, Search, Send, Settings, Shield, ShieldPlus, Sun, Wallet, X, type LucideIcon } from "lucide-react";
import type { FactoryCandidate, FactoryLookupResult, MarketWrapper } from "./bridge-factory-data";
import { BridgeGuide } from "./bridge-guide";
import {
  createUserLedgerOnchain,
  ensureArithmosChain,
  hasStoredUserLedgerCredential,
  isUserLedgerBackupConfirmed,
  signTypedData,
  type UserLedgerSetupPayload,
} from "../lib/user-ledger-client";
import { LedgerKeyBackupFlow, LedgerKeyCreateFlow, LedgerKeyRestoreFlow } from "../components/ledger-key-flows";
import { BridgeSettings } from "../components/bridge-settings";
import { userLedgerSetupErrorMessage } from "../lib/user-ledger-error.mjs";
import { submitMarketDeposit, submitMarketUnwrap, type MarketDepositFunding, type MarketDepositStep } from "../lib/market-deposit-client";
import { registerPonsMarket, type MarketRegistrationResult } from "../lib/market-registration-client";
import {
  MarketActionSubmissionUncertainError,
  resolveLedgerRecipient,
  submitAuthorizedMarketAction,
  type AuthorizedMarketAction,
  type LedgerRecipient,
} from "../lib/market-user-action-client";
import { claimMarketFees, type FeeClaimResult } from "../lib/market-fee-claim-client.mjs";
import { ChainBadge, ChainsBadge, ChainsModal, ListFilterBar, TokenLabelBadge, chainTxUrl } from "../components/system-b-chains";
import { SystemBFactory } from "../components/system-b-factory";
import { explorerName, tokenLogoFallbacks } from "../lib/chain-icons";
import {
  NATIVE_TOKEN,
  claimSourceRelease,
  isReleaseClaimable,
  claimSystemBFees,
  ensureChain,
  fetchChainsOverview,
  fetchRelayFee,
  formatNative,
  submitSystemBDeposit,
  type ChainsOverview,
  type SystemBChain,
} from "../lib/system-b";

type BridgeProps = {
  walletAddress: string;
  walletProvider: WalletProvider | null;
  connectWallet: () => void;
  manageWallet: () => void;
};
type Section = "portfolio" | "factory" | "market" | "backing" | "ledger" | "pools" | "guide" | "settings";
type ContractStatus =
  | "not-configured"
  | "invalid-configuration"
  | "wrong-chain"
  | "unavailable"
  | "not-deployed"
  | "deployed";
type Readiness = {
  /** "B" when the multi-chain System B contracts are live. */
  system?: "A" | "B";
  sourceVaults?: Record<string, string> | null;
  status: string;
  chains: {
    robinhood: { expectedChainId: number; observedChainId: number | null; status: string };
    arithmos: { expectedChainId: number; observedChainId: number | null; status: string };
  };
  contracts: Record<string, { status: ContractStatus; address?: string }>;
  vault: { status: string; address?: string };
  userLedgerSetupEnabled: boolean;
  userLedgerRelayerAddress: string | null;
  userLedgerNonces: { factory: string; actionVerifier: string } | null;
  userLedgerKeyHash?: string | null;
  faucetClaimEnabled: boolean;
  faucetClaimed?: boolean;
  faucetFunded?: boolean | null;
  temporarilyUnavailable?: boolean;
  marketDepositsEnabled: boolean;
  marketRegistrationEnabled: boolean;
  userActionsEnabled: boolean;
  writesEnabled: boolean;
  reason: string;
};
type PortfolioMarket = {
  /** System B: the market's source chain and label. */
  sourceChainId?: number;
  sourceChainName?: string;
  native?: boolean;
  label?: { label: "official" | "ondo" | "launchpad" | "stock"; text: string } | null;
  sourceVault?: string | null;
  sourceBalance?: string | null;
  /** Symbol of the Arithmos Ledger token when it differs (arithmUSDG for USDG). */
  arithmosSymbol?: string | null;
  marketId: string;
  sourceToken: string;
  marketToken: string;
  name: string;
  symbol: string;
  decimals: number;
  robinhoodBalance: string;
  arithmosBalance: string | null;
  creatorFeesClaimable: string | null;
  /** System B: whether the connected wallet created this market (null when unknown). */
  isCreator?: boolean | null;
  backerFeesClaimable: string | null;
  priceUsd: number | null;
  priceSource: string | null;
  imageUrl: string | null;
  listingUrl: string | null;
  sourceKind?: "pons" | "robinhood-stock" | "robinhood-asset" | null;
  sourceLabel?: string | null;
  wrapper?: MarketWrapper | null;
  verified: boolean;
  verificationReason: string | null;
};
type MarketPortfolio = {
  filtered?: boolean;
  status: "ok" | "partial" | "empty" | "not-configured" | "unavailable" | "invalid";
  owner?: string;
  vault?: string | null;
  source?: string;
  items: PortfolioMarket[];
  nextCursor: string | null;
  message?: string;
};
type MarketDirectoryItem = {
  /** System B: the market's source chain and label. */
  sourceChainId?: number;
  sourceChainName?: string;
  native?: boolean;
  label?: { label: "official" | "ondo" | "launchpad" | "stock"; text: string } | null;
  /** Symbol of the Arithmos Ledger token when it differs (arithmUSDG for USDG). */
  arithmosSymbol?: string | null;
  marketId: string;
  sourceToken: string;
  marketToken: string;
  name: string;
  symbol: string;
  decimals: number;
  priceUsd: number | null;
  priceSource: string | null;
  imageUrl: string | null;
  listingUrl: string | null;
  sourceKind?: "pons" | "robinhood-stock" | "robinhood-asset" | null;
  sourceLabel?: string | null;
  wrapper?: MarketWrapper | null;
  totalBacking?: string;
  verified: boolean;
  verificationReason: string | null;
};
type MarketDirectory = {
  /** True when a chain filter or search is applied. */
  filtered?: boolean;
  status: "ok" | "partial" | "empty" | "not-configured" | "unavailable" | "invalid";
  items: MarketDirectoryItem[];
  totalCount?: number;
  page?: number;
  pageSize?: number;
  totalPages?: number;
  nextCursor: string | null;
  message?: string;
};
type DepositSettlement = {
  status: string;
  message: string;
  transactionHash?: string;
  depositId?: string;
  amount?: string;
  purpose?: number;
  marketId?: string;
  backingPosition?: { positionId: string; amount: string; unlockAt: string };
};
type FeeClaimStatus = {
  status: string;
  message: string;
  claimId?: string;
  marketId?: string;
  amount?: string;
};
type UserActionStatus = {
  status: string;
  message: string;
  requestId?: string;
  sourceReleased?: boolean;
  sourceTransactionHash?: string;
  /** System B: what the user needs to claim the release on the source chain. */
  transactionHash?: string;
  logIndex?: number;
  sourceChainId?: number;
  sourceChainName?: string;
  netAmount?: string;
};
/** System B: an Unshield / backing exit that is ready to be claimed on its source chain. */
type ReleaseClaim = {
  transactionHash: string;
  logIndex: number;
  sourceChainId: number;
  symbol: string;
  decimals: number;
  netAmount: string;
};

// Statuses from /market-api/user-action-status that mean the Robinhood source tokens were released.
const ACTION_RELEASED_STATUSES = new Set(["source-released", "completed"]);
// Final outcomes with no Robinhood release; the modal must still be closable for these.
const ACTION_FINAL_WITHOUT_RELEASE = new Set(["cancelled", "source-cancelled", "failed-arithmos", "not-a-return", "invalid", "not-configured"]);
// Transient read failures must never replace a status that was already observed.
const ACTION_TRANSIENT_STATUSES = new Set(["unavailable"]);

function isActionReleased(value: UserActionStatus | null | undefined) {
  return Boolean(value && (ACTION_RELEASED_STATUSES.has(value.status) || value.sourceReleased || value.sourceTransactionHash));
}

function mergeUserActionStatus(previous: UserActionStatus | null, next: UserActionStatus): UserActionStatus {
  if (!previous) return next;
  if (ACTION_TRANSIENT_STATUSES.has(next.status)) return previous;
  const releasedBefore = isActionReleased(previous);
  // Never regress from a released state back to waiting, and keep the Robinhood proof once seen.
  const base = releasedBefore && !isActionReleased(next) && !ACTION_FINAL_WITHOUT_RELEASE.has(next.status) ? previous : next;
  return {
    ...base,
    sourceReleased: Boolean(base.sourceReleased || releasedBefore || isActionReleased(next)) || undefined,
    sourceTransactionHash: next.sourceTransactionHash || previous.sourceTransactionHash,
  };
}
type SavedBackingPosition = {
  positionId: string;
  marketId: string;
  marketToken: string;
  userVault: string;
  owner: string;
  amount: string;
  unlockAt: string;
};
type PendingBridgeTx = {
  txHash: string;
  kind: "shield" | "backing" | "unshield" | "backing-exit";
  symbol: string;
  name: string;
  amount: string;
  createdAt: number;
  marketToken?: string;
  /** System B: source chain of a Shield / Add backing deposit. */
  chainId?: number;
};
type UncertainActionRecord = {
  amount: string;
  createdAt: number;
};
type ListFilter = { chainId: number | null; q: string };

function useDebounced<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

type WalletProvider = {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
  on?(event: string, listener: (value: unknown) => void): void;
  removeListener?(event: string, listener: (value: unknown) => void): void;
};

const sections: { id: Section; label: string; description: string }[] = [
  { id: "portfolio", label: "Portfolio", description: "See your wallet and Arithmos Ledger addresses." },
  { id: "factory", label: "Factory", description: "Check an exact Robinhood token address against PonsFamily launches or the Robinhood tokenized-stock allowlist." },
  { id: "market", label: "Bridge", description: "Bridge verified tokens from every active chain to Arithmos Network and keep them under post-quantum ML-DSA protection." },
  { id: "backing", label: "Add backing", description: "Back a market from any active chain and track your backing positions." },
  { id: "ledger", label: "Ledger transfer", description: "Transfers stay disabled until the password and ML-DSA authorization is deployed." },
  { id: "pools", label: "Pools", description: "Post-quantum liquidity pools and Ledger-native token swaps on Arithmos Network." },
  { id: "settings", label: "Settings", description: "Back up or restore your Ledger key, choose how transactions are signed, and set the appearance." },
  { id: "guide", label: "Guide", description: "How to use Arithmos Markets on every chain, step by step: setup, markets, chain activation, Shield, Unshield, backing, and fees." },
];

const MOBILE_PRIMARY: { id: Section; label: string; icon: LucideIcon }[] = [
  { id: "portfolio", label: "Portfolio", icon: Wallet },
  { id: "factory", label: "Factory", icon: Factory },
  { id: "market", label: "Bridge", icon: Shield },
];
const MOBILE_MORE: { id: Section; label: string; icon: LucideIcon }[] = [
  { id: "backing", label: "Add backing", icon: ShieldPlus },
  { id: "ledger", label: "Ledger transfer", icon: Send },
  { id: "pools", label: "Pools", icon: ArrowLeftRight },
  { id: "settings", label: "Settings", icon: Settings },
  { id: "guide", label: "Guide", icon: BookOpen },
];

const ROBINHOOD_EXPLORER_ADDRESS_BASE = "https://robinhoodchain.blockscout.com/address/";
const ROBINHOOD_EXPLORER_TX_BASE = "https://robinhoodchain.blockscout.com/tx/";
const ARITHMOS_EXPLORER_ADDRESS_BASE = "https://explorer.arithmos.fun/#";
const ROBINHOOD_PUBLIC_RPC_URL = "https://rpc.mainnet.chain.robinhood.com";
const ARITHMOS_PUBLIC_RPC_URL = "https://rpc.arithmos.fun";
// Arithmos reads from this page go through the Markets server, which is not rate limited.
const ARITHMOS_READ_RPC_URL = "/market-api/rpc/arithmos";
// Robinhood balance reads also go through the Markets server, which retries the public
// Robinhood RPC; reading it straight from the browser failed for some users.
const ROBINHOOD_READ_RPC_URL = "/market-api/rpc/robinhood";
const ROBINHOOD_CHAIN_ID = 4_663;
const ROBINHOOD_CHAIN_HEX = "0x1237";
const ERC20_BALANCE_OF_SELECTOR = "0x70a08231";

function robinhoodAddressUrl(value: string) {
  return `${ROBINHOOD_EXPLORER_ADDRESS_BASE}${value}`;
}

function robinhoodTxUrl(value: string) {
  return `${ROBINHOOD_EXPLORER_TX_BASE}${value}`;
}

function arithmosAddressUrl(value: string) {
  return `${ARITHMOS_EXPLORER_ADDRESS_BASE}address/${value}`;
}

function arithmosTokenUrl(value: string) {
  return `${ARITHMOS_EXPLORER_ADDRESS_BASE}token/${value}`;
}

function arithmosTxUrl(value: string) {
  return `${ARITHMOS_EXPLORER_ADDRESS_BASE}tx/${value}`;
}

function parseDecimalToBaseUnits(value: string, decimals: number): bigint | null {
  const trimmed = value.trim();
  if (!trimmed || !/^\d+(\.\d+)?$/.test(trimmed)) return null;
  const [wholePart, fractionPart = ""] = trimmed.split(".");
  if (fractionPart.length > decimals) return null;
  try {
    return BigInt(wholePart) * 10n ** BigInt(decimals)
      + BigInt((fractionPart + "0".repeat(decimals)).slice(0, decimals) || "0");
  } catch {
    return null;
  }
}

function formatBaseUnitsExact(value: bigint, decimals: number): string {
  if (value <= 0n) return "0";
  const scale = 10n ** BigInt(decimals);
  const whole = value / scale;
  const fraction = (value % scale).toString().padStart(decimals, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}


/// Token logo with a graceful fallback: if the image URL is missing or fails to load (for example a token
/// without a Robinhood CDN logo), the provided initials badge is shown instead of a broken image.
const STOCK_LOGO_PATTERN = /\/icons-stock\/([A-Z0-9.]{1,16})\.webp$/;
// Companies that stock-logo sources do not cover (for example private companies).
const STOCK_LOGO_DOMAINS: Record<string, string> = { SPCX: "spacex.com" };

/// Logo sources to try in order: the given URL, then public fallbacks for stock logos.
function logoCandidates(src: string | null | undefined): string[] {
  if (!src) return [];
  const match = STOCK_LOGO_PATTERN.exec(src);
  if (!match) return [src];
  const symbol = match[1];
  const candidates = [src, `https://financialmodelingprep.com/image-stock/${encodeURIComponent(symbol)}.png`];
  const domain = STOCK_LOGO_DOMAINS[symbol];
  if (domain) candidates.unshift(`https://www.google.com/s2/favicons?domain=${domain}&sz=128`);
  return candidates;
}

function TokenLogo({ src, fallback, token, ...props }: {
  src: string | null | undefined;
  fallback: ReactNode;
  /** Source chain and token, so open logo sources can be tried when `src` is missing or broken. */
  token?: { chainId?: number | null; address?: string | null; symbol?: string | null };
} & Omit<ImgHTMLAttributes<HTMLImageElement>, "src">) {
  const candidates = [...new Set([
    ...logoCandidates(src),
    ...(token ? tokenLogoFallbacks(token.chainId, token.address, token.symbol) : []),
  ])];
  const [index, setIndex] = useState(0);
  useEffect(() => setIndex(0), [src, token?.chainId, token?.address]);
  if (index >= candidates.length) return <>{fallback}</>;
  return <img {...props} key={candidates[index]} src={candidates[index]} onError={() => setIndex(current => current + 1)} />;
}


type UnwrapPanelStatus = "idle" | "switching" | "confirm" | "pending" | "done" | "error";

function unwrapKeepKey(wallet: string, token: string) {
  return `arithmos.bridge.unwrapKept.v1:${wallet.toLowerCase()}:${token.toLowerCase()}`;
}

function readUnwrapKept(wallet: string, token: string) {
  try {
    return window.localStorage.getItem(unwrapKeepKey(wallet, token)) === "1";
  } catch {
    return false;
  }
}

function writeUnwrapKept(wallet: string, token: string, kept: boolean) {
  try {
    if (kept) window.localStorage.setItem(unwrapKeepKey(wallet, token), "1");
    else window.localStorage.removeItem(unwrapKeepKey(wallet, token));
  } catch {
    // Storage is optional; the choice then lasts for this page view only.
  }
}

/// Shows a wrapper market's (USDG) or the WETH market's balances on Robinhood Chain and lets the user unwrap
/// the wrapped balance back to the original token (USDG) or native ETH, or keep it wrapped.
function UnwrapPanel({
  market,
  walletProvider,
  walletAddress,
  variant,
  onUnwrapped,
}: {
  market: { sourceToken: string; symbol: string; wrapper?: MarketWrapper | null };
  walletProvider: WalletProvider | null;
  walletAddress: string | null | undefined;
  variant: "portfolio" | "modal";
  onUnwrapped?: () => void;
}) {
  const funding = depositFundingFor(market, true);
  const [wrappedBalance, setWrappedBalance] = useState<bigint | null>(null);
  const [walletBalance, setWalletBalance] = useState<bigint | null>(null);
  const [status, setStatus] = useState<UnwrapPanelStatus>("idle");
  const [message, setMessage] = useState("");
  const [txHash, setTxHash] = useState("");
  const [reload, setReload] = useState(0);
  const [kept, setKept] = useState(() => Boolean(walletAddress && readUnwrapKept(walletAddress, market.sourceToken)));
  const fundingKind = funding?.kind;
  const underlying = funding?.kind === "wrapper" ? funding.underlying : null;

  useEffect(() => {
    setKept(Boolean(walletAddress && readUnwrapKept(walletAddress, market.sourceToken)));
  }, [walletAddress, market.sourceToken]);

  useEffect(() => {
    if (!fundingKind || !walletAddress) return;
    let cancelled = false;
    let retryTimer = 0;
    Promise.all([
      fetchErc20Balance(ROBINHOOD_READ_RPC_URL, market.sourceToken, walletAddress),
      underlying
        ? fetchErc20Balance(ROBINHOOD_READ_RPC_URL, underlying, walletAddress)
        : fetchNativeBalance(ROBINHOOD_READ_RPC_URL, walletAddress),
    ]).then(([wrapped, original]) => {
      if (cancelled) return;
      setWrappedBalance(wrapped);
      setWalletBalance(original);
      setMessage(current => current === "Unable to read live Robinhood balances. Retrying…" ? "" : current);
    }).catch(() => {
      if (cancelled) return;
      setMessage("Unable to read live Robinhood balances. Retrying…");
      retryTimer = window.setTimeout(() => setReload(value => value + 1), 10_000);
    });
    return () => { cancelled = true; window.clearTimeout(retryTimer); };
  }, [fundingKind, underlying, market.sourceToken, walletAddress, reload]);

  if (!funding || !walletAddress) return null;
  const isWeth = funding.kind === "native-eth";
  const originalSymbol = isWeth ? "ETH" : underlyingSymbolOf(market);
  const originalDecimals = isWeth ? 18 : funding.underlyingDecimals;
  const wrappedName = isWeth ? "WETH" : `Arithmos ${underlyingSymbolOf(market)}`;
  const wrappedSymbol = isWeth ? "WETH" : wrapperSymbolOf(market);
  const unwrappable = wrappedBalance === null
    ? 0n
    : funding.kind === "wrapper" ? (wrappedBalance / funding.scale) * funding.scale : wrappedBalance;
  const amountText = tokenBalance(unwrappable.toString(), 18);
  const busy = status === "switching" || status === "confirm" || status === "pending";
  const keepLabel = isWeth ? "Keep as WETH" : `Keep as ${wrapperSymbolOf(market)}`;

  async function unwrap() {
    if (!funding || !walletProvider || !walletAddress || unwrappable <= 0n || busy) return;
    setMessage("");
    setTxHash("");
    try {
      if (decimalChain(await walletProvider.request({ method: "eth_chainId" })) !== ROBINHOOD_CHAIN_ID) {
        setStatus("switching");
        try {
          await walletProvider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x1237" }] });
        } catch {
          throw new Error("Switch your wallet to Robinhood Chain to unwrap.");
        }
        if (decimalChain(await walletProvider.request({ method: "eth_chainId" })) !== ROBINHOOD_CHAIN_ID) {
          throw new Error("Your wallet did not switch to Robinhood Chain.");
        }
      }
      setStatus("confirm");
      const result = await submitMarketUnwrap({
        provider: walletProvider,
        account: walletAddress,
        funding,
        amount: unwrappable,
        onUpdate: transaction => {
          setTxHash(transaction.hash);
          if (transaction.status === "submitted") setStatus("pending");
        },
      });
      if (result.status === "confirmed") {
        setStatus("done");
        setMessage(isWeth ? `Unwrapped ${amountText} WETH to ETH.` : `Unwrapped ${amountText} ${wrapperSymbolOf(market)} to ${underlyingSymbolOf(market)}.`);
      } else {
        setStatus("pending");
        setMessage("The unwrap transaction is still pending on Robinhood Chain.");
      }
      writeUnwrapKept(walletAddress, market.sourceToken, false);
      setKept(false);
      setReload(value => value + 1);
      onUnwrapped?.();
    } catch (error) {
      const code = (error as { code?: number }).code;
      setStatus("error");
      setMessage(code === 4001
        ? "You rejected the request in your wallet. Nothing was unwrapped."
        : error instanceof Error ? error.message : "The unwrap transaction failed.");
    }
  }

  function keep() {
    if (!walletAddress) return;
    writeUnwrapKept(walletAddress, market.sourceToken, true);
    setKept(true);
    setStatus("idle");
    setMessage(isWeth
      ? "Kept as WETH. You can unwrap it to ETH anytime from Portfolio."
      : `Kept as ${wrapperSymbolOf(market)}. You can unwrap it to ${underlyingSymbolOf(market)} anytime from Portfolio.`);
  }

  // Portfolio always offers Unwrap only; "keep" is a choice made in the Unshield modal.
  const allowKeep = variant === "modal";
  // Portfolio hides zero balances (and wrapped dust below one underlying unit); the modal shows both rows.
  const hideEmpty = variant === "portfolio";
  const showActions = unwrappable > 0n && status !== "done" && (!allowKeep || !kept || busy);
  return (
    <div className={`unwrap-panel unwrap-panel-${variant}`} data-testid={`panel-unwrap-${market.sourceToken.toLowerCase()}`}>
      {variant === "modal" && <strong className="unwrap-panel-title">{isWeth ? "Unwrap WETH to ETH" : `Unwrap to ${underlyingSymbolOf(market)}`}</strong>}
      {(!hideEmpty || walletBalance === null || walletBalance > 0n) && (
        <div className="unwrap-panel-row">
          <span>{originalSymbol} in wallet</span>
          <strong>{walletBalance === null ? "…" : `${tokenBalance(walletBalance.toString(), originalDecimals)} ${originalSymbol}`}</strong>
        </div>
      )}
      {(!hideEmpty || wrappedBalance === null || unwrappable > 0n) && (
        <div className="unwrap-panel-row">
          <span>{wrappedName}</span>
          <strong>{wrappedBalance === null ? "…" : `${tokenBalance(wrappedBalance.toString(), 18)} ${wrappedSymbol}`}</strong>
        </div>
      )}
      {hideEmpty && walletBalance === 0n && wrappedBalance !== null && unwrappable === 0n && (
        <div className="unwrap-panel-row"><strong>0 {originalSymbol}</strong></div>
      )}
      {showActions && (
        <div className="unwrap-panel-actions">
          <button
            type="button"
            className="unwrap-panel-primary"
            disabled={!walletProvider || busy}
            onClick={() => void unwrap()}
            data-testid={`button-unwrap-${market.sourceToken.toLowerCase()}`}
          >
            {status === "switching"
              ? "Switching to Robinhood Chain…"
              : status === "confirm"
                ? "Confirm in your wallet…"
                : status === "pending"
                  ? "Unwrapping…"
                  : isWeth ? `Unwrap ${amountText} WETH to ETH` : `Unwrap ${amountText} ${wrapperSymbolOf(market)}`}
          </button>
          {allowKeep && !busy && (
            <button type="button" className="unwrap-panel-secondary" onClick={keep} data-testid={`button-keep-wrapped-${market.sourceToken.toLowerCase()}`}>
              {keepLabel}
            </button>
          )}
        </div>
      )}
      {allowKeep && kept && !busy && unwrappable > 0n && status !== "done" && (
        <button type="button" className="unwrap-panel-link" onClick={() => { writeUnwrapKept(walletAddress, market.sourceToken, false); setKept(false); setMessage(""); }}>
          {isWeth ? "Unwrap WETH to ETH" : `Unwrap to ${underlyingSymbolOf(market)}`}
        </button>
      )}
      {variant === "modal" && unwrappable <= 0n && wrappedBalance !== null && status !== "done" && (
        <small>{isWeth ? "No WETH to unwrap in this wallet." : `No ${wrapperSymbolOf(market)} to unwrap in this wallet.`}</small>
      )}
      {txHash && (
        <a className="tx-proof-link" href={robinhoodTxUrl(txHash)} target="_blank" rel="noreferrer" title={txHash}>
          <code>Unwrap TX {shortAddress(txHash)}</code>
          <ExternalLink size={11} />
        </a>
      )}
      {message && <small role="status">{message}</small>}
    </div>
  );
}

/// Label for a market's source link: PonsFamily launches link to their listing; everything else (Robinhood
/// allowlist assets) links to the token on Robinhood Explorer. Decided from the URL so cached rows that
/// predate `sourceKind` are labeled correctly too.
function sourceLinkLabel(listingUrl: string) {
  return /^https:\/\/(www\.)?ponsfamily\.com\//i.test(listingUrl) ? "Open PonsFamily listing" : `View token on ${explorerName(listingUrl)}`;
}

/// Ledger view hides markets whose Arithmos Ledger balance is zero (or unavailable).
/** Small header link to the status page; its dot follows the overall status. */
function StatusLink() {
  const [overall, setOverall] = useState<"operational" | "degraded" | "outage" | null>(null);
  useEffect(() => {
    let cancelled = false;
    const load = () => fetch("/market-api/status", { cache: "no-store" })
      .then(response => response.json())
      .then((payload: { overall?: "operational" | "degraded" | "outage" }) => { if (!cancelled && payload.overall) setOverall(payload.overall); })
      .catch(() => undefined);
    void load();
    const timer = window.setInterval(load, 60_000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, []);
  const label = overall === "operational" ? "All systems operational" : overall === "degraded" ? "Some systems are degraded" : overall === "outage" ? "Service disruption" : "System status";
  return (
    <a className="bridge-status-link" href="/status" title={label} aria-label={`Status: ${label}`}>
      <span className={`bridge-status-dot bridge-status-dot-${overall ?? "unknown"}`} aria-hidden="true" /><span className="bridge-status-text">Status</span>
    </a>
  );
}

function hasWalletHolding(item: { sourceBalance?: string | null; robinhoodBalance: string; creatorFeesClaimable?: string | null; backerFeesClaimable?: string | null }) {
  const positive = (value: string | null | undefined) => {
    try {
      return value !== null && value !== undefined && BigInt(value) > 0n;
    } catch {
      return false;
    }
  };
  if (item.sourceBalance === null) return true;
  return positive(item.sourceBalance ?? item.robinhoodBalance) || positive(item.creatorFeesClaimable) || positive(item.backerFeesClaimable);
}

function hasLedgerBalance(item: { arithmosBalance: string | null }) {
  try {
    return item.arithmosBalance !== null && BigInt(item.arithmosBalance) > 0n;
  } catch {
    return false;
  }
}

const ROBINHOOD_WETH_ADDRESS = "0x0bd7d308f8e1639fab988df18a8011f41eacad73";

function isWethMarket(sourceToken: string) {
  return sourceToken.toLowerCase() === ROBINHOOD_WETH_ADDRESS;
}

/// Funding route for a market deposit: wrapper markets wrap their <18-decimal underlying first, and the
/// WETH market can be funded with native ETH via WETH.deposit().
function depositFundingFor(market: { sourceToken: string; wrapper?: MarketWrapper | null }, useNativeEth: boolean): MarketDepositFunding | undefined {
  if (market.wrapper) {
    return {
      kind: "wrapper",
      wrapper: market.wrapper.address,
      underlying: market.wrapper.underlying,
      underlyingDecimals: market.wrapper.underlyingDecimals,
      scale: BigInt(market.wrapper.scale),
    };
  }
  if (useNativeEth && isWethMarket(market.sourceToken)) return { kind: "native-eth", weth: market.sourceToken };
  return undefined;
}

/// Symbol of the original token for a wrapper market (USDG for arithmUSDG); the market symbol otherwise.
function underlyingSymbolOf(market: { symbol: string; wrapper?: MarketWrapper | null }): string {
  if (!market.wrapper) return market.symbol;
  return market.wrapper.underlyingSymbol || market.symbol.replace(/^arithm(?=[A-Z0-9])/, "");
}

/// Symbol of the market token on the Arithmos Ledger: arithmUSDG for the USDG wrapper market,
/// the same symbol as on Robinhood for every other market.
function arithmosSymbolOf(market: { symbol: string; wrapper?: MarketWrapper | null; arithmosSymbol?: string | null }): string {
  return market.arithmosSymbol || (market.wrapper ? wrapperSymbolOf(market) : market.symbol);
}

/// Symbol of the wrapper token users hold, e.g. arithmUSDG.
function wrapperSymbolOf(market: { symbol: string; wrapper?: MarketWrapper | null }): string {
  return `arithm${underlyingSymbolOf(market)}`;
}

const DEPOSIT_STEP_LABELS: Record<MarketDepositStep["step"], string> = {
  "wrap-approve": "Approve wrap",
  wrap: "Wrap token",
  approve: "Approve token",
  deposit: "Deposit token",
  unwrap: "Unwrap token",
};

// Public RPCs drop or throttle the odd request; retry a few times before showing an error.
async function fetchRpcWithRetry(url: string, init: RequestInit, attempts = 3): Promise<Response> {
  let lastError: unknown = new Error("RPC request failed.");
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (attempt > 0) await new Promise(resolve => window.setTimeout(resolve, 400 * 2 ** (attempt - 1)));
    try {
      const response = await fetch(url, { ...init, signal: AbortSignal.timeout(8_000) });
      if (response.status === 429 || response.status >= 500) {
        lastError = new Error(`RPC returned HTTP ${response.status}.`);
        continue;
      }
      return response;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

async function fetchNativeBalance(rpcUrl: string, holderAddress: string): Promise<bigint> {
  const response = await fetchRpcWithRetry(rpcUrl, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getBalance", params: [holderAddress, "latest"] }),
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) throw new Error(`RPC returned HTTP ${response.status}.`);
  const payload = await response.json() as { result?: string; error?: { message?: string } };
  if (payload.error || typeof payload.result !== "string" || !/^0x[0-9a-f]+$/i.test(payload.result)) {
    throw new Error(payload.error?.message || "Balance check failed.");
  }
  return BigInt(payload.result);
}

async function fetchErc20Balance(rpcUrl: string, tokenAddress: string, holderAddress: string): Promise<bigint> {
  const paddedHolder = holderAddress.slice(2).toLowerCase().padStart(64, "0");
  const response = await fetchRpcWithRetry(rpcUrl, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "eth_call",
      params: [{ to: tokenAddress, data: `${ERC20_BALANCE_OF_SELECTOR}${paddedHolder}` }, "latest"],
    }),
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) throw new Error(`RPC returned HTTP ${response.status}.`);
  const payload = await response.json() as { result?: string; error?: { message?: string } };
  if (payload.error || typeof payload.result !== "string" || !/^0x[0-9a-f]+$/i.test(payload.result)) {
    throw new Error(payload.error?.message || "Balance check failed.");
  }
  return BigInt(payload.result);
}

function shortAddress(value: string) {
  return `${value.slice(0, 8)}…${value.slice(-6)}`;
}

function price(value: number | null | undefined) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return "Unavailable";
  return `$${value.toFixed(2)}`;
}

function tokenBalance(value: string | null, decimals: number) {
  if (value === null) return "Create Ledger first";
  try {
    const amount = BigInt(value);
    const scale = 10n ** BigInt(decimals);
    const whole = amount / scale;
    const fraction = (amount % scale).toString().padStart(decimals, "0").slice(0, 4).replace(/0+$/, "");
    return fraction ? `${whole}.${fraction}` : whole.toString();
  } catch {
    return "Unavailable";
  }
}

function decimalChain(value: unknown) {
  if (typeof value !== "string") return null;
  return value.toLowerCase().startsWith("0x") ? Number.parseInt(value, 16) : Number(value);
}

function walletErrorCode(error: unknown) {
  if (!error || typeof error !== "object") return null;
  const value = error as { code?: unknown; data?: { originalError?: { code?: unknown } }; error?: { code?: unknown } };
  for (const candidate of [value.code, value.data?.originalError?.code, value.error?.code]) {
    if (typeof candidate === "number") return candidate;
  }
  return null;
}

const WALLET_SWITCH_TIMEOUT_MS = 60_000;
const WALLET_SWITCH_TIMEOUT_MESSAGE = "Your wallet did not answer. Open your wallet app and approve the request, or add Arithmos yourself (Chain ID 7777002, RPC https://rpc.arithmos.fun, symbol ARITHM), then try again. No transaction was sent.";
const WALLET_READ_TIMEOUT_MS = 8_000;

class WalletTimeoutError extends Error {
  code = "wallet-timeout";
  constructor() { super("The wallet did not respond."); }
}

function withWalletTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new WalletTimeoutError()), ms);
    promise.then(value => { window.clearTimeout(timer); resolve(value); }, error => { window.clearTimeout(timer); reject(error); });
  });
}

const isWalletTimeout = (error: unknown) => error instanceof WalletTimeoutError;

async function readWalletChain(provider: WalletProvider): Promise<number | null> {
  try {
    return decimalChain(await withWalletTimeout(provider.request({ method: "eth_chainId" }), WALLET_READ_TIMEOUT_MS));
  } catch {
    const { appKitChainId } = await import("../lib/reown-wallet");
    return appKitChainId();
  }
}

/** Switch through AppKit first (adds the chain and works over WalletConnect on phones), then directly. */
async function switchWalletChain(provider: WalletProvider, chainId: number, hex: string, addParams: Record<string, unknown>) {
  let actual = await readWalletChain(provider);
  if (actual === chainId) return actual;
  let viaAppKit = false;
  try {
    const { switchChainViaAppKit } = await import("../lib/reown-wallet");
    viaAppKit = await withWalletTimeout(switchChainViaAppKit(chainId), WALLET_SWITCH_TIMEOUT_MS);
  } catch (error) {
    if (walletErrorCode(error) === 4001 || isWalletTimeout(error)) throw error;
    viaAppKit = false;
  }
  if (!viaAppKit) {
    try {
      await withWalletTimeout(provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hex }] }), WALLET_SWITCH_TIMEOUT_MS);
    } catch (error) {
      if (walletErrorCode(error) !== 4902) throw error;
      await withWalletTimeout(provider.request({ method: "wallet_addEthereumChain", params: [{ chainId: hex, ...addParams }] }), WALLET_SWITCH_TIMEOUT_MS);
      await withWalletTimeout(provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hex }] }), WALLET_SWITCH_TIMEOUT_MS);
    }
  }
  actual = await readWalletChain(provider);
  return actual;
}

async function switchWalletToArithmos(provider: WalletProvider) {
  const actual = await switchWalletChain(provider, 7_777_002, "0x76aaea", {
    chainName: "Arithmos",
    nativeCurrency: { name: "ARITHMOS", symbol: "ARITHM", decimals: 18 },
    rpcUrls: [ARITHMOS_PUBLIC_RPC_URL],
  });
  if (actual !== 7_777_002) throw new Error("Wallet did not switch to Arithmos.");
  return actual;
}

async function switchWalletToRobinhood(provider: WalletProvider) {
  const actual = await switchWalletChain(provider, ROBINHOOD_CHAIN_ID, ROBINHOOD_CHAIN_HEX, {
    chainName: "Robinhood Chain",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: [ROBINHOOD_PUBLIC_RPC_URL],
    blockExplorerUrls: ["https://robinhoodchain.blockscout.com"],
  });
  if (actual !== ROBINHOOD_CHAIN_ID) throw new Error("Wallet did not switch to Robinhood Chain.");
  return actual;
}

function readLocalCache<T>(key: string): T | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function writeLocalCache(key: string, value: unknown) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota or private-mode failures.
  }
}

function actionUncertainStorageKey(owner: string, action: AuthorizedMarketAction, token: string) {
  return `arithmos.bridge.action-uncertain.v1:${owner.toLowerCase()}:${action}:${token.toLowerCase()}`;
}

function readUncertainAction(key: string): UncertainActionRecord | null {
  try {
    const raw = window.sessionStorage.getItem(key);
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<UncertainActionRecord>;
    return typeof value.amount === "string" && typeof value.createdAt === "number"
      ? { amount: value.amount, createdAt: value.createdAt }
      : null;
  } catch {
    return null;
  }
}

function writeUncertainAction(key: string, value: UncertainActionRecord) {
  try {
    window.sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Keep the in-memory submission guard even if session storage is unavailable.
  }
}

function clearUncertainAction(key: string) {
  try {
    window.sessionStorage.removeItem(key);
  } catch {
    // Ignore storage failures; the in-memory state still protects this open modal.
  }
}

export default function BridgeReadOnly({ walletAddress, walletProvider, connectWallet, manageWallet }: BridgeProps) {
  const [section, setSection] = useState<Section>(() => {
    const requested = new URLSearchParams(window.location.search).get("section");
    return sections.some(item => item.id === requested) ? requested as Section : "portfolio";
  });
  const [readiness, setReadiness] = useState<Readiness | null>(null);
  const [readinessOwner, setReadinessOwner] = useState("");
  const [readinessError, setReadinessError] = useState("");
  const [contractAddress, setContractAddress] = useState("");
  const [lookup, setLookup] = useState<FactoryLookupResult | null>(null);
  const [lookupError, setLookupError] = useState("");
  const [marketRegistrationLoading, setMarketRegistrationLoading] = useState(false);
  const [marketRegistrationResult, setMarketRegistrationResult] = useState<MarketRegistrationResult | null>(null);
  const [marketRegistrationMessage, setMarketRegistrationMessage] = useState("");
  const [marketRegistrationAddress, setMarketRegistrationAddress] = useState("");
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [walletChainId, setWalletChainId] = useState<number | null>(null);
  // Ledger creation asks the wallet to allow this site on Arithmos before the two signatures.
  const [signingAccess, setSigningAccess] = useState<"needed" | "requesting" | "granted">("needed");
  const [chainsOverview, setChainsOverview] = useState<ChainsOverview | null>(null);
  // System B list filters: one chain and/or a symbol, name or contract-address search (server-side).
  const [marketsFilter, setMarketsFilter] = useState<ListFilter>({ chainId: null, q: "" });
  const [portfolioFilter, setPortfolioFilter] = useState<ListFilter>({ chainId: null, q: "" });
  const marketsQuery = useDebounced(marketsFilter, 300);
  const portfolioQuery = useDebounced(portfolioFilter, 300);
  const marketsFilterRef = useRef(marketsQuery);
  const portfolioFilterRef = useRef(portfolioQuery);
  marketsFilterRef.current = marketsQuery;
  portfolioFilterRef.current = portfolioQuery;
  const withFilter = (params: URLSearchParams, filter: ListFilter) => {
    if (filter.chainId) params.set("chainId", String(filter.chainId));
    if (filter.q.trim()) params.set("q", filter.q.trim());
    return params;
  };
  const portfolioParams = (extra: Record<string, string> = {}) =>
    withFilter(new URLSearchParams({ owner: walletAddress, limit: "10", ...(systemB ? { held: "1" } : {}), ...extra }), portfolioFilterRef.current);
  const marketsParams = (extra: Record<string, string> = {}) =>
    withFilter(new URLSearchParams({ limit: "10", ...extra }), marketsFilterRef.current);
  const [chainsModal, setChainsModal] = useState<{ chainId: number | null } | null>(null);
  const [factoryPrefill, setFactoryPrefill] = useState<{ chainId: number; address: string } | null>(null);
  const [networkMessage, setNetworkMessage] = useState("");
  const [networkLoading, setNetworkLoading] = useState(false);
  const [robinhoodNetworkMessage, setRobinhoodNetworkMessage] = useState("");
  const [robinhoodNetworkLoading, setRobinhoodNetworkLoading] = useState(false);
  const [portfolio, setPortfolio] = useState<MarketPortfolio | null>(null);
  const [portfolioLoading, setPortfolioLoading] = useState(false);
  const [portfolioError, setPortfolioError] = useState("");
  const [marketDirectory, setMarketDirectory] = useState<MarketDirectory | null>(() =>
    readLocalCache<MarketDirectory>("arithmos.bridge.cache.markets.v1"));
  const [marketDirectoryLoading, setMarketDirectoryLoading] = useState(false);
  const [marketDirectoryError, setMarketDirectoryError] = useState("");
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [onboardingStep, setOnboardingStep] = useState<1 | 2 | 3>(1);
  const [ledgerPassword, setLedgerPassword] = useState("");
  const [ledgerPasswordConfirmation, setLedgerPasswordConfirmation] = useState("");
  const [ledgerCredentialStored, setLedgerCredentialStored] = useState(false);
  const [ledgerSubmitting, setLedgerSubmitting] = useState(false);
  const [ledgerMessage, setLedgerMessage] = useState("");
  const [ledgerTransactions, setLedgerTransactions] = useState<UserLedgerSetupPayload["transactions"]>([]);
  const [faucetLoading, setFaucetLoading] = useState(false);
  const [faucetMessage, setFaucetMessage] = useState("");
  const [faucetTxHash, setFaucetTxHash] = useState("");
  const [faucetClaimedLocal, setFaucetClaimedLocal] = useState(false);
  const [depositMarket, setDepositMarket] = useState<MarketDirectoryItem | null>(null);
  const [depositPurpose, setDepositPurpose] = useState<1 | 2>(1);
  const [depositUseNativeEth, setDepositUseNativeEth] = useState(false);
  const [depositAmount, setDepositAmount] = useState("");
  const [depositSubmitting, setDepositSubmitting] = useState(false);
  const [depositMessage, setDepositMessage] = useState("");
  const [depositTransactions, setDepositTransactions] = useState<MarketDepositStep[]>([]);
  const [depositSettlement, setDepositSettlement] = useState<DepositSettlement | null>(null);
  const [depositTxHash, setDepositTxHash] = useState("");
  const [depositBalance, setDepositBalance] = useState<bigint | null>(null);
  const depositChainRef = useRef<number | null>(null);
  const feeClaimChainRef = useRef<number | null>(null);
  const [relayFeePreview, setRelayFeePreview] = useState<string | null>(null);
  const [depositBalanceLoading, setDepositBalanceLoading] = useState(false);
  const [depositBalanceError, setDepositBalanceError] = useState("");
  const [backingPositions, setBackingPositions] = useState<SavedBackingPosition[]>([]);
  const [backingPositionsLoading, setBackingPositionsLoading] = useState(false);
  const [backingPositionsError, setBackingPositionsError] = useState("");
  const [pendingBridgeTxs, setPendingBridgeTxs] = useState<PendingBridgeTx[]>([]);
  const [releaseClaims, setReleaseClaims] = useState<ReleaseClaim[]>([]);
  // Claim buttons stay disabled (with a spinner) until the attestors have signed the release.
  const [releaseReady, setReleaseReady] = useState<Record<string, boolean>>({});
  const userActionRef = useRef<{ symbol: string; decimals: number } | null>(null);
  const [releaseClaiming, setReleaseClaiming] = useState("");
  const [releaseClaimMessage, setReleaseClaimMessage] = useState("");
  // Which claim the message belongs to, so the action window never shows another claim's result.
  const [releaseClaimMessageFor, setReleaseClaimMessageFor] = useState("");
  // Returns this wallet already claimed on the source chain. The status API can lag the source RPC
  // for a few blocks, so these are never offered for a second claim.
  const [claimedReleases, setClaimedReleases] = useState<string[]>([]);
  const [backingFilter, setBackingFilter] = useState<{ chainId: number | null; q: string }>({ chainId: null, q: "" });
  const [backingList, setBackingList] = useState<{ items: MarketDirectoryItem[]; nextCursor: number | null; loading: boolean; error: string }>({ items: [], nextCursor: null, loading: false, error: "" });
  const [backingTab, setBackingTab] = useState<"markets" | "positions">("markets");
  const backingRequest = useRef(0);
  const [portfolioChain, setPortfolioChain] = useState<"robinhood" | "arithmos">("robinhood");
  const [theme, setTheme] = useState<"light" | "dark">(() => {
    try {
      return window.localStorage.getItem("arithmos.bridge.theme") === "dark" ? "dark" : "light";
    } catch {
      return "light";
    }
  });
  const [userAction, setUserAction] = useState<{
    action: AuthorizedMarketAction;
    market: PortfolioMarket;
    positionId?: string;
  } | null>(null);
  const [actionAmount, setActionAmount] = useState("");
  const [actionBalance, setActionBalance] = useState<bigint | null>(null);
  const [actionBalanceLoading, setActionBalanceLoading] = useState(false);
  const [actionBalanceError, setActionBalanceError] = useState("");
  const [actionRecipient, setActionRecipient] = useState("");
  // The verified destination Ledger for a transfer, checked on-chain as the address is typed.
  const [recipientLookup, setRecipientLookup] = useState<{ input: string; result?: LedgerRecipient; error?: string; loading: boolean } | null>(null);
  useEffect(() => {
    const input = actionRecipient.trim();
    if (!/^0x[0-9a-fA-F]{40}$/.test(input)) {
      setRecipientLookup(input ? { input, loading: false, error: input.length >= 42 ? "Enter a full 0x address (40 hex characters)." : undefined } : null);
      return;
    }
    let cancelled = false;
    setRecipientLookup({ input, loading: true });
    const timer = window.setTimeout(() => {
      resolveLedgerRecipient(input)
        .then(result => { if (!cancelled) setRecipientLookup({ input, result, loading: false }); })
        .catch(error => { if (!cancelled) setRecipientLookup({ input, loading: false, error: error instanceof Error ? error.message : "This address is not an Arithmos Ledger or a wallet with one." }); });
    }, 350);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [actionRecipient]);
  const [actionPassword, setActionPassword] = useState("");
  const [keyModal, setKeyModal] = useState<"backup" | "restore" | null>(null);
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  const [factoryOpening, setFactoryOpening] = useState<{ message: string; error: boolean } | null>(null);
  const [ledgerBackupConfirmed, setLedgerBackupConfirmed] = useState(false);
  const [actionSubmitting, setActionSubmitting] = useState(false);
  const [actionMessage, setActionMessage] = useState("");
  // A wrong Ledger password opens a dialog instead of a line of text under the form.
  const [actionPasswordRejected, setActionPasswordRejected] = useState(false);
  const [actionNetworkLoading, setActionNetworkLoading] = useState(false);
  const [actionNetworkMessage, setActionNetworkMessage] = useState("");
  const [actionSubmissionUncertain, setActionSubmissionUncertain] = useState(false);
  const [actionUncertainKey, setActionUncertainKey] = useState("");
  const [actionTransactionHash, setActionTransactionHash] = useState("");
  const [actionKind, setActionKind] = useState<AuthorizedMarketAction | null>(null);
  const [actionStatus, setActionStatus] = useState<UserActionStatus | null>(null);
  const actionSubmitLock = useRef(false);
  const actionNetworkLock = useRef(false);
  const robinhoodNetworkLock = useRef(false);
  const uncertainActionCache = useRef(new Map<string, UncertainActionRecord>());
  const [feeClaimSubmitting, setFeeClaimSubmitting] = useState(false);
  const [feeClaimMessage, setFeeClaimMessage] = useState("");
  const [feeClaimResult, setFeeClaimResult] = useState<FeeClaimResult | null>(null);
  const [feeClaimStatus, setFeeClaimStatus] = useState<FeeClaimStatus | null>(null);
  // The fee claim being shown in the claim modal. Closing the modal only hides it;
  // status checks keep running so balances still refresh when the claim settles.
  const [feeClaimModal, setFeeClaimModal] = useState<{ market: PortfolioMarket; kind: "creator" | "backer"; amount: string } | null>(null);
  const [feeClaimError, setFeeClaimError] = useState("");
  function pendingTxsCacheKey(owner: string) {
    return `arithmos.bridge.pendingTxs.v1:${owner.toLowerCase()}`;
  }

  function recordPendingBridgeTx(tx: PendingBridgeTx) {
    if (!walletAddress) return;
    setPendingBridgeTxs(previous => {
      const next = [
        tx,
        ...previous.filter(item => item.txHash.toLowerCase() !== tx.txHash.toLowerCase()),
      ].slice(0, 12);
      writeLocalCache(pendingTxsCacheKey(walletAddress), next);
      return next;
    });
  }

  const releaseClaimsKey = (owner: string) => `arithmos.release-claims.${owner.toLowerCase()}`;
  useEffect(() => {
    setReleaseClaims(walletAddress ? readLocalCache<ReleaseClaim[]>(releaseClaimsKey(walletAddress)) ?? [] : []);
  }, [walletAddress]);
  const claimedReleasesKey = (owner: string) => `arithmos.claimed-releases.${owner.toLowerCase()}`;
  useEffect(() => {
    setClaimedReleases(walletAddress ? readLocalCache<string[]>(claimedReleasesKey(walletAddress)) ?? [] : []);
  }, [walletAddress]);
  const isReleaseClaimed = (hash: string | null | undefined) => Boolean(hash && claimedReleases.includes(hash.toLowerCase()));
  function markReleaseClaimed(hash: string) {
    if (!walletAddress) return;
    setClaimedReleases(previous => {
      if (previous.includes(hash.toLowerCase())) return previous;
      const next = [...previous, hash.toLowerCase()].slice(-200);
      writeLocalCache(claimedReleasesKey(walletAddress), next);
      return next;
    });
  }
  function upsertReleaseClaim(claim: ReleaseClaim | null, removeHash?: string) {
    if (!walletAddress) return;
    setReleaseClaims(previous => {
      const target = (claim?.transactionHash ?? removeHash ?? "").toLowerCase();
      const others = previous.filter(item => item.transactionHash.toLowerCase() !== target);
      const next = claim ? [...others, claim] : others;
      if (next.length === previous.length && claim && previous.some(item => item.transactionHash.toLowerCase() === target)) return previous;
      writeLocalCache(releaseClaimsKey(walletAddress), next);
      return next;
    });
  }
  /** Tracks a System B return status: remembers it while it waits for the user's claim. */
  function trackReleaseStatus(status: UserActionStatus, symbol: string, decimals: number) {
    if (!status.transactionHash) return;
    if (status.status === "awaiting-release" && typeof status.logIndex === "number" && status.sourceChainId
      && !isReleaseClaimed(status.transactionHash)) {
      upsertReleaseClaim({
        transactionHash: status.transactionHash,
        logIndex: status.logIndex,
        sourceChainId: status.sourceChainId,
        symbol,
        decimals,
        netAmount: status.netAmount ?? "0",
      });
    } else if (status.status !== "unavailable" && status.status !== "pending-arithmos") {
      upsertReleaseClaim(null, status.transactionHash);
    }
  }
  const pendingReleaseKeys = [
    ...releaseClaims.map(claim => `${claim.transactionHash.toLowerCase()}:${claim.logIndex}`),
    ...(actionStatus?.status === "awaiting-release" && actionStatus.transactionHash && typeof actionStatus.logIndex === "number"
      ? [`${actionStatus.transactionHash.toLowerCase()}:${actionStatus.logIndex}`]
      : []),
  ].filter((key, index, list) => list.indexOf(key) === index).sort().join(",");
  useEffect(() => {
    if (!pendingReleaseKeys) return;
    let cancelled = false;
    let timer = 0;
    const check = async () => {
      const keys = pendingReleaseKeys.split(",");
      const results = await Promise.all(keys.map(async key => {
        const [hash, index] = key.split(":");
        return [hash, await isReleaseClaimable(hash, Number(index))] as const;
      }));
      if (cancelled) return;
      setReleaseReady(previous => {
        const next = { ...previous };
        for (const [hash, ready] of results) if (ready || !next[hash]) next[hash] = ready;
        return next;
      });
      if (results.some(([, ready]) => !ready)) timer = window.setTimeout(() => void check(), 6000);
    };
    void check();
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [pendingReleaseKeys]);
  const releaseIsReady = (hash: string) => Boolean(releaseReady[hash.toLowerCase()]);

  async function claimRelease(claim: ReleaseClaim) {
    const provider = walletProvider ?? undefined;
    const chain = chainFor(claim.sourceChainId);
    if (!provider || !walletAddress || !chain) {
      setReleaseClaimMessage("Connect your wallet to claim. No transaction was sent.");
      return;
    }
    setReleaseClaiming(claim.transactionHash);
    setReleaseClaimMessageFor(claim.transactionHash.toLowerCase());
    setReleaseClaimMessage(`Confirm the claim on ${chain.name} in your wallet.`);
    try {
      const result = await claimSourceRelease({ provider, account: walletAddress, chain, transactionHash: claim.transactionHash, logIndex: claim.logIndex });
      setWalletChainId(chain.chainId);
      setReleaseClaimMessage(result.confirmed
        ? `Claimed on ${chain.name}. The tokens are in your wallet.`
        : `The ${chain.name} claim is pending.`);
      if (result.confirmed) {
        markReleaseClaimed(claim.transactionHash);
        upsertReleaseClaim(null, claim.transactionHash);
        setActionStatus(previous => previous && previous.transactionHash?.toLowerCase() === claim.transactionHash.toLowerCase()
          ? { ...previous, status: "source-released", sourceReleased: true, sourceTransactionHash: result.transactionHash }
          : previous);
        void refreshPortfolioNow();
      }
    } catch (error) {
      setReleaseClaimMessage(walletErrorCode(error) === 4001
        ? "You cancelled the claim. No transaction was sent."
        : error instanceof Error ? error.message : "The claim did not go through.");
    } finally {
      setReleaseClaiming("");
    }
  }

  useEffect(() => {
    userActionRef.current = userAction ? { symbol: userAction.market.symbol, decimals: userAction.market.decimals } : null;
  }, [userAction]);

  function removePendingBridgeTxs(hashes: Set<string>) {
    if (!walletAddress || hashes.size === 0) return;
    setPendingBridgeTxs(previous => {
      const next = previous.filter(item => !hashes.has(item.txHash.toLowerCase()));
      writeLocalCache(pendingTxsCacheKey(walletAddress), next);
      return next;
    });
  }

  async function refreshBackingPositions(owner = walletAddress, forceRefresh = false) {
    if (!owner) {
      setBackingPositions([]);
      setBackingPositionsLoading(false);
      setBackingPositionsError("");
      return;
    }
    const cacheKey = `arithmos.bridge.cache.backing.v1:${owner.toLowerCase()}`;
    if (!forceRefresh) {
      const cached = readLocalCache<SavedBackingPosition[]>(cacheKey);
      if (Array.isArray(cached) && cached.length > 0) {
        setBackingPositions(cached);
      }
    }
    setBackingPositionsLoading(true);
    try {
      const query = new URLSearchParams({ owner, ...(forceRefresh ? { refresh: "1" } : {}) });
      const response = await fetch(`/market-api/backing-positions?${query}`, { cache: "no-store" });
      const value = await response.json() as { positions?: SavedBackingPosition[]; message?: string };
      if (!response.ok) throw new Error(value.message || "Live backing positions are unavailable.");
      const next = Array.isArray(value.positions) ? value.positions : [];
      setBackingPositions(next);
      writeLocalCache(cacheKey, next);
      setBackingPositionsError("");
    } catch (error) {
      setBackingPositionsError(error instanceof Error ? error.message : "Live backing positions are unavailable.");
    } finally {
      setBackingPositionsLoading(false);
    }
  }
  // Markets this wallet backs (an open position on Arithmos); backer fees show only for these.
  const backedMarketIds = new Set(backingPositions.filter(position => { try { return BigInt(position.amount) > 0n; } catch { return false; } }).map(position => position.marketId.toLowerCase()));
  const onboardingWallet = useRef("");
  const systemB = readiness?.system === "B";
  const sourceChains = chainsOverview?.active ?? [];
  const chainFor = (chainId: number | undefined | null) => sourceChains.find(chain => chain.chainId === Number(chainId))
    ?? chainsOverview?.available.find(chain => chain.chainId === Number(chainId));
  useEffect(() => {
    if (!systemB) return;
    let cancelled = false;
    const load = () => fetchChainsOverview().then(next => { if (!cancelled) setChainsOverview(next); }).catch(() => undefined);
    void load();
    const timer = window.setInterval(load, 120_000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [systemB]);
  function refreshChains(fresh = false) {
    void fetchChainsOverview(fresh).then(setChainsOverview).catch(() => undefined);
  }
  function openFactoryFor(chain: SystemBChain, token: string) {
    setChainsModal(null);
    setFactoryPrefill({ chainId: chain.chainId, address: token });
    setSection("factory");
  }
  const ledgerReady = readinessOwner === walletAddress && readiness?.vault.status === "created";
  const networkReady = ledgerReady && walletChainId === 7_777_002;
  const faucetClaimed = Boolean(
    walletAddress && ((readinessOwner === walletAddress && readiness?.faucetClaimed) || faucetClaimedLocal),
  );
  const baseSelected = sections.find(item => item.id === section)!;
  const SYSTEM_B_DESCRIPTIONS: Partial<Record<Section, string>> = {
    portfolio: "See your wallet balances on every active chain and your Arithmos Ledger.",
    factory: "Paste a token address to list it on any active EVM chain, or activate a new chain.",
    market: "Bridge verified tokens from every active chain to Arithmos Network and keep them under post-quantum ML-DSA protection.",
  };
  const selected = systemB && SYSTEM_B_DESCRIPTIONS[section]
    ? { ...baseSelected, description: SYSTEM_B_DESCRIPTIONS[section]! }
    : baseSelected;

  function closeOnboarding() {
    setOnboardingOpen(false);
  }

  function closeUserAction() {
    if (actionNetworkLock.current || (actionSubmitLock.current && !actionTransactionHash && !actionSubmissionUncertain)) return;
    // A submitted Unshield/backing exit stays open until Robinhood releases the tokens (or the return reaches a final non-release outcome).
    // System B returns can close once the release is claimable: the claim stays in Portfolio.
    const claimable = systemB && actionStatus?.status === "awaiting-release";
    if (actionTransactionHash && actionKind && actionKind !== "transfer"
      && !isActionReleased(actionStatus) && !claimable && !isReleaseClaimed(actionStatus?.transactionHash ?? actionTransactionHash)
      && !(actionStatus && ACTION_FINAL_WITHOUT_RELEASE.has(actionStatus.status))) return;
    actionSubmitLock.current = false;
    setUserAction(null);
    setActionPasswordRejected(false);
    setActionPassword("");
    setActionKind(null);
    setActionStatus(null);
    setActionSubmissionUncertain(false);
    setActionUncertainKey("");
  }

  function allowRetryAfterUncertainAction() {
    if (!actionUncertainKey) return;
    clearUncertainAction(actionUncertainKey);
    uncertainActionCache.current.delete(actionUncertainKey);
    actionSubmitLock.current = false;
    setActionSubmissionUncertain(false);
    setActionUncertainKey("");
    setActionMessage("You confirmed no request is pending. Review the amount and authorize only once.");
  }

  async function submitFeeClaim(market: PortfolioMarket, kind: "creator" | "backer") {
    if (!walletProvider || !walletAddress) {
      setFeeClaimMessage("Connect the wallet that owns these fees. No transaction was sent.");
      return;
    }
    const amount = kind === "creator" ? market.creatorFeesClaimable : market.backerFeesClaimable;
    if (systemB) {
      const chain = chainFor(market.sourceChainId);
      if (!amount || BigInt(amount) === 0n || !market.sourceVault || !chain || !market.verified) {
        setFeeClaimMessage("This fee balance is zero, unverified, or its chain is not active.");
        return;
      }
      setFeeClaimSubmitting(true);
      setFeeClaimResult(null);
      setFeeClaimStatus(null);
      setFeeClaimError("");
      setFeeClaimModal({ market, kind, amount });
      feeClaimChainRef.current = chain.chainId;
      try {
        const result = await claimSystemBFees({
          provider: walletProvider, account: walletAddress, chain, sourceVault: market.sourceVault,
          marketId: market.marketId, amount: BigInt(amount), kind,
        });
        setWalletChainId(chain.chainId);
        setFeeClaimResult({ status: result.confirmed ? "confirmed" : "pending", transactionHash: result.transactionHash });
      } catch (error) {
        const message = error instanceof Error ? error.message : "Fee claim failed.";
        setFeeClaimMessage(message);
        setFeeClaimError(message);
      } finally {
        setFeeClaimSubmitting(false);
      }
      return;
    }
    const sourceVault = readiness?.contracts.robinhoodMarketVault.address;
    if (!amount || BigInt(amount) === 0n || !sourceVault || !market.verified) {
      setFeeClaimMessage("This fee balance is zero, unverified, or the Robinhood vault is not deployed.");
      return;
    }
    let chainId: number | null = null;
    try {
      chainId = decimalChain(await walletProvider.request({ method: "eth_chainId" }));
    } catch {
      setFeeClaimMessage("Could not verify the wallet network. No fee claim was sent.");
      return;
    }
    setWalletChainId(chainId);
    if (chainId !== ROBINHOOD_CHAIN_ID) {
      setRobinhoodNetworkMessage("Fee claims require Robinhood Chain (4663). Switch first; no claim was sent.");
      setFeeClaimMessage("Switch your wallet to Robinhood Chain before claiming fees. No transaction was sent.");
      return;
    }
    setFeeClaimSubmitting(true);
    setFeeClaimMessage("Confirm the fee claim in your wallet on Robinhood Chain.");
    setFeeClaimResult(null);
    setFeeClaimStatus(null);
    setFeeClaimError("");
    setFeeClaimModal({ market, kind, amount });
    try {
      const result = await claimMarketFees({
        provider: walletProvider,
        account: walletAddress,
        sourceVault,
        marketId: market.marketId,
        amount,
        kind,
        onSubmitted: transactionHash => setFeeClaimResult({ status: "pending", transactionHash }),
      });
      setFeeClaimResult(result);
      setFeeClaimMessage(result.status === "confirmed"
        ? "Robinhood confirmed the fee claim. Checking the corresponding Arithmos burn."
        : "The Robinhood transaction is pending. Its hash is shown below.");
    } catch (error) {
      const message = error instanceof Error ? error.message : "Fee claim failed.";
      setFeeClaimMessage(message);
      setFeeClaimError(message);
    } finally {
      setFeeClaimSubmitting(false);
    }
  }

  useEffect(() => {
    setLedgerPassword("");
    setLedgerPasswordConfirmation("");
    setLedgerTransactions([]);
    setLedgerMessage("");
    setFaucetMessage("");
    setFaucetTxHash("");
    setLedgerCredentialStored(walletAddress ? hasStoredUserLedgerCredential(walletAddress) : false);
    setDepositMarket(null);
    setDepositAmount("");
    setDepositTransactions([]);
    setDepositSettlement(null);
    setDepositTxHash("");
    setDepositMessage("");
    setUserAction(null);
    setActionPasswordRejected(false);
    setActionPassword("");
    setFeeClaimResult(null);
    setFeeClaimStatus(null);
    setFeeClaimMessage("");
    setFeeClaimModal(null);
    setFeeClaimError("");
    if (walletAddress) {
      const savedPending = readLocalCache<PendingBridgeTx[]>(pendingTxsCacheKey(walletAddress));
      const now = Date.now();
      const fresh = Array.isArray(savedPending)
        ? savedPending.filter(item => item && typeof item.txHash === "string" && now - Number(item.createdAt || 0) < 30 * 60_000)
        : [];
      setPendingBridgeTxs(fresh);
      writeLocalCache(pendingTxsCacheKey(walletAddress), fresh);
    } else {
      setPendingBridgeTxs([]);
    }
    void refreshBackingPositions(walletAddress);
  }, [walletAddress]);

  useEffect(() => {
    if (!walletAddress || pendingBridgeTxs.length === 0) return;
    let active = true;
    const depositTerminal = new Set([
      "credited",
      "refunded",
      "cancelled",
      "failed-source",
      "not-a-market-deposit",
      "invalid-destination",
      "invalid-deposit",
    ]);
    const actionTerminal = new Set(["completed", "cancelled", "source-cancelled", "failed-arithmos"]);
    const checkAll = async () => {
      const now = Date.now();
      const settled = new Set<string>();
      let refreshBacking = false;
      let refreshPortfolioNow = false;
      for (const tx of pendingBridgeTxs) {
        if (now - tx.createdAt > 30 * 60_000) {
          settled.add(tx.txHash.toLowerCase());
          continue;
        }
        try {
          if (tx.kind === "shield" || tx.kind === "backing") {
            const query = new URLSearchParams({ transactionHash: tx.txHash, owner: walletAddress });
            if (tx.chainId) query.set("chainId", String(tx.chainId));
            const res = await fetch(`/market-api/deposit-status?${query}`, { cache: "no-store" });
            if (!res.ok) continue;
            const data = await res.json() as DepositSettlement;
            if (depositTerminal.has(data.status)) {
              settled.add(tx.txHash.toLowerCase());
              if (data.status === "credited") {
                if (tx.kind === "backing") refreshBacking = true;
                refreshPortfolioNow = true;
              }
            }
          } else {
            const query = new URLSearchParams({ transactionHash: tx.txHash, owner: walletAddress });
            const res = await fetch(`/market-api/user-action-status?${query}`, { cache: "no-store" });
            if (!res.ok) continue;
            const data = await res.json() as UserActionStatus;
            if (systemB) trackReleaseStatus(data, tx.symbol, portfolio?.items.find(item => item.marketToken.toLowerCase() === tx.marketToken?.toLowerCase())?.decimals ?? 18);
            if (actionTerminal.has(data.status)) {
              settled.add(tx.txHash.toLowerCase());
              if (data.status === "completed") {
                if (tx.kind === "backing-exit") refreshBacking = true;
                refreshPortfolioNow = true;
              }
            }
          }
        } catch {
          // Retry on the next tick.
        }
      }
      if (!active) return;
      if (settled.size > 0) removePendingBridgeTxs(settled);
      if (refreshBacking) void refreshBackingPositions(walletAddress, true);
      if (refreshPortfolioNow) {
        try {
          const query = portfolioParams();
          const res = await fetch(`/market-api/portfolio?${query}`, { cache: "no-store" });
          if (res.ok && active) {
            const nextPortfolio = await res.json() as MarketPortfolio;
            setPortfolio(nextPortfolio);
            if (!nextPortfolio.filtered) writeLocalCache(`arithmos.bridge.cache.portfolio.v1:${walletAddress.toLowerCase()}`, nextPortfolio);
          }
        } catch {
          // Non-fatal; periodic refresh will pick it up.
        }
      }
    };
    void checkAll();
    const interval = window.setInterval(() => void checkAll(), 10_000);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [walletAddress, pendingBridgeTxs]);

  useEffect(() => {
    if (!depositTxHash || !walletAddress) return;
    let active = true;
    let timer = 0;
    let attempts = 0;
    const terminal = new Set([
      "credited",
      "refunded",
      "cancelled",
      "failed-source",
      "not-a-market-deposit",
      "invalid-destination",
      "invalid-deposit",
    ]);
    const poll = async () => {
      attempts += 1;
      try {
        const query = new URLSearchParams({ transactionHash: depositTxHash, owner: walletAddress });
        if (depositChainRef.current) query.set("chainId", String(depositChainRef.current));
        const response = await fetch(`/market-api/deposit-status?${query}`, { cache: "no-store" });
        const payload = await response.json() as DepositSettlement;
        if (!active) return;
        setDepositSettlement(payload);
        setDepositMessage(payload.message || "Checking the two-chain deposit status.");
        if (payload.status === "credited" && payload.purpose === 2
          && payload.backingPosition && payload.marketId) {
          await refreshBackingPositions(walletAddress, true);
        }
        if (terminal.has(payload.status)) return;
      } catch {
        if (!active) return;
        setDepositMessage("Live settlement status is temporarily unavailable. The confirmed Robinhood transaction is still saved here.");
      }
      if (active && attempts < 60) timer = window.setTimeout(() => void poll(), 10_000);
      else if (active) setDepositMessage("Robinhood confirmed the deposit. Arithmos settlement is still pending; check the transaction again later.");
    };
    void poll();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [depositTxHash, walletAddress]);

  useEffect(() => {
    if (!feeClaimResult?.transactionHash || !walletAddress) return;
    let active = true;
    let timer = 0;
    let attempts = 0;
    let refreshedAfterPayout = false;
    const poll = async () => {
      attempts += 1;
      try {
        const query = new URLSearchParams({
          transactionHash: feeClaimResult.transactionHash,
          owner: walletAddress,
        });
        if (feeClaimChainRef.current) query.set("chainId", String(feeClaimChainRef.current));
        const response = await fetch(`/market-api/fee-claim-status?${query}`, { cache: "no-store" });
        const value = await response.json() as FeeClaimStatus;
        if (!active) return;
        setFeeClaimStatus(value);
        setFeeClaimMessage(value.message || "Checking fee-claim settlement on both chains.");
        if (value.status === "relaying" || value.status === "burned") {
          // Robinhood has paid the fees at this point, so wallet balances and fee cards change.
          if (!refreshedAfterPayout) {
            refreshedAfterPayout = true;
            const portfolioResponse = await fetch(`/market-api/portfolio?${portfolioParams({ refresh: "1" })}`, { cache: "no-store" });
            if (portfolioResponse.ok) setPortfolio(await portfolioResponse.json() as MarketPortfolio);
          }
          if (value.status === "burned") return;
        }
        if (value.status === "failed-source" || value.status === "not-a-fee-claim") return;
      } catch {
        if (active) setFeeClaimMessage("Fee-claim settlement status is temporarily unavailable. The Robinhood transaction hash remains available.");
      }
      if (active && attempts < 60) timer = window.setTimeout(() => void poll(), 10_000);
    };
    void poll();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [feeClaimResult, walletAddress]);

  useEffect(() => {
    if (!actionTransactionHash || !walletAddress || !actionKind || actionKind === "transfer") return;
    let active = true;
    let timer = 0;
    let attempts = 0;
    const terminal = new Set(["completed", ...ACTION_FINAL_WITHOUT_RELEASE]);
    const poll = async () => {
      attempts += 1;
      try {
        const query = new URLSearchParams({ transactionHash: actionTransactionHash, owner: walletAddress });
        const response = await fetch(`/market-api/user-action-status?${query}`, { cache: "no-store" });
        const value = await response.json() as UserActionStatus;
        if (!active) return;
        if (ACTION_TRANSIENT_STATUSES.has(value.status)) {
          // Keep the last good status (including the Robinhood release tx); only surface the warning.
          setActionMessage(value.message || "Live return settlement is temporarily unavailable. The Arithmos transaction hash remains available.");
        } else {
          setActionStatus(previous => mergeUserActionStatus(previous, value));
          if (systemB && userActionRef.current) trackReleaseStatus(value, userActionRef.current.symbol, userActionRef.current.decimals);
          setActionMessage(value.message || "Checking return settlement on both chains.");
          if (terminal.has(value.status)) return;
        }
      } catch {
        if (active) setActionMessage("Live return settlement is temporarily unavailable. The Arithmos transaction hash remains available.");
      }
      // The modal cannot be dismissed until release, so keep polling (backing off to 30s) instead of giving up.
      if (active) timer = window.setTimeout(() => void poll(), attempts < 60 ? 10_000 : 30_000);
    };
    void poll();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [actionTransactionHash, walletAddress, actionKind]);

  useEffect(() => {
    if (!marketRegistrationAddress || marketRegistrationResult?.status !== "confirmed") return;
    let active = true;
    let timer = 0;
    let attempts = 0;
    const pollFactory = async () => {
      attempts += 1;
      try {
        const response = await fetch(`/market-api/factory/lookup?address=${encodeURIComponent(marketRegistrationAddress)}`, {
          headers: { accept: "application/json" },
          cache: "no-store",
        });
        const value = await response.json() as FactoryLookupResult;
        if (!active) return;
        if (value.status === "eligible") {
          setLookup(value);
          if (value.candidate.marketFactoryStatus === "market-exists") {
            setMarketRegistrationMessage("The Robinhood market is registered and its matching Arithmos ERC-20 is confirmed.");
            const marketsResponse = await fetch(`/market-api/markets?${marketsParams()}`, { cache: "no-store" });
            if (marketsResponse.ok) setMarketDirectory(await marketsResponse.json() as MarketDirectory);
            return;
          }
          setMarketRegistrationMessage("Robinhood registration is confirmed. The relayer is waiting to create the matching Arithmos ERC-20.");
        }
      } catch {
        if (!active) return;
        setMarketRegistrationMessage("Robinhood registration is confirmed. Arithmos factory status is temporarily unavailable.");
      }
      if (active && attempts < 60) timer = window.setTimeout(() => void pollFactory(), 10_000);
      else if (active) setMarketRegistrationMessage("Robinhood registration is confirmed. Arithmos token creation is still pending; the transaction hash remains available.");
    };
    void pollFactory();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [marketRegistrationAddress, marketRegistrationResult?.status]);

  useEffect(() => {
    setFaucetClaimedLocal(false);
  }, [walletAddress]);

  useEffect(() => {
    setLedgerBackupConfirmed(walletAddress ? isUserLedgerBackupConfirmed(walletAddress) : false);
  }, [walletAddress, ledgerCredentialStored, keyModal]);

  useEffect(() => {
    if (section !== "backing") return;
    const timer = window.setTimeout(() => void loadBackingMarkets(false), backingFilter.q ? 300 : 0);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section, backingFilter.chainId, backingFilter.q]);

  useEffect(() => {
    if (section === "backing") setBackingTab(backingPositions.length ? "positions" : "markets");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section]);

  useEffect(() => {
    if (!mobileMoreOpen) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setMobileMoreOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mobileMoreOpen]);

  useEffect(() => {
    if (!walletAddress) {
      onboardingWallet.current = "";
      setOnboardingStep(1);
      setLedgerPassword("");
      setLedgerPasswordConfirmation("");
      setLedgerCredentialStored(false);
      setLedgerTransactions([]);
      setLedgerMessage("");
      setFaucetClaimedLocal(false);
      closeOnboarding();
      return;
    }
    setLedgerCredentialStored(hasStoredUserLedgerCredential(walletAddress));
    if (!readiness || readinessOwner !== walletAddress) {
      return;
    }
    if (readiness.vault.status === "created") {
      if (onboardingWallet.current !== walletAddress) closeOnboarding();
      return;
    }
    // Open setup only when the chain confirms there is no Ledger. A failed or unavailable
    // check is not proof that the wallet has no Ledger, so it must not prompt setup.
    if (readiness.vault.status !== "not-created") return;
    if (onboardingWallet.current !== walletAddress) {
      onboardingWallet.current = walletAddress;
      setOnboardingStep(1);
      setOnboardingOpen(true);
    }
  }, [walletAddress, readiness, readinessOwner]);

  useEffect(() => {
    if (!onboardingOpen) return;
    if (networkReady) setOnboardingStep(3);
    else if (ledgerReady) setOnboardingStep(2);
  }, [onboardingOpen, ledgerReady, networkReady]);

  useEffect(() => {
    if (!onboardingOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOnboardingOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [onboardingOpen]);

  useEffect(() => {
    let active = true;
    setReadiness(null);
    setReadinessOwner("");
    setReadinessError("");
    const load = async () => {
      try {
        const owner = walletAddress ? `?owner=${encodeURIComponent(walletAddress)}` : "";
        const response = await fetch(`/market-api/readiness${owner}`, { cache: "no-store" });
        if (!response.ok) throw new Error(`Readiness returned HTTP ${response.status}.`);
        const value = await response.json() as Readiness;
        if (!active) return;
        setReadiness(value);
        setReadinessOwner(walletAddress);
        setReadinessError("");
      } catch (error) {
        if (!active) return;
        setReadinessError(error instanceof Error ? error.message : "Unable to verify market contract readiness.");
      }
    };
    void load();
    const interval = window.setInterval(() => void load(), 30_000);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [walletAddress]);

  useEffect(() => {
    let active = true;
    const cacheKey = walletAddress ? `arithmos.bridge.cache.portfolio.v1:${walletAddress.toLowerCase()}` : "";
    const cachedPortfolio = cacheKey ? readLocalCache<MarketPortfolio>(cacheKey) : null;
    setPortfolio(cachedPortfolio);
    setPortfolioError("");
    if (!walletAddress || readinessOwner !== walletAddress || !readiness) {
      setPortfolioLoading(false);
      return;
    }
    const load = async () => {
      setPortfolioLoading(true);
      try {
        const query = portfolioParams();
        const response = await fetch(`/market-api/portfolio?${query}`, { cache: "no-store" });
        const value = await response.json() as MarketPortfolio;
        if (!response.ok) throw new Error(value.message || `Portfolio returned HTTP ${response.status}.`);
        if (!active) return;
        setPortfolio(value);
        if (cacheKey && !value.filtered) writeLocalCache(cacheKey, value);
        setPortfolioError("");
      } catch (error) {
        if (!active) return;
        setPortfolioError(error instanceof Error ? error.message : "Unable to read live market balances.");
      } finally {
        if (active) setPortfolioLoading(false);
      }
    };
    void load();
    const interval = window.setInterval(() => void load(), 60_000);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [walletAddress, readinessOwner, readiness?.vault.address, readiness?.vault.status, portfolioQuery]);

  useEffect(() => {
    let active = true;
    const load = async () => {
      setMarketDirectoryLoading(true);
      try {
        const response = await fetch(`/market-api/markets?${marketsParams()}`, { cache: "no-store" });
        const value = await response.json() as MarketDirectory;
        if (!response.ok) throw new Error(value.message || `Market directory returned HTTP ${response.status}.`);
        if (!active) return;
        setMarketDirectory(value);
        if (!value.filtered) writeLocalCache("arithmos.bridge.cache.markets.v1", value);
        setMarketDirectoryError("");
      } catch (error) {
        if (!active) return;
        setMarketDirectoryError(error instanceof Error ? error.message : "Unable to read the on-chain market directory.");
      } finally {
        if (active) setMarketDirectoryLoading(false);
      }
    };
    void load();
    const interval = window.setInterval(() => void load(), 30_000);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [section === "market" || section === "backing", marketsQuery]);

  useEffect(() => {
    const provider = walletProvider ?? undefined;
    setWalletChainId(null);
    setNetworkMessage("");
    setActionNetworkMessage("");
    if (!provider || !walletAddress) {
      return;
    }
    const readChain = () => readWalletChain(provider).then(chain => setWalletChainId(chain));
    const onChainChanged = (chain: unknown) => {
      const nextChain = decimalChain(chain);
      setWalletChainId(nextChain);
      setRobinhoodNetworkMessage(nextChain === ROBINHOOD_CHAIN_ID ? "Wallet is on Robinhood Chain." : "");
      if (nextChain === ROBINHOOD_CHAIN_ID) {
        setFeeClaimMessage("");
        setMarketRegistrationMessage("");
        setDepositMessage(current => current.startsWith("Switch your wallet to Robinhood Chain") ? "" : current);
      }
      if (nextChain === 7_777_002) {
        setLedgerMessage(current => current.startsWith("Ledger creation requires Arithmos") ? "" : current);
        setFaucetMessage(current => current.startsWith("The faucet requires Arithmos") ? "" : current);
      }
      setActionNetworkMessage(nextChain === 7_777_002
        ? "Arithmos is selected. Review the details, then authorize once."
        : "Wallet network changed. Switch to Arithmos before authorizing. No transaction was sent.");
    };
    void readChain();
    provider.on?.("chainChanged", onChainChanged);
    return () => provider.removeListener?.("chainChanged", onChainChanged);
  }, [walletAddress, walletProvider]);

  async function copyReceiveAddress(address: string) {
    try {
      await navigator.clipboard.writeText(address);
      setCopied(address);
      window.setTimeout(() => setCopied(current => current === address ? null : current), 1800);
    } catch {
      setCopied(null);
    }
  }

  async function createUserLedger(password: string) {
    const provider = walletProvider ?? undefined;
    const factoryAddress = readiness?.contracts.userVaultFactory.address;
    const verifierAddress = readiness?.contracts.actionVerifier.address;
    const relayerAddress = readiness?.userLedgerRelayerAddress;
    if (!walletAddress || !provider || !factoryAddress || !verifierAddress || !relayerAddress || !readiness?.userLedgerNonces) {
      setLedgerMessage("Ledger setup is not configured. No transaction was sent.");
      return;
    }
    if (!readiness.userLedgerSetupEnabled) {
      setLedgerMessage("The verified contracts and relayer are not ready. No transaction was sent.");
      return;
    }
    let chainId: number | null = null;
    try {
      chainId = decimalChain(await provider.request({ method: "eth_chainId" }));
    } catch {
      setLedgerMessage("Could not verify the wallet network. No Ledger transaction was sent.");
      return;
    }
    setWalletChainId(chainId);
    if (chainId !== 7_777_002) {
      setLedgerMessage("Ledger creation requires Arithmos (Chain ID 7777002). Switch networks first; no transaction was sent.");
      return;
    }

    setLedgerSubmitting(true);
    setLedgerMessage("");
    setLedgerTransactions([]);
    try {
      const result = await createUserLedgerOnchain({
        account: walletAddress,
        provider,
        factoryAddress,
        verifierAddress,
        relayerAddress,
        nonces: readiness.userLedgerNonces,
        password,
        passwordConfirmation: password,
      });
      setLedgerTransactions(result.transactions ?? []);
      setLedgerMessage(result.status === "confirmed"
        ? "Ledger and its ML-DSA key are confirmed on Arithmos."
        : result.status === "already-configured"
          ? "This wallet already has a confirmed Ledger and registered key."
          : "Some setup transactions confirmed. Review their on-chain statuses before retrying.");
      setLedgerPassword("");
      setLedgerPasswordConfirmation("");
      setLedgerCredentialStored(hasStoredUserLedgerCredential(walletAddress));

      const refreshed = await fetch(`/market-api/readiness?owner=${encodeURIComponent(walletAddress)}`, { cache: "no-store" });
      if (refreshed.ok) {
        const value = await refreshed.json() as Readiness;
        setReadiness(value);
        setReadinessOwner(walletAddress);
      }
      provider.request({ method: "eth_chainId" })
        .then(chain => setWalletChainId(decimalChain(chain)))
        .catch(() => {});
    } catch (error) {
      const details = error as Error & { transactionPayload?: UserLedgerSetupPayload };
      if (details.transactionPayload?.transactions?.length) {
        setLedgerTransactions(details.transactionPayload.transactions);
      }
      setLedgerMessage(userLedgerSetupErrorMessage(error));
      setLedgerCredentialStored(hasStoredUserLedgerCredential(walletAddress));
    } finally {
      setLedgerSubmitting(false);
    }
  }

  async function claimArithmosGas() {
    const provider = walletProvider ?? undefined;
    const faucetAddress = readiness?.contracts.nativeFaucet.address;
    if (!provider || !walletAddress || !readiness?.faucetClaimEnabled || !faucetAddress) {
      setFaucetMessage("The funded Arithmos faucet is not ready. No transaction was sent.");
      return;
    }
    let chainId: number | null = null;
    try {
      chainId = decimalChain(await provider.request({ method: "eth_chainId" }));
    } catch {
      setFaucetMessage("Could not verify the wallet network. No faucet claim was sent.");
      return;
    }
    setWalletChainId(chainId);
    if (chainId !== 7_777_002) {
      setFaucetMessage("The faucet requires Arithmos (Chain ID 7777002). Switch networks first; no claim was sent.");
      return;
    }
    setFaucetLoading(true);
    setFaucetMessage("");
    setFaucetTxHash("");
    try {
      await ensureArithmosChain(provider);
      const deadline = Math.floor(Date.now() / 1000) + 240;
      const signature = await signTypedData(
        provider,
        walletAddress,
        {
          name: "Arithmos Native Faucet",
          version: "1",
          chainId: 7_777_002,
          verifyingContract: faucetAddress,
        },
        "FaucetClaim",
        {
          FaucetClaim: [
            { name: "account", type: "address" },
            { name: "deadline", type: "uint256" },
          ],
        },
        { account: walletAddress, deadline: String(deadline) },
      );
      const accounts = await provider.request({ method: "eth_accounts" });
      if (
        typeof signature !== "string"
          || !/^0x[0-9a-fA-F]{130}$/.test(signature)
          || !Array.isArray(accounts)
          || !accounts.some(account => typeof account === "string" && account.toLowerCase() === walletAddress.toLowerCase())
      ) throw new Error("The connected wallet changed or returned an invalid signature.");

      const response = await fetch("/market-api/faucet/claim", {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify({ account: walletAddress, deadline, signature }),
      });
      const payload = await response.json() as {
        status?: string;
        error?: string;
        transaction?: { hash?: string; status?: string; blockNumber?: number };
      };
      if (!response.ok) throw new Error(payload.error || `Faucet claim returned HTTP ${response.status}.`);
      if (payload.status === "already-claimed") {
        setFaucetClaimedLocal(true);
        setFaucetMessage("This wallet has already claimed its one-time 10 ARITHM allocation.");
        return;
      }
      if (payload.status !== "confirmed" || !payload.transaction?.hash) {
        throw new Error("The faucet did not return a confirmed on-chain transaction.");
      }
      setFaucetClaimedLocal(true);
      setFaucetTxHash(payload.transaction.hash);
      setFaucetMessage(`10 ARITHM received in confirmed Arithmos transaction at block ${payload.transaction.blockNumber}.`);
      const refreshed = await fetch(`/market-api/readiness?owner=${encodeURIComponent(walletAddress)}`, { cache: "no-store" });
      if (refreshed.ok) {
        const value = await refreshed.json() as Readiness;
        setReadiness(value);
        setReadinessOwner(walletAddress);
      }
    } catch (error) {
      setFaucetMessage(userLedgerSetupErrorMessage(error).replace("No Ledger transaction was submitted.", "No faucet claim was submitted."));
    } finally {
      setFaucetLoading(false);
    }
  }

  // A market created moments ago may not be in the cached directory page yet: read it directly.
  async function loadBackingMarkets(more = false) {
    const request = ++backingRequest.current;
    const cursor = more ? backingList.nextCursor ?? 0 : 0;
    setBackingList(current => ({ ...current, loading: true, error: "", ...(more ? {} : { items: current.items }) }));
    try {
      const params = new URLSearchParams({ limit: "10", cursor: String(cursor) });
      if (backingFilter.chainId) params.set("chainId", String(backingFilter.chainId));
      if (backingFilter.q.trim()) params.set("q", backingFilter.q.trim());
      const response = await fetch(`/market-api/markets?${params}`, { cache: "no-store" });
      const payload = await response.json() as { items?: MarketDirectoryItem[]; nextCursor?: number | string | null; message?: string };
      if (request !== backingRequest.current) return;
      if (!response.ok) throw new Error(payload.message || "Markets are unavailable right now.");
      const next = payload.nextCursor === null || payload.nextCursor === undefined || payload.nextCursor === "" ? null : Number(payload.nextCursor);
      setBackingList(current => ({
        items: more ? [...current.items, ...(payload.items ?? [])] : payload.items ?? [],
        nextCursor: Number.isFinite(next as number) ? next : null,
        loading: false,
        error: "",
      }));
    } catch (error) {
      if (request !== backingRequest.current) return;
      setBackingList(current => ({ ...current, loading: false, error: error instanceof Error ? error.message : "Markets are unavailable right now." }));
    }
  }

  async function openFactoryMarket(chainId: number, token: string, purpose: 1 | 2) {
    const matches = (item: MarketDirectoryItem) => item.sourceChainId === chainId && item.sourceToken.toLowerCase() === token.toLowerCase();
    const existing = marketDirectory?.items.find(matches) ?? backingList.items.find(matches);
    if (existing) {
      openMarketDeposit(existing, purpose);
      return;
    }
    // A market created moments ago may not be in the cached directory yet, so
    // read it straight from the chain and retry for about 20 seconds.
    const label = purpose === 2 ? "Add backing" : "Shield";
    setFactoryOpening({ message: `Opening ${label}…`, error: false });
    for (let attempt = 0; attempt < 6; attempt += 1) {
      try {
        const params = new URLSearchParams({ chainId: String(chainId), q: token, refresh: "1" });
        const response = await fetch(`/market-api/markets?${params}`, { cache: "no-store" });
        const payload = await response.json() as { items?: MarketDirectoryItem[] };
        const found = payload.items?.find(matches);
        if (found) {
          setFactoryOpening(null);
          openMarketDeposit(found, purpose);
          return;
        }
      } catch {
        // retry below
      }
      if (attempt < 5) await new Promise(resolve => window.setTimeout(resolve, 3500));
    }
    setFactoryOpening({ message: "The market is still being indexed. Try again in a few seconds.", error: true });
  }

  function openMarketDeposit(item: MarketDirectoryItem, purpose: 1 | 2, useNativeEth = false) {
    setDepositMarket(item);
    setDepositUseNativeEth(useNativeEth && isWethMarket(item.sourceToken));
    setDepositPurpose(purpose);
    setRobinhoodNetworkMessage("");
    setDepositAmount("");
    setDepositTransactions([]);
    setDepositSettlement(null);
    setDepositTxHash("");
    setDepositMessage("");
  }

  function openUserAction(
    market: PortfolioMarket,
    action: AuthorizedMarketAction,
    positionId?: string,
  ) {
    const pendingAction = action === "unshield" || action === "backing-exit"
      ? pendingBridgeTxs.find(tx => tx.kind === action && (
        tx.marketToken?.toLowerCase() === market.marketToken.toLowerCase()
        || (!tx.marketToken && tx.symbol === market.symbol && tx.name === market.name)
      ))
      : undefined;
    const uncertainKey = walletAddress ? actionUncertainStorageKey(walletAddress, action, market.marketToken) : "";
    const uncertainAction = !pendingAction && uncertainKey
      ? uncertainActionCache.current.get(uncertainKey) ?? readUncertainAction(uncertainKey)
      : null;
    setUserAction({ action, market, ...(positionId ? { positionId } : {}) });
    setActionAmount(pendingAction?.amount ?? uncertainAction?.amount ?? "");
    setActionRecipient("");
    setActionPassword("");
    setActionMessage(pendingAction
      ? "This request is already submitted and still processing. No second request was sent."
      : uncertainAction
        ? "A previous request may still be processing. Check your activity before allowing another attempt."
        : "");
    setActionNetworkMessage("");
    setActionTransactionHash(pendingAction?.txHash ?? "");
    setActionKind(pendingAction ? action : null);
    setActionStatus(null);
    setActionUncertainKey(uncertainAction ? uncertainKey : "");
    setActionSubmissionUncertain(Boolean(uncertainAction));
    actionSubmitLock.current = Boolean(pendingAction || uncertainAction);
    if (pendingAction && uncertainKey) {
      clearUncertainAction(uncertainKey);
      uncertainActionCache.current.delete(uncertainKey);
    }
  }

  useEffect(() => {
    if (!depositMarket || !walletAddress) {
      setDepositBalance(null);
      setDepositBalanceLoading(false);
      setDepositBalanceError("");
      return;
    }
    const funding = systemB ? undefined : depositFundingFor(depositMarket, depositUseNativeEth);
    const cached = funding ? undefined : portfolio?.items.find(
      item => item.sourceToken.toLowerCase() === depositMarket.sourceToken.toLowerCase()
        && (!systemB || item.sourceChainId === depositMarket.sourceChainId),
    );
    if (cached?.robinhoodBalance) {
      try {
        setDepositBalance(BigInt(cached.robinhoodBalance));
      } catch {
        // Ignore malformed cached balance and refresh from RPC.
      }
    } else {
      setDepositBalance(null);
    }
    let cancelled = false;
    setDepositBalanceLoading(true);
    setDepositBalanceError("");
    // Balances are in the units the user types: underlying units for wrapper markets, wei for native ETH.
    const sourceReadUrl = systemB && depositMarket.sourceChainId ? `/market-api/v2/rpc/${depositMarket.sourceChainId}` : ROBINHOOD_READ_RPC_URL;
    const balancePromise = systemB
      ? depositMarket.sourceToken.toLowerCase() === NATIVE_TOKEN.toLowerCase()
        ? fetchNativeBalance(sourceReadUrl, walletAddress)
        : fetchErc20Balance(sourceReadUrl, depositMarket.sourceToken, walletAddress)
      : funding?.kind === "wrapper"
      ? Promise.all([
        fetchErc20Balance(ROBINHOOD_READ_RPC_URL, funding.underlying, walletAddress),
        fetchErc20Balance(ROBINHOOD_READ_RPC_URL, depositMarket.sourceToken, walletAddress),
      ]).then(([underlying, wrapped]) => underlying + wrapped / funding.scale)
      : funding?.kind === "native-eth"
        ? Promise.all([
          fetchNativeBalance(ROBINHOOD_READ_RPC_URL, walletAddress),
          fetchErc20Balance(ROBINHOOD_READ_RPC_URL, depositMarket.sourceToken, walletAddress),
        ]).then(([native, weth]) => native + weth)
        : fetchErc20Balance(ROBINHOOD_READ_RPC_URL, depositMarket.sourceToken, walletAddress);
    balancePromise
      .then(balance => {
        if (cancelled) return;
        setDepositBalance(balance);
        setDepositBalanceError("");
      })
      .catch(() => {
        if (cancelled) return;
        setDepositBalanceError(`Unable to read live ${systemB ? chainFor(depositMarket.sourceChainId)?.name ?? "wallet" : "Robinhood"} balance.`);
      })
      .finally(() => {
        if (!cancelled) setDepositBalanceLoading(false);
      });
    return () => { cancelled = true; };
  }, [depositMarket, walletAddress, portfolio, depositUseNativeEth, systemB]);

  // System B: show the relayer's current fee (paid in the source chain's native coin with the deposit).
  useEffect(() => {
    setRelayFeePreview(null);
    if (!systemB || !depositMarket?.sourceChainId) return;
    let cancelled = false;
    const chainId = depositMarket.sourceChainId;
    const load = () => fetchRelayFee(chainId).then(quote => { if (!cancelled) setRelayFeePreview(quote.fee); }).catch(() => undefined);
    void load();
    const timer = window.setInterval(load, 30_000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [systemB, depositMarket?.sourceChainId]);

  useEffect(() => {
    if (!userAction) {
      setActionBalance(null);
      setActionBalanceLoading(false);
      setActionBalanceError("");
      return;
    }
    if (userAction.action === "backing-exit" && userAction.positionId) {
      const position = backingPositions.find(item => item.positionId === userAction.positionId);
      setActionBalance(position ? BigInt(position.amount) : null);
      setActionBalanceLoading(false);
      setActionBalanceError("");
      return;
    }
    const userVault = readiness?.vault.address;
    if (!userVault) {
      setActionBalance(null);
      setActionBalanceLoading(false);
      setActionBalanceError("");
      return;
    }
    const cached = portfolio?.items.find(
      item => item.marketToken.toLowerCase() === userAction.market.marketToken.toLowerCase(),
    );
    if (cached?.arithmosBalance) {
      try {
        setActionBalance(BigInt(cached.arithmosBalance));
      } catch {
        // Ignore malformed cached balance and refresh from RPC.
      }
    } else {
      setActionBalance(null);
    }
    let cancelled = false;
    setActionBalanceLoading(true);
    setActionBalanceError("");
    fetchErc20Balance(ARITHMOS_READ_RPC_URL, userAction.market.marketToken, userVault)
      .then(balance => {
        if (cancelled) return;
        setActionBalance(balance);
        setActionBalanceError("");
      })
      .catch(() => {
        if (cancelled) return;
        setActionBalanceError("Unable to read live Ledger balance.");
      })
      .finally(() => {
        if (!cancelled) setActionBalanceLoading(false);
      });
    return () => { cancelled = true; };
  }, [userAction, readiness?.vault.address, backingPositions, portfolio]);

  async function submitUserAction(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (actionSubmitLock.current || actionSubmitting || actionTransactionHash || actionSubmissionUncertain) return;
    const provider = walletProvider ?? undefined;
    const userVault = readiness?.vault.address;
    const actionVerifier = readiness?.contracts.actionVerifier.address;
    const backingVault = readiness?.contracts.backingVault.address;
    if (!provider || !walletAddress || !userVault || !actionVerifier || !backingVault || !userAction) {
      setActionMessage("Wallet, Ledger, and verified contracts are required. No transaction was sent.");
      return;
    }
    if (walletChainId !== 7_777_002) {
      setActionNetworkMessage("Switch to Arithmos before authorizing. No transaction was sent.");
      return;
    }
    if (!readiness?.userActionsEnabled) {
      setActionMessage("Password authorization and the market relayer are not enabled. No transaction was sent.");
      return;
    }
    const parsedActionAmount = parseDecimalToBaseUnits(actionAmount, userAction.market.decimals);
    if (parsedActionAmount === null || parsedActionAmount <= 0n) {
      setActionMessage("Enter a valid token amount greater than zero.");
      return;
    }
    if (actionBalance !== null && parsedActionAmount > actionBalance) {
      setActionMessage(`Amount exceeds your available balance (${tokenBalance(actionBalance.toString(), userAction.market.decimals)} ${arithmosSymbolOf(userAction.market)}).`);
      return;
    }
    if (actionBalance === null || actionBalanceLoading) {
      setActionMessage("Wait for a verified Ledger balance before authorizing. No transaction was sent.");
      return;
    }
    const request = {
      action: userAction.action,
      provider,
      account: walletAddress,
      userVault,
      actionVerifier,
      backingVault,
      token: userAction.market.marketToken,
      amountText: actionAmount,
      decimals: userAction.market.decimals,
      recipientOwner: actionRecipient,
      positionId: userAction.positionId,
    };
    await runUserAction(
      () => submitAuthorizedMarketAction({ ...request, password: actionPassword }),
      "Preparing one authorization. Keep this window open while the request is processed.",
    );
  }

  async function runUserAction(
    execute: () => Promise<{ transactionHash: string; blockNumber: number; action: AuthorizedMarketAction }>,
    preparingMessage: string,
  ) {
    if (!userAction || !walletAddress) return;
    actionSubmitLock.current = true;
    setActionSubmitting(true);
    setActionMessage(preparingMessage);
    setActionTransactionHash("");
    let transactionConfirmed = false;
    let uncertainResponse = false;
    try {
      const result = await execute();
      setActionTransactionHash(result.transactionHash);
      transactionConfirmed = true;
      if (walletAddress) {
        const key = actionUncertainStorageKey(walletAddress, userAction.action, userAction.market.marketToken);
        clearUncertainAction(key);
        uncertainActionCache.current.delete(key);
      }
      setActionKind(result.action);
      setActionStatus(null);
      if (result.action === "unshield" || result.action === "backing-exit") {
        recordPendingBridgeTx({
          txHash: result.transactionHash,
          kind: result.action,
          symbol: userAction.market.symbol,
          name: userAction.market.name,
          amount: actionAmount.trim(),
          createdAt: Date.now(),
          marketToken: userAction.market.marketToken,
        });
      }
      setActionMessage(result.action === "unshield"
        ? `Arithmos confirmed the Unshield request in block ${result.blockNumber}. Robinhood release is a separate on-chain step.`
        : result.action === "backing-exit"
          ? `Arithmos confirmed the backing-exit request in block ${result.blockNumber}. Robinhood release is a separate on-chain step.`
          : `Arithmos confirmed the Ledger transfer in block ${result.blockNumber}.`);
      if (result.action === "backing-exit" && userAction.positionId) {
        await refreshBackingPositions(walletAddress);
      }
    } catch (error) {
      if (error instanceof MarketActionSubmissionUncertainError) {
        uncertainResponse = true;
        const key = actionUncertainStorageKey(walletAddress, userAction.action, userAction.market.marketToken);
        const record = { amount: actionAmount.trim(), createdAt: Date.now() };
        writeUncertainAction(key, record);
        uncertainActionCache.current.set(key, record);
        setActionUncertainKey(key);
        setActionSubmissionUncertain(true);
        setActionMessage(error.message);
      } else if (error instanceof Error && /incorrect password|damaged credential/i.test(error.message)) {
        setActionMessage("");
        setActionPasswordRejected(true);
      } else {
        setActionMessage(error instanceof Error ? error.message : "The authorized market action failed.");
      }
    } finally {
      setActionPassword("");
      if (transactionConfirmed) actionSubmitLock.current = true;
      else if (!uncertainResponse) actionSubmitLock.current = false;
      setActionSubmitting(false);
    }
  }

  async function createSystemBDeposit(provider: WalletProvider, userVault: string) {
    if (!depositMarket) return;
    const chain = chainFor(depositMarket.sourceChainId);
    const sourceVault = chain?.vault ?? (depositMarket.sourceChainId ? readiness?.sourceVaults?.[String(depositMarket.sourceChainId)] : undefined);
    if (!chain || !sourceVault) {
      setDepositMessage("This market's source chain is not active. No transaction was sent.");
      return;
    }
    const symbol = depositMarket.symbol;
    const amount = parseDecimalToBaseUnits(depositAmount, depositMarket.decimals);
    if (amount === null || amount <= 0n) {
      setDepositMessage("Enter a valid token amount greater than zero.");
      return;
    }
    if (depositBalance !== null && amount > depositBalance) {
      setDepositMessage(`Amount exceeds your ${chain.name} wallet balance (${tokenBalance(depositBalance.toString(), depositMarket.decimals)} ${symbol}).`);
      return;
    }
    setDepositSubmitting(true);
    setDepositMessage("");
    setDepositTransactions([]);
    setDepositSettlement(null);
    setDepositTxHash("");
    depositChainRef.current = chain.chainId;
    try {
      const result = await submitSystemBDeposit({
        provider,
        account: walletAddress,
        chain,
        sourceVault,
        userVault,
        sourceToken: depositMarket.sourceToken,
        amount,
        purpose: depositPurpose,
        onUpdate: step => {
          setWalletChainId(chain.chainId);
          setDepositTransactions(previous => {
            const next = { step: step.step, hash: step.hash, status: step.status } as MarketDepositStep;
            const index = previous.findIndex(item => item.hash === step.hash);
            return index < 0 ? [...previous, next] : previous.map(item => item.hash === step.hash ? next : item);
          });
        },
      });
      setDepositTxHash(result.transactionHash);
      recordPendingBridgeTx({
        txHash: result.transactionHash,
        kind: depositPurpose === 2 ? "backing" : "shield",
        symbol,
        name: depositMarket.name,
        amount: depositAmount.trim(),
        createdAt: Date.now(),
        chainId: chain.chainId,
      });
      setDepositMessage(result.confirmed
        ? `${chain.name} confirmed the deposit. Waiting for the Arithmos relay.`
        : "The wallet transaction is still pending. Its current status is shown below.");
    } catch (error) {
      setDepositMessage(walletErrorCode(error) === 4001
        ? "You cancelled in your wallet. No deposit was sent."
        : error instanceof Error ? error.message : `The ${chain.name} deposit failed.`);
    } finally {
      setDepositSubmitting(false);
    }
  }

  async function createMarketDeposit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (depositSubmitting || depositTxHash) return;
    const provider = walletProvider ?? undefined;
    const sourceVault = readiness?.contracts.robinhoodMarketVault.address;
    const userVault = readiness?.vault.address;
    if (!provider || !walletAddress || !depositMarket || !sourceVault || !userVault) {
      setDepositMessage("A connected wallet, verified market, and Ledger are required. No transaction was sent.");
      return;
    }
    if (!readiness?.marketDepositsEnabled || !depositMarket.verified) {
      setDepositMessage("Verified contracts, market data, and relayer are not ready. No transaction was sent.");
      return;
    }
    if (systemB) {
      await createSystemBDeposit(provider, userVault);
      return;
    }
    let chainId: number | null = null;
    try {
      chainId = decimalChain(await provider.request({ method: "eth_chainId" }));
    } catch {
      setDepositMessage("Could not verify the wallet network. No approval or deposit was sent.");
      return;
    }
    setWalletChainId(chainId);
    if (chainId !== ROBINHOOD_CHAIN_ID) {
      setRobinhoodNetworkMessage("Shielding and adding backing require Robinhood Chain (4663). Switch first; no transaction was sent.");
      setDepositMessage("Switch your wallet to Robinhood Chain before approving or depositing. No transaction was sent.");
      return;
    }
    const depositFunding = depositFundingFor(depositMarket, depositUseNativeEth);
    const inputDecimals = depositFunding?.kind === "wrapper" ? depositFunding.underlyingDecimals : depositMarket.decimals;
    const inputSymbol = depositFunding?.kind === "native-eth" ? "ETH" : underlyingSymbolOf(depositMarket);
    const parsedDepositAmount = parseDecimalToBaseUnits(depositAmount, inputDecimals);
    if (parsedDepositAmount === null || parsedDepositAmount <= 0n) {
      setDepositMessage("Enter a valid token amount greater than zero.");
      return;
    }
    if (depositBalance !== null && parsedDepositAmount > depositBalance) {
      setDepositMessage(`Amount exceeds your ${systemB ? "wallet" : "Robinhood wallet"} balance (${tokenBalance(depositBalance.toString(), inputDecimals)} ${inputSymbol}).`);
      return;
    }
    setDepositSubmitting(true);
    setDepositMessage("");
    setDepositTransactions([]);
    setDepositSettlement(null);
    setDepositTxHash("");
    try {
      const result = await submitMarketDeposit({
        provider,
        account: walletAddress,
        sourceVault,
        userVault,
        sourceToken: depositMarket.sourceToken,
        amountText: depositAmount,
        decimals: depositMarket.decimals,
        purpose: depositPurpose,
        funding: depositFunding,
        onUpdate: transaction => setDepositTransactions(previous => {
          const index = previous.findIndex(item => item.hash === transaction.hash);
          if (index < 0) return [...previous, transaction];
          return previous.map(item => item.hash === transaction.hash ? transaction : item);
        }),
      });
      if (result.status === "confirmed" && result.depositTransactionHash) {
        setDepositTxHash(result.depositTransactionHash);
        recordPendingBridgeTx({
          txHash: result.depositTransactionHash,
          kind: depositPurpose === 2 ? "backing" : "shield",
          symbol: depositMarket.symbol,
          name: depositMarket.name,
          amount: depositAmount.trim(),
          createdAt: Date.now(),
        });
        setDepositMessage("Robinhood confirmed the deposit. Waiting for the Arithmos relay.");
      } else if (result.status === "pending") {
        const pendingDeposit = result.transactions.find(transaction => transaction.step === "deposit");
        if (pendingDeposit) {
          setDepositTxHash(pendingDeposit.hash);
          recordPendingBridgeTx({
            txHash: pendingDeposit.hash,
            kind: depositPurpose === 2 ? "backing" : "shield",
            symbol: depositMarket.symbol,
            name: depositMarket.name,
            amount: depositAmount.trim(),
            createdAt: Date.now(),
          });
        }
        setDepositMessage("The wallet transaction is still pending. Its current status is shown below.");
      } else {
        setDepositMessage("The wallet transaction is still pending. Its current status is shown below.");
      }
    } catch (error) {
      const details = error as Error & { transaction?: MarketDepositStep };
      if (details.transaction) {
        setDepositTransactions(previous => [...previous, details.transaction!]);
      }
      setDepositMessage(error instanceof Error ? error.message : "The Robinhood deposit failed.");
    } finally {
      setDepositSubmitting(false);
    }
  }

  const [portfolioRefreshing, setPortfolioRefreshing] = useState(false);
  async function refreshPortfolioManually() {
    if (!walletAddress || portfolioRefreshing) return;
    setPortfolioRefreshing(true);
    try {
      await refreshPortfolioNow(true);
    } finally {
      setPortfolioRefreshing(false);
    }
  }

  async function refreshPortfolioNow(force = false) {
    if (!walletAddress) return;
    try {
      const response = await fetch(`/market-api/portfolio?${portfolioParams(force ? { refresh: "1" } : {})}`, { cache: "no-store" });
      if (response.ok) setPortfolio(await response.json() as MarketPortfolio);
    } catch {
      // The periodic portfolio refresh picks up the new balance.
    }
  }

  async function loadMorePortfolio() {
    if (!portfolio?.nextCursor || !walletAddress || portfolioLoading) return;
    setPortfolioLoading(true);
    try {
      const query = portfolioParams({ cursor: portfolio.nextCursor });
      const response = await fetch(`/market-api/portfolio?${query}`, { cache: "no-store" });
      const value = await response.json() as MarketPortfolio;
      if (!response.ok) throw new Error(value.message || `Portfolio returned HTTP ${response.status}.`);
      setPortfolio(previous => previous
        ? { ...value, items: [...previous.items, ...value.items] }
        : value);
      setPortfolioError("");
    } catch (error) {
      setPortfolioError(error instanceof Error ? error.message : "Unable to load more market balances.");
    } finally {
      setPortfolioLoading(false);
    }
  }

  async function goToMarketsPage(targetPage: number) {
    const safePage = Math.max(1, targetPage);
    if (marketDirectoryLoading) return;
    setMarketDirectoryLoading(true);
    try {
      const cursor = String((safePage - 1) * 10);
      const query = marketsParams({ cursor });
      const response = await fetch(`/market-api/markets?${query}`, { cache: "no-store" });
      const value = await response.json() as MarketDirectory;
      if (!response.ok) throw new Error(value.message || `Market directory returned HTTP ${response.status}.`);
      setMarketDirectory(value);
      setMarketDirectoryError("");
    } catch (error) {
      setMarketDirectoryError(error instanceof Error ? error.message : "Unable to load markets.");
    } finally {
      setMarketDirectoryLoading(false);
    }
  }

  async function refreshUserActionBalance() {
    const selectedAction = userAction;
    if (!selectedAction) return;
    if (selectedAction.action === "backing-exit" && selectedAction.positionId) {
      await refreshBackingPositions(walletAddress, true);
      return;
    }
    const userVault = readiness?.vault.address;
    if (!userVault) {
      setActionBalance(null);
      setActionBalanceError("Create your Ledger first.");
      return;
    }
    setActionBalanceLoading(true);
    setActionBalanceError("");
    try {
      const balance = await fetchErc20Balance(
        ARITHMOS_READ_RPC_URL,
        selectedAction.market.marketToken,
        userVault,
      );
      setActionBalance(balance);
    } catch {
      setActionBalanceError("Wallet switched, but the latest Ledger balance could not be refreshed.");
    } finally {
      setActionBalanceLoading(false);
    }
  }

  async function switchActionToArithmos() {
    if (actionNetworkLock.current || (actionSubmitLock.current && !actionSubmissionUncertain)) return;
    const actionLabel = userAction?.action === "unshield"
      ? "Unshield"
      : userAction?.action === "backing-exit"
        ? "backing exit"
        : "Ledger transfer";
    const provider = walletProvider ?? undefined;
    if (!provider || !walletAddress) {
      setActionNetworkMessage("Reconnect your wallet before switching networks. No transaction was sent.");
      return;
    }
    if (readiness?.chains.arithmos.status !== "ready") {
      setActionNetworkMessage("Arithmos is not verified as ready right now. No network switch or transaction was attempted.");
      return;
    }
    actionNetworkLock.current = true;
    setActionNetworkLoading(true);
    setActionNetworkMessage(`Confirm the network switch in your wallet. This will not submit your ${actionLabel}.`);
    try {
      const actual = await switchWalletToArithmos(provider);
      setWalletChainId(actual);
      setActionNetworkMessage(`Wallet is on Arithmos. No ${actionLabel.toLowerCase()} was sent; review the details and authorize separately.`);
      await refreshUserActionBalance();
    } catch (error) {
      const code = walletErrorCode(error);
      setActionNetworkMessage(code === 4001
        ? "You cancelled the network switch. No transaction was sent."
        : "Could not switch to Arithmos. No transaction was sent; check your wallet and try again.");
    } finally {
      actionNetworkLock.current = false;
      setActionNetworkLoading(false);
    }
  }

  /** Switches to a System B source chain (or Robinhood under System A). */
  async function switchSourceNetwork(chain: SystemBChain | undefined) {
    if (!chain) return switchRobinhoodNetwork();
    if (robinhoodNetworkLock.current) return;
    const provider = walletProvider ?? undefined;
    if (!provider || !walletAddress) {
      setRobinhoodNetworkMessage("Reconnect your wallet before switching networks. No transaction was sent.");
      return;
    }
    robinhoodNetworkLock.current = true;
    setRobinhoodNetworkLoading(true);
    setRobinhoodNetworkMessage(`Confirm the switch to ${chain.name} in your wallet. This will not approve or send a transaction.`);
    try {
      await ensureChain(provider, chain);
      setWalletChainId(chain.chainId);
      setRobinhoodNetworkMessage(`Wallet is on ${chain.name}. No transaction was sent.`);
    } catch (error) {
      setRobinhoodNetworkMessage(walletErrorCode(error) === 4001
        ? "You cancelled the network switch. No transaction was sent."
        : `Could not switch to ${chain.name}. No transaction was sent; check your wallet and try again.`);
    } finally {
      robinhoodNetworkLock.current = false;
      setRobinhoodNetworkLoading(false);
    }
  }

  async function switchRobinhoodNetwork() {
    if (robinhoodNetworkLock.current) return;
    const provider = walletProvider ?? undefined;
    if (!provider || !walletAddress) {
      setRobinhoodNetworkMessage("Reconnect your wallet before switching networks. No transaction was sent.");
      return;
    }
    if (readiness?.chains.robinhood.status !== "ready") {
      setRobinhoodNetworkMessage("Robinhood Chain is not verified as ready right now. No network switch or transaction was attempted.");
      return;
    }
    robinhoodNetworkLock.current = true;
    setRobinhoodNetworkLoading(true);
    setRobinhoodNetworkMessage("Confirm the switch to Robinhood Chain in your wallet. This will not approve or send a transaction.");
    try {
      const actual = await switchWalletToRobinhood(provider);
      setWalletChainId(actual);
      setRobinhoodNetworkMessage("Wallet is on Robinhood Chain. No approval, deposit, or fee claim was sent.");
    } catch (error) {
      setRobinhoodNetworkMessage(walletErrorCode(error) === 4001
        ? "You cancelled the network switch. No transaction was sent."
        : "Could not switch to Robinhood Chain. No transaction was sent; check your wallet and try again.");
    } finally {
      robinhoodNetworkLock.current = false;
      setRobinhoodNetworkLoading(false);
    }
  }

  useEffect(() => {
    if (walletChainId !== 7_777_002) setSigningAccess("needed");
  }, [walletChainId]);
  // WalletConnect (phones): the session already allows the account, so this step completes by itself.
  const autoAllowedFor = useRef("");
  useEffect(() => {
    if (walletChainId !== 7_777_002 || signingAccess !== "needed" || !walletProvider || !walletAddress) return;
    if (!(walletProvider as { isWalletConnect?: boolean }).isWalletConnect) return;
    const key = walletAddress.toLowerCase();
    if (autoAllowedFor.current === key) return; // only once; the button stays for a retry
    autoAllowedFor.current = key;
    void allowLedgerSigning();
  }, [walletChainId, signingAccess, walletProvider, walletAddress]);
  useEffect(() => {
    setSigningAccess("needed");
  }, [walletAddress]);

  async function allowLedgerSigning() {
    const provider = walletProvider ?? undefined;
    if (!provider || !walletAddress) {
      setNetworkMessage("Reconnect your wallet first. No transaction was sent.");
      return;
    }
    setSigningAccess("requesting");
    setNetworkMessage("Approve the connection request in your wallet.");
    try {
      // WalletConnect sessions are already approved per account and network; browser wallets such as
      // MetaMask keep per-site permissions, so ask them to allow this site again on Arithmos.
      const viaWalletConnect = Boolean((provider as { isWalletConnect?: boolean }).isWalletConnect);
      if (!viaWalletConnect) {
        try {
          await withWalletTimeout(provider.request({ method: "wallet_requestPermissions", params: [{ eth_accounts: {} }] }), WALLET_SWITCH_TIMEOUT_MS);
        } catch (error) {
          if (walletErrorCode(error) === 4001 || isWalletTimeout(error)) throw error;
          // The wallet does not support this request; the account check below is enough.
        }
      }
      const accounts = await withWalletTimeout(provider.request({ method: "eth_requestAccounts" }), WALLET_SWITCH_TIMEOUT_MS);
      const allowed = Array.isArray(accounts) && accounts.some(item => typeof item === "string" && item.toLowerCase() === walletAddress.toLowerCase());
      if (!allowed) {
        setSigningAccess("needed");
        setNetworkMessage(`Your wallet did not allow ${shortAddress(walletAddress)}. Choose this account in your wallet and try again.`);
        return;
      }
      let chain = await readWalletChain(provider);
      if (chain !== 7_777_002) {
        // The wallet is not really on Arithmos yet (common over WalletConnect): switch it now.
        setNetworkMessage("Confirm the switch to Arithmos in your wallet.");
        chain = await switchWalletToArithmos(provider).catch(error => {
          if (walletErrorCode(error) === 4001 || isWalletTimeout(error)) throw error;
          return null;
        });
      }
      if (chain !== null) setWalletChainId(chain);
      if (chain !== 7_777_002) {
        setSigningAccess("needed");
        setNetworkMessage("Your wallet is not on Arithmos yet. Open your wallet, switch to Arithmos (Chain ID 7777002), then tap Allow wallet connection again.");
        return;
      }
      setSigningAccess("granted");
      setNetworkMessage("");
    } catch (error) {
      setSigningAccess("needed");
      setNetworkMessage(walletErrorCode(error) === 4001
        ? "You declined the connection request. Allow it to create your Ledger. No transaction was sent."
        : isWalletTimeout(error)
          ? "Your wallet did not answer. Open your wallet app, approve the connection request, then try again. No transaction was sent."
          : "Could not confirm the wallet connection. Try again. No transaction was sent.");
    }
  }

  async function switchLedgerSetupToArithmos() {
    const provider = walletProvider ?? undefined;
    if (!provider || !walletAddress) {
      setNetworkMessage("Reconnect your wallet before switching networks. No transaction was sent.");
      return;
    }
    if (readiness?.chains.arithmos.status !== "ready") {
      setNetworkMessage("Arithmos is not verified as ready right now. No network switch or transaction was attempted.");
      return;
    }
    setNetworkLoading(true);
    setNetworkMessage("Confirm the switch to Arithmos in your wallet. Ledger creation will not start automatically.");
    try {
      const actual = await switchWalletToArithmos(provider);
      setWalletChainId(actual);
      setNetworkMessage("Wallet is on Arithmos. Next, allow the wallet connection.");
    } catch (error) {
      setNetworkMessage(walletErrorCode(error) === 4001
        ? "You cancelled the network switch. No transaction was sent."
        : isWalletTimeout(error)
          ? WALLET_SWITCH_TIMEOUT_MESSAGE
          : "Could not switch to Arithmos. No transaction was sent; check your wallet and try again.");
    } finally {
      setNetworkLoading(false);
    }
  }

  async function addOrSwitchArithmos() {
    const provider = walletProvider ?? undefined;
    if (!provider) {
      setNetworkMessage("No compatible wallet was detected. Connect a wallet to continue.");
      return;
    }
    if (!ledgerReady || !readiness?.vault.address) {
      setNetworkMessage("Create your Ledger first. Network setup will unlock after it is confirmed.");
      return;
    }
    if (readiness?.chains.arithmos.status !== "ready") {
      setNetworkMessage("Arithmos is not ready to add yet. Please try again later.");
      return;
    }
    setNetworkLoading(true);
    setNetworkMessage("");
    try {
      const actual = await switchWalletToArithmos(provider);
      setWalletChainId(actual);
      setNetworkMessage("Arithmos is ready in your wallet.");
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      setNetworkMessage(isWalletTimeout(error) ? WALLET_SWITCH_TIMEOUT_MESSAGE : message.includes("did not switch") ? message : "Your wallet could not add or switch networks. Please try again.");
    } finally {
      setNetworkLoading(false);
    }
  }

  async function checkListing(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLookup(null);
    setLookupError("");
    setMarketRegistrationResult(null);
    setMarketRegistrationAddress("");
    setMarketRegistrationMessage("");
    if (!/^0x[a-fA-F0-9]{40}$/.test(contractAddress.trim())) {
      setLookup({ status: "invalid", contractAddress: contractAddress.trim() });
      return;
    }
    setLoading(true);
    try {
      const response = await fetch(`/market-api/factory/lookup?address=${encodeURIComponent(contractAddress.trim())}`, {
        headers: { accept: "application/json" },
        cache: "no-store",
      });
      const value = await response.json() as FactoryLookupResult;
      if (!["invalid", "not-listed", "eligible", "unsupported", "unavailable"].includes(value.status)) {
        throw new Error("The market lookup returned an unexpected response.");
      }
      setLookup(value);
    } catch (error) {
      setLookupError(error instanceof Error ? error.message : "Token verification on Robinhood Chain is unavailable.");
    } finally {
      setLoading(false);
    }
  }

  async function registerMarketCandidate(candidate: FactoryCandidate) {
    const provider = walletProvider ?? undefined;
    const sourceVault = readiness?.contracts.robinhoodMarketVault.address;
    if (!provider || !walletAddress || !sourceVault) {
      setMarketRegistrationMessage("Connect a wallet and wait for the Robinhood vault check. No transaction was sent.");
      return;
    }
    if (!readiness?.marketRegistrationEnabled || candidate.marketFactoryStatus !== "ready-to-create") {
      setMarketRegistrationMessage("Market registration is locked until the Robinhood vault, Arithmos token factory, and relayer are verified.");
      return;
    }
    let chainId: number | null = null;
    try {
      chainId = decimalChain(await provider.request({ method: "eth_chainId" }));
    } catch {
      setMarketRegistrationMessage("Could not verify the wallet network. No registration was sent.");
      return;
    }
    setWalletChainId(chainId);
    if (chainId !== ROBINHOOD_CHAIN_ID) {
      setRobinhoodNetworkMessage("Market registration requires Robinhood Chain (4663). Switch first; no transaction was sent.");
      setMarketRegistrationMessage("Switch your wallet to Robinhood Chain before registering this market.");
      return;
    }
    setMarketRegistrationLoading(true);
    setMarketRegistrationResult(null);
    setMarketRegistrationAddress("");
    setMarketRegistrationMessage("Requesting two independent market-registration attestations.");
    try {
      const result = await registerPonsMarket({
        provider,
        account: walletAddress,
        sourceVault,
        candidate,
      });
      setMarketRegistrationResult(result);
      setMarketRegistrationAddress(candidate.address);
      setMarketRegistrationMessage(result.status === "confirmed"
        ? "Robinhood registration is confirmed. Waiting for the Arithmos market-token factory."
        : "The Robinhood registration transaction is pending. Its transaction hash is shown below.");
    } catch (error) {
      setMarketRegistrationMessage(error instanceof Error ? error.message : "Market registration failed.");
    } finally {
      setMarketRegistrationLoading(false);
    }
  }

  function chooseTheme(next: "light" | "dark") {
    setTheme(next);
    try {
      window.localStorage.setItem("arithmos.bridge.theme", next);
    } catch {
      // Ignore storage errors in private browsing.
    }
  }

  function toggleTheme() {
    setTheme(current => {
      const next = current === "light" ? "dark" : "light";
      try {
        window.localStorage.setItem("arithmos.bridge.theme", next);
      } catch {
        // Ignore storage errors in private browsing.
      }
      return next;
    });
  }

  return (
    <div className={`bridge-page bridge-demo bridge-readonly${theme === "light" ? " light-theme" : ""}`} data-testid="bridge-readonly">
      <header className="bridge-app-header">
        <a className="bridge-brand-link" href="https://arithmos.fun">
          <img src="/arithmos-logo.png" alt="Arithmos logo" />
          <div className="bridge-app-wordmark"><strong>Arithmos Ledger</strong></div>
        </a>
        <div className="bridge-header-right">
          {systemB && <ChainsBadge overview={chainsOverview} onOpen={() => setChainsModal({ chainId: null })} />}
          <button
            type="button"
            className="bridge-theme-toggle"
            onClick={toggleTheme}
            aria-label={theme === "light" ? "Switch to dark mode" : "Switch to light mode"}
            title={theme === "light" ? "Switch to dark mode" : "Switch to light mode"}
          >
            {theme === "light" ? <Moon size={15} /> : <Sun size={15} />}
          </button>
          {walletAddress
            ? <button type="button" className="bridge-header-wallet" title={walletAddress} onClick={manageWallet} aria-label="Open wallet options">{shortAddress(walletAddress)}</button>
            : <button type="button" className="bridge-header-connect" onClick={connectWallet} aria-label="Connect wallet" title="Connect wallet"><Wallet size={14} aria-hidden="true" /><span className="bridge-header-connect-label">Connect wallet</span></button>}
          <StatusLink />
        </div>
      </header>
      <div className="bridge-layout">
        <aside className="bridge-navigation" aria-label="Arithmos Ledger navigation">
          <nav className="bridge-tabs bridge-side-tabs">
            {sections.map((item, index) => (
              <button
                key={item.id}
                type="button"
                className={section === item.id ? "active" : ""}
                onClick={() => setSection(item.id)}
                aria-current={section === item.id ? "page" : undefined}
              >
                <span className="bridge-nav-index">{String(index + 1).padStart(2, "0")}</span>
                <span className="bridge-nav-label">{item.label}</span>
              </button>
            ))}
          </nav>
        </aside>
        <main className="bridge-content" tabIndex={-1}>
          <div className="bridge-section-top">
            <div className="bridge-section-title">
              <div>
                <h2>{selected.label}</h2>
                <p className="bridge-section-description">{selected.description}</p>
              </div>
            </div>
          </div>
          {/* The title scrolls away; only the Bridge filters stay pinned at the top while the list scrolls. */}
          {systemB && section === "market" && (
            <div className="bridge-section-top-sticky">
              <ListFilterBar chains={sourceChains} value={marketsFilter} onChange={setMarketsFilter} />
            </div>
          )}

          {section === "portfolio" && (
            <>
              {!ledgerReady && (
                <section className="portfolio-welcome">
                  <div className="portfolio-welcome-copy">
                    <span className="portfolio-eyebrow">YOUR ARITHMOS PORTFOLIO</span>
                    <h3>{walletAddress ? "Your ledger is next." : "Start with your wallet."}</h3>
                    <p>{walletAddress
                      ? "Connect your wallet, create your personal ledger, then add Arithmos. We’ll guide you one step at a time."
                      : "Connect the wallet you use for markets. We’ll check whether you already have an Arithmos Ledger."}</p>
                  </div>
                  <div className="portfolio-mark" aria-hidden="true"><img src="/arithmos-logo.png" alt="" /><i /><i /><i /></div>
                </section>
              )}
              <div className="portfolio-mobile-switcher" role="tablist" aria-label="Select portfolio account">
                <button
                  type="button"
                  role="tab"
                  aria-selected={portfolioChain === "robinhood"}
                  className={`portfolio-mobile-tab${portfolioChain === "robinhood" ? " active" : ""}`}
                  onClick={() => setPortfolioChain("robinhood")}
                >
                  {systemB ? <Wallet size={15} aria-hidden="true" /> : <img src="/robinhood-logo-transparent.png" alt="" aria-hidden="true" />}
                  <span>{systemB ? "Wallet" : "Robinhood"}</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={portfolioChain === "arithmos"}
                  className={`portfolio-mobile-tab${portfolioChain === "arithmos" ? " active" : ""}`}
                  onClick={() => setPortfolioChain("arithmos")}
                >
                  <img src="/arithmos-logo.png" alt="" aria-hidden="true" />
                  <span>Ledger</span>
                </button>
              </div>
              <div className="portfolio-account-row">
                <section
                  className={`bridge-panel account-card account-card-selectable${portfolioChain === "robinhood" ? " account-card-active" : " account-card-mobile-hidden"}`}
                  role="button"
                  tabIndex={0}
                  aria-pressed={portfolioChain === "robinhood"}
                  onClick={() => setPortfolioChain("robinhood")}
                  onKeyDown={event => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      setPortfolioChain("robinhood");
                    }
                  }}
                >
                  {!systemB && <img className="account-card-watermark" src="/robinhood-logo-transparent.png" alt="" aria-hidden="true" />}
                  <div className="account-card-content">
                    <div className="account-card-head">
                      <span className="readiness-overline">{systemB ? "YOUR WALLET" : "ROBINHOOD WALLET"}</span>
                      {portfolioChain === "robinhood" && <span className="account-card-pill">VIEWING</span>}
                    </div>
                    <h3>{walletAddress ? "Connected wallet" : "Not connected yet"}</h3>
                    {walletAddress
                      ? <div className="readiness-address-line"><code title={walletAddress}>{shortAddress(walletAddress)}</code><button type="button" onClick={event => { event.stopPropagation(); void copyReceiveAddress(walletAddress); }} aria-label={systemB ? "Copy wallet receive address" : "Copy Robinhood receive address"}><Copy size={15} />{copied === walletAddress ? "Copied" : "Receive"}</button></div>
                      : <button type="button" className="setup-primary" onClick={event => { event.stopPropagation(); connectWallet(); }}><Wallet size={15} />Connect wallet</button>}
                    <small>{systemB ? "Use this address to receive on any active chain. Connecting does not move funds." : "Use this address to receive on Robinhood. Connecting does not move funds."}</small>
                  </div>
                </section>
                <section
                  className={`bridge-panel account-card ledger-account-card account-card-selectable${portfolioChain === "arithmos" ? " account-card-active" : " account-card-mobile-hidden"}`}
                  role="button"
                  tabIndex={0}
                  aria-pressed={portfolioChain === "arithmos"}
                  onClick={() => setPortfolioChain("arithmos")}
                  onKeyDown={event => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      setPortfolioChain("arithmos");
                    }
                  }}
                >
                  <img className="account-card-watermark" src="/arithmos-logo.png" alt="" aria-hidden="true" />
                  <div className="account-card-content">
                    <div className="account-card-head">
                      <span className="readiness-overline">ARITHMOS LEDGER</span>
                      {portfolioChain === "arithmos" && <span className="account-card-pill">VIEWING</span>}
                    </div>
                    <h3>{ledgerReady ? "Your ledger is ready" : walletAddress ? "Create your ledger" : "Waiting for wallet"}</h3>
                    {ledgerReady && readiness?.vault.address
                      ? <div className="readiness-address-line"><code title={readiness.vault.address}>{shortAddress(readiness.vault.address)}</code><button type="button" onClick={event => { event.stopPropagation(); void copyReceiveAddress(readiness.vault.address!); }} aria-label="Copy Arithmos Ledger receive address"><Copy size={15} />{copied === readiness.vault.address ? "Copied" : "Receive"}</button></div>
                      : <p>{!walletAddress ? "Connect a wallet to check for your ledger." : readinessOwner !== walletAddress ? readinessError ? "We couldn’t check this wallet’s ledger. Try again shortly." : "Checking this wallet’s ledger…" : readiness?.vault.status === "not-created" ? "This wallet is ready to set up a personal ledger." : readiness?.vault.status === "factory-unavailable" ? "Ledger setup is not available right now." : readiness?.vault.status === "unavailable" ? "We couldn’t check this wallet’s ledger. Try again shortly." : readinessError ? "We couldn’t check this wallet’s ledger. Try again shortly." : "Checking this wallet’s ledger…"}</p>}
                    <small>{ledgerReady ? "Use this address when receiving on Arithmos." : "A personal ledger keeps your Arithmos activity connected to your wallet."}</small>
                    {ledgerReady && walletAddress && (!ledgerCredentialStored || !ledgerBackupConfirmed) && (
                      <div className="ledger-key-row" onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()} data-testid="ledger-key-row">
                        {!ledgerCredentialStored
                          ? <button type="button" className="ledger-key-chip ledger-key-chip-warn" onClick={() => setKeyModal("restore")} data-testid="button-restore-key"><KeyRound size={12} />Restore key to this browser</button>
                          : <button type="button" className="ledger-key-chip ledger-key-chip-warn" onClick={() => setKeyModal("backup")} data-testid="button-backup-key"><Download size={12} />Back up your key</button>}
                      </div>
                    )}
                  </div>
                </section>
              </div>
              <section className="bridge-panel portfolio-markets" aria-live="polite" data-testid="portfolio-market-balances">
                <div className="portfolio-markets-heading">
                  <div>
                    <span className="portfolio-eyebrow">{portfolioChain === "robinhood" ? systemB ? "WALLET · ALL CHAINS" : "ROBINHOOD WALLET" : "ARITHMOS LEDGER"}</span>
                    <h3>Balances</h3>
                    <p>{portfolioChain === "robinhood"
                      ? systemB ? "Tokens held in your connected wallet on every active chain." : "Tokens held in your connected Robinhood wallet."
                      : "Shielded tokens held in your Arithmos Ledger."}</p>
                  </div>
                  {walletAddress && (
                    <button
                      type="button"
                      className={`portfolio-refresh${portfolioRefreshing ? " spinning" : ""}`}
                      onClick={() => void refreshPortfolioManually()}
                      disabled={portfolioRefreshing}
                      aria-label={portfolioChain === "robinhood" ? "Refresh wallet balances" : "Refresh Ledger balances"}
                      title="Refresh balances"
                      data-testid="button-refresh-portfolio"
                    >
                      <RefreshCw size={12} />
                    </button>
                  )}
                </div>
                {systemB && walletAddress && <ListFilterBar chains={sourceChains} value={portfolioFilter} onChange={setPortfolioFilter} />}
                {portfolio?.filtered && portfolio.items.length === 0 && <p className="portfolio-empty">No balances match this filter.</p>}
                {systemB && releaseClaims.length > 0 && (
                  <div className="release-claims" role="status" data-testid="panel-release-claims">
                    <strong>Ready to claim</strong>
                    {releaseClaims.map(claim => {
                      const chain = chainFor(claim.sourceChainId);
                      return (
                        <div key={claim.transactionHash} className="release-claim-row">
                          <span>{tokenBalance(claim.netAmount, claim.decimals)} {claim.symbol}{chain ? <> on <ChainBadge name={chain.name} chainId={chain.chainId} small /></> : null}</span>
                          <button type="button" className="setup-primary" disabled={Boolean(releaseClaiming) || !releaseIsReady(claim.transactionHash)} onClick={() => void claimRelease(claim)} data-testid="button-claim-release-row">
                            {!releaseIsReady(claim.transactionHash)
                              ? <><LoaderCircle size={14} className="spin" />Waiting for confirmations…</>
                              : releaseClaiming === claim.transactionHash ? "Confirm in your wallet…" : `Claim on ${chain?.name ?? "source chain"}`}
                          </button>
                        </div>
                      );
                    })}
                    {releaseClaimMessage && <small>{releaseClaimMessage}</small>}
                  </div>
                )}
                {!systemB && portfolioChain === "robinhood" && walletAddress && walletChainId !== ROBINHOOD_CHAIN_ID && (
                  <div className="action-network-panel" role="status" data-testid="panel-robinhood-actions-network">
                    <div className="action-network-heading">
                      <strong>Robinhood actions need Robinhood Chain</strong>
                      <span>{walletChainId === null ? "Checking wallet…" : `Current: Chain ID ${walletChainId}`}</span>
                    </div>
                    <p>Shield, Add backing, and fee claims use Chain ID 4663. Switch first; the switch will not approve or send a transaction.</p>
                    <button
                      type="button"
                      className="setup-primary action-network-button"
                      onClick={() => void switchRobinhoodNetwork()}
                      disabled={robinhoodNetworkLoading || readiness?.chains.robinhood.status !== "ready"}
                      data-testid="button-switch-to-robinhood"
                    >
                      <Wallet size={14} />{robinhoodNetworkLoading ? "Confirm in your wallet…" : "Switch to Robinhood Chain"}
                    </button>
                    {robinhoodNetworkMessage && <small>{robinhoodNetworkMessage}</small>}
                  </div>
                )}
                {portfolioChain === "arithmos" && pendingBridgeTxs.filter(tx => tx.kind === "shield").map(tx => (
                  <p key={tx.txHash} className="bridge-pending-notice" role="status">
                    Your recent <strong>{tx.symbol}</strong> Shield deposit ({tx.amount} {tx.symbol}) is still processing on-chain and will appear in your Arithmos Ledger balance automatically once settlement completes (typically 2–5 minutes).
                  </p>
                ))}
                {portfolioChain === "robinhood" && !systemB && pendingBridgeTxs.filter(tx => tx.kind === "unshield" || tx.kind === "backing-exit").map(tx => (
                  <p key={tx.txHash} className="bridge-pending-notice" role="status">
                    Your recent <strong>{tx.symbol}</strong> {tx.kind === "backing-exit" ? "backing exit" : "Unshield"} ({tx.amount} {tx.symbol}) is still processing on-chain and will arrive in your Robinhood wallet automatically once settlement completes (typically 2–5 minutes).
                  </p>
                ))}
                {portfolioLoading && !portfolio && <p className="portfolio-empty">Reading balances from both networks…</p>}
                {portfolioError && <p role="alert" className="readonly-error">{portfolioError}</p>}
                {portfolio?.status === "not-configured" && <p className="portfolio-empty">{portfolio.message} No sample balances are shown.</p>}
                {portfolio?.status === "unavailable" && <p role="status" className="portfolio-empty">{portfolio.message}</p>}
                {portfolio?.status === "empty" && <p className="portfolio-empty">No Arithmos market-token contracts have been created yet.</p>}
                {portfolioChain === "arithmos" && portfolio && portfolio.items.length > 0
                  && !portfolio.items.some(hasLedgerBalance) && !portfolio.nextCursor && (
                  <p className="portfolio-empty">No shielded balances yet. Shield a token from your {systemB ? "wallet" : "Robinhood wallet"} to see it here.</p>
                )}
                {systemB && portfolioChain === "robinhood" && portfolio && !portfolioLoading
                  && !portfolio.items.some(hasWalletHolding) && !portfolio.nextCursor && (
                  <p className="portfolio-empty">No tokens from Arithmos markets in your wallet on any active chain{portfolio.filtered ? " for this filter" : ""}.</p>
                )}
                {portfolio?.items.filter(item => portfolioChain === "arithmos" ? hasLedgerBalance(item) : !systemB || hasWalletHolding(item)).map(item => (
                  <article className="portfolio-market-row" key={item.marketId}>
                    <div className="portfolio-market-identity">
                      <TokenLogo token={{ chainId: item.sourceChainId, address: item.sourceToken, symbol: item.symbol }} src={item.imageUrl} alt="" loading="lazy" fallback={<span className="portfolio-market-fallback">{item.symbol.slice(0, 1)}</span>} />
                      <div>
                        {systemB && item.sourceChainName && <ChainBadge name={item.sourceChainName} chainId={item.sourceChainId} />}
                        <strong>{item.name}</strong>
                        <span>{item.symbol}{systemB && <> <TokenLabelBadge label={item.label} /></>}</span>
                      </div>
                    </div>
                    {portfolioChain === "robinhood" ? (
                      !systemB && depositFundingFor(item, true) ? (
                        <div className="portfolio-market-balance">
                          <span>ROBINHOOD · EOA</span>
                          <UnwrapPanel
                            market={item}
                            walletProvider={walletProvider}
                            walletAddress={walletAddress}
                            variant="portfolio"
                            onUnwrapped={() => void refreshPortfolioNow()}
                          />
                        </div>
                      ) : (
                        <div className="portfolio-market-balance"><span>{systemB ? `${(item.sourceChainName ?? "Wallet").toUpperCase()} · EOA` : "ROBINHOOD · EOA"}</span><strong>{tokenBalance(item.robinhoodBalance, item.decimals)} {item.symbol}</strong></div>
                      )
                    ) : (
                      <div className="portfolio-market-balance"><span>ARITHMOS · LEDGER</span><strong>{tokenBalance(item.arithmosBalance, item.decimals)} {arithmosSymbolOf(item)}</strong></div>
                    )}
                    <div className="portfolio-market-price"><span>PRICE</span><strong>{price(item.priceUsd)}</strong><small>{item.priceUsd == null ? "Price unavailable" : "Live price"}</small></div>
                    {portfolioChain === "robinhood" ? (
                      <>
                        <div className="portfolio-user-actions">
                          <button
                            type="button"
                            disabled={!readiness?.marketDepositsEnabled || !ledgerReady || !item.verified}
                            onClick={() => openMarketDeposit(item, 1)}
                          >Shield</button>
                          <button
                            type="button"
                            disabled={!readiness?.marketDepositsEnabled || !ledgerReady || !item.verified}
                            onClick={() => openMarketDeposit(item, 2)}
                          >Add backing</button>
                        </div>
                        <div className="portfolio-fee-claims">
                          {(item.isCreator === true || (item.isCreator === undefined && !systemB) || (!!item.creatorFeesClaimable && BigInt(item.creatorFeesClaimable) > 0n)) && <div><span>CREATOR FEES</span><strong>{item.creatorFeesClaimable === null ? "Unavailable" : `${tokenBalance(item.creatorFeesClaimable, item.decimals)} ${item.symbol}`}</strong>
                            <button
                              type="button"
                              disabled={!item.verified || !(systemB ? item.sourceVault : readiness?.contracts.robinhoodMarketVault.address) || !item.creatorFeesClaimable || BigInt(item.creatorFeesClaimable) === 0n || (!systemB && walletChainId !== ROBINHOOD_CHAIN_ID) || feeClaimSubmitting}
                              onClick={() => void submitFeeClaim(item, "creator")}
                            >Claim creator fees</button>
                          </div>}
                          {(!systemB || backedMarketIds.has(item.marketId.toLowerCase()) || (!!item.backerFeesClaimable && BigInt(item.backerFeesClaimable) > 0n)) && <div><span>BACKER FEES</span><strong>{item.backerFeesClaimable === null ? "Unavailable" : `${tokenBalance(item.backerFeesClaimable, item.decimals)} ${item.symbol}`}</strong>
                            <button
                              type="button"
                              disabled={!item.verified || !(systemB ? item.sourceVault : readiness?.contracts.robinhoodMarketVault.address) || !item.backerFeesClaimable || BigInt(item.backerFeesClaimable) === 0n || (!systemB && walletChainId !== ROBINHOOD_CHAIN_ID) || feeClaimSubmitting}
                              onClick={() => void submitFeeClaim(item, "backer")}
                            >Claim backer fees</button>
                          </div>}
                        </div>
                      </>
                    ) : (
                      <div className="portfolio-user-actions">
                        <button
                          type="button"
                          disabled={!readiness?.userActionsEnabled || !item.verified || item.arithmosBalance === null}
                          onClick={() => openUserAction(item, "unshield")}
                        >Unshield</button>
                        <button
                          type="button"
                          disabled={!readiness?.userActionsEnabled || !item.verified || item.arithmosBalance === null}
                          onClick={() => openUserAction(item, "transfer")}
                        >Send to Ledger</button>
                      </div>
                    )}
                    {!item.verified && <p className="portfolio-market-warning">{item.verificationReason || "Market metadata has not been verified."} Balances above are live chain reads.</p>}
                  </article>
                ))}
                {portfolio?.message && portfolio.status === "partial" && <p className="portfolio-market-note">{portfolio.message}</p>}
                {feeClaimMessage && !feeClaimModal && !feeClaimResult && <p className="portfolio-market-note" role="status">{feeClaimMessage}</p>}
                {actionTransactionHash && actionKind && <div className="deposit-settlement">
                  <strong>{actionKind === "transfer" ? "Ledger transfer" : actionKind === "unshield" ? "Unshield settlement" : "Backing exit settlement"} · {actionStatus?.status ?? "confirmed on Arithmos"}</strong>
                  <span>{actionStatus?.message ?? actionMessage}</span>
                  <code title={actionTransactionHash}>{actionTransactionHash}</code>
                  {actionStatus?.requestId && <code title={actionStatus.requestId}>Return ID: {actionStatus.requestId}</code>}
                  {actionStatus?.sourceTransactionHash && <code title={actionStatus.sourceTransactionHash}>{systemB ? actionStatus.sourceChainName ?? "Source" : "Robinhood"} release: {actionStatus.sourceTransactionHash}</code>}
                </div>}
                {portfolio?.nextCursor && <button type="button" className="portfolio-load-more" onClick={() => void loadMorePortfolio()} disabled={portfolioLoading}>{portfolioLoading ? "Loading…" : "Load more markets"}</button>}
              </section>
              {!(ledgerReady && faucetClaimed) && <section className="bridge-panel setup-progress">
                <div className="setup-progress-heading"><div><span className="portfolio-eyebrow">GETTING STARTED</span><h3>Three steps to your Arithmos portfolio</h3></div><span className="setup-status">{networkReady ? "NETWORK READY" : ledgerReady ? "LEDGER READY" : walletAddress ? "SETUP IN PROGRESS" : "READY WHEN YOU ARE"}</span></div>
                <div className="setup-steps">
                  <article className={`setup-step ${ledgerReady ? "complete" : walletAddress ? "current" : "locked"}`}>
                    <span className="setup-step-number">{ledgerReady ? <Check size={16} /> : "01"}</span><div><strong>Create your Ledger</strong><p>{ledgerReady ? "Your ledger creation is confirmed." : walletAddress ? "Create a personal account for your Arithmos market tokens." : "Connect your wallet to begin."}</p>
                      {walletAddress && !ledgerReady && <button type="button" className="setup-text-button" onClick={() => setOnboardingOpen(true)}>View setup details</button>}
                    </div>
                  </article>
                  <article className={`setup-step ${networkReady ? "complete" : ledgerReady ? "current" : "locked"}`}>
                    <span className="setup-step-number">{networkReady ? <Check size={16} /> : ledgerReady ? "02" : <LockKeyhole size={14} />}</span><div><strong>Add Arithmos to your wallet</strong><p>{networkReady ? "Your wallet is connected to Arithmos." : ledgerReady ? "Add the network and switch with one wallet confirmation." : "Available after your Ledger is created."}</p>
                      {ledgerReady && !networkReady && <button type="button" className="setup-primary" onClick={() => void addOrSwitchArithmos()} disabled={networkLoading || readiness?.chains.arithmos.status !== "ready"}><Wallet size={15} />{networkLoading ? "Opening your wallet…" : "Add Arithmos to your wallet"}</button>}
                      {ledgerReady && readiness?.chains.arithmos.status !== "ready" && <small className="setup-feedback">Network setup is temporarily unavailable. Please try again later.</small>}
                      {networkMessage && ledgerReady && <small className="setup-feedback" role="status">{networkMessage}</small>}
                    </div>
                  </article>
                  <article className={`setup-step ${faucetClaimed ? "complete" : networkReady ? "current" : "locked"}`}>
                    <span className="setup-step-number">{faucetClaimed ? <Check size={16} /> : networkReady ? "03" : <LockKeyhole size={14} />}</span>
                    <div>
                      <strong>Get free ARITHM for transactions</strong>
                      <p>{faucetClaimed
                        ? "10 ARITHM claimed for this wallet."
                        : networkReady
                          ? readiness?.faucetClaimEnabled
                            ? "Claim 10 ARITHM once for this wallet. The relayer pays gas."
                            : "The one-time faucet is not deployed and funded yet."
                          : "Available after your wallet is on Arithmos."}</p>
                      {networkReady && !readiness?.faucetClaimEnabled && !faucetClaimed && <span className="coming-soon">COMING SOON</span>}
                    </div>
                  </article>
                </div>
                {networkReady && (
                  <>
                    <div className="faucet-coming"><span className="faucet-mark"><img src="/arithmos-logo.png" alt="Arithmos" /></span><div><strong>10 ARITHM for fees</strong><p>One claim per wallet. The relayer pays the claim gas.</p></div>{!readiness?.faucetClaimEnabled && !faucetClaimed && <span className="coming-soon">COMING SOON</span>}</div>
                    <button type="button" className="setup-primary" onClick={() => void claimArithmosGas()} disabled={!readiness?.faucetClaimEnabled || faucetLoading || faucetClaimed}>
                      {faucetClaimed ? "Claimed" : faucetLoading ? "Claiming…" : "Claim 10 ARITHM"}
                    </button>
                    {faucetMessage && <small className="setup-feedback" role="status">{faucetMessage}</small>}
                    {faucetTxHash && <small className="setup-feedback">Confirmed transaction: {shortAddress(faucetTxHash)}</small>}
                  </>
                )}
              </section>}
            </>
          )}

          {section === "factory" && systemB && factoryOpening && (
            <p className={`factory-opening${factoryOpening.error ? " factory-opening-error" : ""}`} role="status" data-testid="factory-opening">
              {!factoryOpening.error && <RefreshCw size={13} className="factory-opening-spin" aria-hidden="true" />}
              {factoryOpening.message}
              {factoryOpening.error && <button type="button" onClick={() => setFactoryOpening(null)} aria-label="Dismiss"><X size={12} /></button>}
            </p>
          )}
          {section === "factory" && systemB && (
            <SystemBFactory
              overview={chainsOverview}
              walletAddress={walletAddress}
              walletProvider={walletProvider}
              connectWallet={connectWallet}
              registrationEnabled={Boolean(readiness?.marketRegistrationEnabled && !readiness?.temporarilyUnavailable)}
              prefill={factoryPrefill}
              onPrefillUsed={() => setFactoryPrefill(null)}
              onActivate={chainId => setChainsModal({ chainId })}
              depositsEnabled={Boolean(readiness?.marketDepositsEnabled && ledgerReady)}
              onOpenShield={(chainId, token) => void openFactoryMarket(chainId, token, 1)}
              onOpenBacking={(chainId, token) => void openFactoryMarket(chainId, token, 2)}
            />
          )}
          {section === "factory" && !systemB && (
            <section className="bridge-panel readonly-factory">
              <h3>Verify a Robinhood token</h3>
              <p>Checks the exact Robinhood contract address against PonsFamily launches or the Robinhood tokenized-stock allowlist, plus token metadata and the Arithmos factory mapping.</p>
              <form onSubmit={checkListing}>
                <label htmlFor="readonly-market-address">Robinhood token contract address</label>
                <input id="readonly-market-address" value={contractAddress} onChange={event => setContractAddress(event.target.value)} placeholder="0x…" spellCheck={false} autoComplete="off" />
                <button type="submit" className="demo-submit" disabled={loading}><Search size={15} />{loading ? "Checking…" : "Check listing"}</button>
              </form>
              {lookupError && <p role="alert" className="readonly-error">{lookupError}</p>}
              {lookup?.status === "eligible" && readiness?.marketRegistrationEnabled && walletChainId !== ROBINHOOD_CHAIN_ID && (
                <div className="action-network-panel" role="status" data-testid="panel-market-registration-network">
                  <div className="action-network-heading">
                    <strong>Market registration uses Robinhood Chain</strong>
                    <span>{walletChainId === null ? "Checking wallet…" : `Current: Chain ID ${walletChainId}`}</span>
                  </div>
                  <p>Switch to Chain ID 4663 before registration. Switching does not submit the registration.</p>
                  <button
                    type="button"
                    className="setup-primary action-network-button"
                    onClick={() => void switchRobinhoodNetwork()}
                    disabled={robinhoodNetworkLoading || readiness.chains.robinhood.status !== "ready"}
                    data-testid="button-switch-to-robinhood-registration"
                  >
                    <Wallet size={14} />{robinhoodNetworkLoading ? "Confirm in your wallet…" : "Switch to Robinhood Chain"}
                  </button>
                  {robinhoodNetworkMessage && <small>{robinhoodNetworkMessage}</small>}
                </div>
              )}
              {lookup && <LookupResult
                result={lookup}
                registrationEnabled={Boolean(readiness?.marketRegistrationEnabled)}
                registrationPaused={Boolean(readiness?.temporarilyUnavailable)}
                registrationNetworkReady={walletChainId === ROBINHOOD_CHAIN_ID}
                registrationLoading={marketRegistrationLoading}
                registrationSubmitted={Boolean(
                  marketRegistrationResult
                  && lookup.status === "eligible"
                  && marketRegistrationAddress.toLowerCase() === lookup.candidate.address.toLowerCase(),
                )}
                registrationMessage={marketRegistrationMessage}
                registrationResult={marketRegistrationResult}
                depositsEnabled={Boolean(readiness?.marketDepositsEnabled && ledgerReady)}
                onRegister={registerMarketCandidate}
                onOpenDeposit={(candidate, purpose) => {
                  const existing = marketDirectory?.items.find(
                    item => item.sourceToken.toLowerCase() === candidate.address.toLowerCase(),
                  );
                  const target: MarketDirectoryItem = existing ?? {
                    marketId: candidate.address,
                    sourceToken: candidate.address,
                    marketToken: candidate.marketTokenAddress ?? candidate.address,
                    name: candidate.name,
                    symbol: candidate.symbol,
                    decimals: candidate.decimals,
                    priceUsd: candidate.priceUsd,
                    priceSource: candidate.priceSource,
                    imageUrl: candidate.imageUrl,
                    listingUrl: candidate.listingUrl,
                    wrapper: candidate.wrapper ?? null,
                    verified: true,
                    verificationReason: null,
                  };
                  openMarketDeposit(target, purpose, Boolean(candidate.nativeEth));
                }}
              />}
              {!readiness?.marketRegistrationEnabled && <p className="readonly-note">{readiness?.temporarilyUnavailable
                ? "The network is busy right now, so transactions are paused for a moment. This page checks again automatically."
                : "Market creation is disabled. No registration transaction or Arithmos market factory is currently enabled."}</p>}
            </section>
          )}

          {section === "market" && (
            <section className="bridge-panel verified-market-directory" aria-live="polite">
              {marketDirectoryLoading && !marketDirectory && <p className="portfolio-empty">Reading the Arithmos market factory…</p>}
              {marketDirectory?.filtered && marketDirectory.items.length === 0 && <p className="portfolio-empty">No markets match this filter.</p>}
              {marketDirectoryError && <p role="alert" className="readonly-error">{marketDirectoryError}</p>}
              {marketDirectory?.status === "not-configured" && <p className="portfolio-empty">{marketDirectory.message} No sample markets are shown.</p>}
              {marketDirectory?.status === "unavailable" && <p role="status" className="portfolio-empty">{marketDirectory.message}</p>}
              {marketDirectory?.status === "empty" && <p className="portfolio-empty">The verified Arithmos market factory has no markets yet.</p>}
              {!!marketDirectory?.items.length && (
                <div className="market-directory-scroll">
                  {marketDirectory.items.map(item => (
                    <article className="market-directory-row" key={item.marketId}>
                      <div className="market-directory-identity">
                        <TokenLogo token={{ chainId: item.sourceChainId, address: item.sourceToken, symbol: item.symbol }} src={item.imageUrl} alt="" loading="lazy" fallback={<span className="portfolio-market-fallback">{item.symbol.slice(0, 1)}</span>} />
                        <div>{systemB && item.sourceChainName && <ChainBadge name={item.sourceChainName} chainId={item.sourceChainId} />}<strong>{item.name}</strong><span>{item.symbol} · {systemB
                          ? item.verified ? "Verified" : "verification pending"
                          : item.verified ? (item.sourceLabel ? `${item.sourceLabel} verified` : "Verified") : "verification pending"}
                          {systemB && <> <TokenLabelBadge label={item.label} /></>}</span></div>
                      </div>
                      <div className="market-directory-price">
                        <span>{systemB ? "PRICE" : "ROBINHOOD PRICE"}</span>
                        <strong>{price(item.priceUsd)}</strong>
                        <small>{item.totalBacking ? `Backing: ${tokenBalance(item.totalBacking, item.decimals)} ${item.symbol}` : item.priceUsd == null ? "Price unavailable" : "Live price"}</small>
                      </div>
                      <div className="market-directory-address">
                        <span>{systemB ? `${(item.sourceChainName ?? "SOURCE").toUpperCase()} TOKEN` : "ROBINHOOD TOKEN"}</span>
                        {/* Wrapper markets show the original token (USDG), not the arithmUSDG wrapper. */}
                        {systemB && item.native
                          ? <code className="token-ca-native">Native {chainFor(item.sourceChainId)?.native.symbol ?? "coin"}</code>
                          : <a className="token-ca-link" href={systemB
                          ? `${chainFor(item.sourceChainId)?.explorer ?? ""}/token/${item.sourceToken}`
                          : robinhoodAddressUrl(item.wrapper?.underlying ?? item.sourceToken)} target="_blank" rel="noreferrer" title={systemB ? `View ${item.sourceToken} on ${item.sourceChainName ?? "the source"} explorer` : `View ${item.wrapper?.underlying ?? item.sourceToken} on Robinhood Explorer`}>
                          <code>{systemB && item.native ? "Native coin" : shortAddress(item.wrapper?.underlying ?? item.sourceToken)}</code>
                          <ExternalLink size={11} />
                        </a>}
                        {!(systemB && item.native) && <button type="button" onClick={() => void copyReceiveAddress(item.wrapper?.underlying ?? item.sourceToken)}><Copy size={12} />{copied === (item.wrapper?.underlying ?? item.sourceToken) ? "Copied" : "Copy address"}</button>}
                      </div>
                      <div className="market-directory-address">
                        <span>ARITHMOS TOKEN</span>
                        <a className="token-ca-link" href={arithmosTokenUrl(item.marketToken)} target="_blank" rel="noreferrer" title={`View ${item.marketToken} on Arithmos Explorer`}>
                          <code>{shortAddress(item.marketToken)}</code>
                          <ExternalLink size={11} />
                        </a>
                        <button type="button" onClick={() => void copyReceiveAddress(item.marketToken)}><Copy size={12} />{copied === item.marketToken ? "Copied" : "Copy address"}</button>
                      </div>
                      <div className="market-deposit-actions">
                        <button
                          type="button"
                          onClick={() => openMarketDeposit(item, 1)}
                          disabled={!readiness?.marketDepositsEnabled || !ledgerReady || !item.verified}
                        >Shield</button>
                        <button
                          type="button"
                          onClick={() => openMarketDeposit(item, 2)}
                          disabled={!readiness?.marketDepositsEnabled || !ledgerReady || !item.verified}
                        >Add backing</button>
                      </div>
                      {!item.verified && <p className="portfolio-market-warning">{item.verificationReason || "Source listing and factory mapping have not been verified."} Market actions remain disabled.</p>}
                      {item.verified && item.listingUrl && <a className="market-directory-link" href={item.listingUrl} target="_blank" rel="noreferrer">{sourceLinkLabel(item.listingUrl)} <ExternalLink size={12} /></a>}
                    </article>
                  ))}
                </div>
              )}
              {marketDirectory?.message && marketDirectory.status === "partial" && <p className="portfolio-market-note">{marketDirectory.message}</p>}
              {marketDirectory && (marketDirectory.totalCount ?? marketDirectory.items.length) > 0 && (() => {
                const currentPage = marketDirectory.page ?? 1;
                const totalPages = marketDirectory.totalPages ?? (marketDirectory.nextCursor ? currentPage + 1 : currentPage);
                const totalCount = marketDirectory.totalCount ?? marketDirectory.items.length;
                const pages = Array.from({ length: totalPages }, (_, index) => index + 1);
                return (
                  <nav className="market-pagination" aria-label="Markets pages">
                    <span className="market-pagination-summary">
                      Page {currentPage} of {totalPages} · {totalCount} {totalCount === 1 ? "market" : "markets"} (ranked by backing)
                    </span>
                    <div className="market-pagination-controls">
                      <button
                        type="button"
                        className="market-pagination-btn"
                        disabled={marketDirectoryLoading || currentPage <= 1}
                        onClick={() => void goToMarketsPage(currentPage - 1)}
                      >
                        Prev
                      </button>
                      {pages.map(pageNumber => (
                        <button
                          key={pageNumber}
                          type="button"
                          className={`market-pagination-btn${pageNumber === currentPage ? " active" : ""}`}
                          disabled={marketDirectoryLoading || pageNumber === currentPage}
                          aria-current={pageNumber === currentPage ? "page" : undefined}
                          onClick={() => void goToMarketsPage(pageNumber)}
                        >
                          {pageNumber}
                        </button>
                      ))}
                      <button
                        type="button"
                        className="market-pagination-btn"
                        disabled={marketDirectoryLoading || currentPage >= totalPages}
                        onClick={() => void goToMarketsPage(currentPage + 1)}
                      >
                        Next
                      </button>
                    </div>
                  </nav>
                );
              })()}
              {marketDirectory?.items.length && !readiness?.marketDepositsEnabled
                ? <p className="market-directory-disabled-note">Shield and Add Backing stay disabled until the Robinhood vault, Arithmos bridge, and relayer pass readiness checks.</p>
                : null}
            </section>
          )}
          {section === "backing" && (() => {
            const usdOf = (amount: string | null | undefined, decimals: number, price: number | null | undefined) => {
              if (!amount || price == null) return null;
              try { return Number(BigInt(amount)) / 10 ** decimals * price; } catch { return null; }
            };
            const positionRows = backingPositions.map(position => {
              const market = portfolio?.items.find(item => item.marketId.toLowerCase() === position.marketId.toLowerCase())
                ?? (() => {
                  const entry = [...backingList.items, ...(marketDirectory?.items ?? [])].find(item => item.marketId.toLowerCase() === position.marketId.toLowerCase());
                  return entry ? { ...entry, robinhoodBalance: "0", arithmosBalance: "0", creatorFeesClaimable: null, backerFeesClaimable: null } : undefined;
                })();
              return { position, market, unlocked: Date.now() >= Number(position.unlockAt) * 1000 };
            });
            const lockedUsd = positionRows.reduce((sum, row) => sum + (row.market ? usdOf(row.position.amount, row.market.decimals, row.market.priceUsd) ?? 0 : 0), 0);
            const feesUsd = (portfolio?.items ?? []).reduce((sum, item) => sum + (usdOf(item.backerFeesClaimable, item.decimals, item.priceUsd) ?? 0), 0);
            const fmtUsd = (value: number) => value >= 1000 ? `$${(value / 1000).toFixed(1)}k` : `$${value.toFixed(2)}`;
            const canBack = Boolean(readiness?.marketDepositsEnabled && ledgerReady);
            return <section className={`backing-split backing-tab-${backingTab}`} data-testid="backing-split">
              <div className="backing-view-tabs" role="tablist" aria-label="Add backing views">
                <button type="button" role="tab" aria-selected={backingTab === "markets"} className={backingTab === "markets" ? "active" : ""} onClick={() => setBackingTab("markets")}>Markets</button>
                <button type="button" role="tab" aria-selected={backingTab === "positions"} className={backingTab === "positions" ? "active" : ""} onClick={() => setBackingTab("positions")}>Your backing{backingPositions.length ? ` (${backingPositions.length})` : ""}</button>
              </div>
              <div className="bridge-panel backing-split-markets" data-testid="backing-markets">
                <div className="market-directory-heading">
                  <div>
                    <span className="portfolio-eyebrow">BACK A MARKET</span>
                    <h3>Markets</h3>
                    <p>Deposit a verified market token from any active chain to back its liquidity on Arithmos.</p>
                  </div>
                </div>
                {systemB && <ListFilterBar chains={sourceChains} value={backingFilter} onChange={setBackingFilter} />}
                {backingList.error && <p className="portfolio-market-note" role="status">{backingList.error}</p>}
                {!backingList.items.length && !backingList.error && (
                  <p className="portfolio-empty">{backingList.loading ? "Loading markets…" : backingFilter.q || backingFilter.chainId ? "No markets match this filter." : "No verified markets are available yet. Register one in Factory first."}</p>
                )}
                <div className="backing-market-list">
                  {backingList.items.filter(item => item.verified).map(item => (
                    <article className="backing-market-row" key={`${item.sourceChainId ?? 0}:${item.sourceToken}`}>
                      <TokenLogo token={{ chainId: item.sourceChainId, address: item.sourceToken, symbol: item.symbol }} src={item.imageUrl} className="backing-token-avatar" alt="" loading="lazy" fallback={<span className="backing-token-fallback">{item.symbol.slice(0, 1)}</span>} />
                      <div className="backing-market-info">
                        <strong>{item.symbol} <span>{item.name}</span></strong>
                        <small>
                          {systemB && item.sourceChainName && <ChainBadge name={item.sourceChainName} chainId={item.sourceChainId} small />}
                          {item.totalBacking && item.totalBacking !== "0" ? `Backing ${tokenBalance(item.totalBacking, item.decimals)} ${item.symbol}` : "No backing yet"}
                        </small>
                      </div>
                      <button
                        type="button"
                        className="backing-add-button"
                        disabled={!canBack}
                        title={!walletAddress ? "Connect your wallet first" : !ledgerReady ? "Create your Ledger first" : undefined}
                        onClick={() => openMarketDeposit(item, 2)}
                      >Add backing</button>
                    </article>
                  ))}
                </div>
                {backingList.nextCursor !== null && (
                  <button type="button" className="backing-load-more" disabled={backingList.loading} onClick={() => void loadBackingMarkets(true)}>
                    {backingList.loading ? "Loading…" : "Load more"}
                  </button>
                )}
                {!canBack && <p className="bridge-action-footnote">{!walletAddress ? "Connect your wallet to add backing." : !ledgerReady ? "Create your Ledger in Portfolio to add backing." : "Backing deposits are paused while the relayer and contracts pass readiness checks."}</p>}
                <p className="bridge-action-footnote">Backing is locked for 7 days and earns a proportional share of 0.50% from every Shield and Unshield transaction in its market.</p>
              </div>
              <aside className="bridge-panel backing-split-positions" data-testid="backing-positions">
                <div className="market-directory-heading">
                  <div><span className="portfolio-eyebrow">YOUR POSITIONS</span><h3>Your backing</h3><p>Read from Arithmos contracts and confirmed event logs.</p></div>
                </div>
                {backingPositions.length > 0 && (
                  <div className="backing-summary">
                    <div><span>Positions</span><strong>{backingPositions.length}</strong></div>
                    <div><span>Locked value</span><strong>{lockedUsd > 0 ? `≈ ${fmtUsd(lockedUsd)}` : "—"}</strong></div>
                    <div><span>Claimable fees</span><strong>{feesUsd > 0 ? `≈ ${fmtUsd(feesUsd)}` : "—"}</strong></div>
                  </div>
                )}
                {pendingBridgeTxs.filter(tx => tx.kind === "backing").map(tx => (
                  <p key={tx.txHash} className="bridge-pending-notice" role="status">
                    Your recent <strong>{tx.symbol}</strong> backing deposit ({tx.amount} {tx.symbol}) is still processing and appears here once settlement completes (typically 2–5 minutes).
                  </p>
                ))}
                {backingPositionsError && <p className="portfolio-market-note" role="status">{backingPositionsError}</p>}
                {!backingPositions.length && !backingPositionsError && (
                  <p className="portfolio-empty">{backingPositionsLoading ? "Loading backing positions…" : walletAddress ? "No backing yet. Pick a market to start earning." : "Connect your wallet to see your backing."}</p>
                )}
                <div className="backing-position-list">
                  {positionRows.map(({ position, market, unlocked }) => (
                    <article className="backing-position-card" key={position.positionId}>
                      <TokenLogo token={{ chainId: market?.sourceChainId, address: market?.sourceToken, symbol: market?.symbol }} src={market?.imageUrl} className="backing-token-avatar" alt="" loading="lazy" fallback={<span className="backing-token-fallback">{market ? market.symbol.slice(0, 1) : "?"}</span>} />
                      <div className="backing-position-info">
                        <strong>{market ? `${tokenBalance(position.amount, market.decimals)} ${market.symbol}` : position.amount}</strong>
                        <small>
                          {systemB && market?.sourceChainName && <ChainBadge name={market.sourceChainName} chainId={market.sourceChainId} small />}
                          {unlocked ? "Unlocked" : `Unlocks ${new Date(Number(position.unlockAt) * 1000).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}`}
                        </small>
                      </div>
                      <button
                        type="button"
                        className="backing-exit-button"
                        disabled={!readiness?.userActionsEnabled || !unlocked || !market?.verified}
                        onClick={() => market && openUserAction(market, "backing-exit", position.positionId)}
                      >{unlocked ? "Exit" : "Locked"}</button>
                    </article>
                  ))}
                </div>
              </aside>
            </section>;
          })()}
          {section === "ledger" && <EmptyState title="Ledger actions use your local authorization" description="Sending tokens, Unshield, and backing exits require your Ledger password, wallet signature, and ML-DSA proof. The password stays in your browser." />}
          {section === "settings" && (
            <BridgeSettings
              walletAddress={walletAddress}
              ledgerReady={ledgerReady}
              ledgerAddress={ledgerReady ? readiness?.vault.address : undefined}
              registeredKeyHash={readinessOwner === walletAddress ? readiness?.userLedgerKeyHash : undefined}
              keyStored={ledgerCredentialStored}
              backupConfirmed={ledgerBackupConfirmed}
              onBackup={() => setKeyModal("backup")}
              onRestore={() => setKeyModal("restore")}
              theme={theme}
              onTheme={chooseTheme}
              connectWallet={connectWallet}
              manageWallet={manageWallet}
            />
          )}
          {section === "guide" && <BridgeGuide onNavigate={target => { setSection(target); window.scrollTo({ top: 0, behavior: "smooth" }); }} />}
          {section === "pools" && (
            <section className="pools-coming-section" aria-label="Arithmos Pools coming soon">
              <div className="portfolio-welcome pools-banner">
                <div className="portfolio-welcome-copy">
                  <span className="portfolio-eyebrow">COMING SOON · ARITHMOS POOLS</span>
                  <h3>Quantum-resistant swaps, directly inside your Ledger.</h3>
                  <p>
                    Arithmos Pools will let you swap shielded tokens directly—such as Token A to Token B—inside your personal Arithmos Ledger without unshielding back to Robinhood. Every swap stays protected by post-quantum ML-DSA authorization.
                  </p>
                </div>
                <div className="portfolio-mark" aria-hidden="true"><img src="/arithmos-logo.png" alt="" /><i /><i /><i /></div>
              </div>
              <div className="pools-highlights">
                <article className="bridge-panel pools-highlight-card">
                  <span>01 · LEDGER-NATIVE</span>
                  <h4>Direct Ledger Swaps</h4>
                  <p>Swap Token A to Token B directly between shielded balances inside your Ledger.</p>
                </article>
                <article className="bridge-panel pools-highlight-card">
                  <span>02 · ML-DSA SECURITY</span>
                  <h4>Post-Quantum Protection</h4>
                  <p>Every swap is authorized with local ML-DSA signatures so assets remain in quantum-resistant custody.</p>
                </article>
                <article className="bridge-panel pools-highlight-card">
                  <span>03 · STAY SHIELDED</span>
                  <h4>No Unshield Detour</h4>
                  <p>Trade across verified Arithmos markets without bridging back to Robinhood between swaps.</p>
                </article>
              </div>
            </section>
          )}
        </main>
      </div>
      <nav className="bridge-mobile-tabs" aria-label="Arithmos Ledger sections">
        {MOBILE_PRIMARY.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            className={section === id && !mobileMoreOpen ? "active" : ""}
            onClick={() => { setMobileMoreOpen(false); setSection(id); window.scrollTo({ top: 0 }); }}
            aria-current={section === id ? "page" : undefined}
          >
            <Icon size={19} strokeWidth={1.8} aria-hidden="true" />
            <span>{label}</span>
          </button>
        ))}
        <button
          type="button"
          className={mobileMoreOpen || MOBILE_MORE.some(item => item.id === section) ? "active" : ""}
          onClick={() => setMobileMoreOpen(open => !open)}
          aria-expanded={mobileMoreOpen}
          aria-controls="bridge-mobile-more"
          data-testid="mobile-more"
        >
          <MoreHorizontal size={19} strokeWidth={1.8} aria-hidden="true" />
          <span>More</span>
        </button>
      </nav>
      {mobileMoreOpen && (
        <div className="bridge-mobile-more-scrim" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) setMobileMoreOpen(false); }}>
          <div className="bridge-mobile-more" id="bridge-mobile-more" role="menu" aria-label="More sections">
            <span className="bridge-mobile-more-handle" aria-hidden="true" />
            {MOBILE_MORE.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                role="menuitem"
                className={section === id ? "active" : ""}
                onClick={() => { setMobileMoreOpen(false); setSection(id); window.scrollTo({ top: 0 }); }}
              >
                <Icon size={17} strokeWidth={1.8} aria-hidden="true" />
                <span>{label}</span>
              </button>
            ))}
            <a role="menuitem" href="/status" onClick={() => setMobileMoreOpen(false)}>
              <Activity size={17} strokeWidth={1.8} aria-hidden="true" />
              <span>Status</span>
            </a>
          </div>
        </div>
      )}
      {depositMarket && (() => {
        const depositChain = systemB ? chainFor(depositMarket.sourceChainId) : undefined;
        const srcName = depositChain?.name ?? "Robinhood";
        const srcChainName = depositChain?.name ?? "Robinhood Chain";
        const srcTxUrl = (hash: string) => depositChain ? chainTxUrl(depositChain, hash) : robinhoodTxUrl(hash);
        const depositFunding = systemB ? undefined : depositFundingFor(depositMarket, depositUseNativeEth);
        const depositInputDecimals = depositFunding?.kind === "wrapper" ? depositFunding.underlyingDecimals : depositMarket.decimals;
        const depositInputSymbol = depositFunding?.kind === "native-eth" ? "ETH" : underlyingSymbolOf(depositMarket);
        const parsedDepositAmount = parseDecimalToBaseUnits(depositAmount, depositInputDecimals);
        const depositOnRobinhood = walletChainId === (depositChain?.chainId ?? ROBINHOOD_CHAIN_ID);
        const depositExceedsBalance = depositBalance !== null && parsedDepositAmount !== null && parsedDepositAmount > depositBalance;
        const depositInvalidAmount = depositAmount.trim() !== "" && (parsedDepositAmount === null || parsedDepositAmount <= 0n);
        const depositSubmitted = Boolean(
          depositTxHash
          || depositTransactions.some(tx => tx.step === "deposit" && (tx.status === "confirmed" || tx.status === "pending")),
        );
        const depositCompleted = depositSettlement?.status === "credited";
        return <div className="onboarding-scrim" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) setDepositMarket(null); }}>
          <section className="onboarding-modal deposit-modal" role="dialog" aria-modal="true" aria-labelledby="deposit-title" aria-describedby="deposit-description">
            <button type="button" className="onboarding-close" aria-label="Close deposit" onClick={() => setDepositMarket(null)}><X size={18} /></button>
            <div className="onboarding-modal-kicker"><span>{srcName.toUpperCase()} DEPOSIT</span><span>{depositPurpose === 1 ? "SHIELD" : "ADD BACKING"}</span></div>
            <h2 id="deposit-title">{depositCompleted
              ? depositPurpose === 1 ? <>Shield<br /><em>completed.</em></> : <>Backing<br /><em>added.</em></>
              : depositSubmitted
                ? <>Deposit<br /><em>submitted.</em></>
                : depositPurpose === 1 ? <>Shield to<br /><em>Arithmos.</em></> : <>Add market<br /><em>backing.</em></>}</h2>
            <p id="deposit-description" className="onboarding-intro">
              {depositCompleted
                ? depositPurpose === 1
                  ? `Your deposit has been confirmed on ${srcName} and credited to your Arithmos Ledger.`
                  : `Your deposit has been confirmed on ${srcName} and locked as an active backing position on Arithmos.`
                : depositSubmitted
                  ? `Your ${srcName} deposit is confirmed, so no second approval or deposit is needed. Crediting it on Arithmos usually takes 2–5 minutes. You can close this window; your balance updates automatically.`
                  : depositChain
                    ? `Your wallet sends the token to the ${srcName} vault. You pay the ${srcName} gas plus a small relay fee for the Arithmos credit. After ${srcName} confirms (12 blocks), the relayer credits your deposit on Arithmos.`
                    : "Your wallet sends the Robinhood token to the shared vault, and you pay the Robinhood gas. After Robinhood confirms, the independent relayer credits your deposit on Arithmos, which usually takes 2–5 minutes."}
            </p>
            <div className="onboarding-step-summary">
              <span>MARKET</span>
              <span className="modal-market-identity">
                <TokenLogo token={{ chainId: depositMarket.sourceChainId, address: depositMarket.sourceToken, symbol: depositMarket.symbol }} src={depositMarket.imageUrl} className="backing-token-avatar" alt={depositMarket.symbol} fallback={<span className="backing-token-fallback">{depositMarket.symbol.slice(0, 1)}</span>} />
                <code>{depositMarket.name} · {depositMarket.symbol}</code>
                {depositChain && <ChainBadge name={depositChain.name} chainId={depositChain.chainId} small />}
              </span>
            </div>
            {readiness?.vault.address && <div className="onboarding-step-summary"><span>ARITHMOS LEDGER</span><code>{shortAddress(readiness.vault.address)}</code></div>}
            {depositSubmitted ? (
              <div className="tx-receipt-card">
                <div className={`tx-receipt-banner${depositCompleted ? " tx-receipt-done" : ""}`} role="status">
                  {depositCompleted ? <Check size={16} /> : <Activity size={16} />}
                  <div>
                    <strong>{depositCompleted
                      ? depositPurpose === 1 ? "Completed · Credited to Arithmos Ledger" : "Completed · Active 7-day backing position"
                      : `Confirmed on ${srcName} · Relaying to Arithmos…`}</strong>
                    <span>{depositSettlement?.message || depositMessage || "Your deposit is being settled on Arithmos."}</span>
                    {!depositCompleted && <span className="tx-receipt-eta">This usually takes 2–5 minutes. You can close this window; your balance updates automatically when it is credited.</span>}
                  </div>
                </div>
                {!!depositTransactions.length && (
                  <ol className="ledger-transaction-list" aria-label={`${srcName} deposit transaction proofs`}>
                    {depositTransactions.map(transaction => (
                      <li key={`${transaction.step}:${transaction.hash}`}>
                        <span>{srcName} {DEPOSIT_STEP_LABELS[transaction.step]} TX</span>
                        <a className="tx-proof-link" href={srcTxUrl(transaction.hash)} target="_blank" rel="noreferrer" title={transaction.hash}>
                          <code>{shortAddress(transaction.hash)}</code>
                          <ExternalLink size={11} />
                        </a>
                        <strong>{transaction.status}</strong>
                      </li>
                    ))}
                  </ol>
                )}
                {depositSettlement?.depositId && (
                  <div className="onboarding-step-summary">
                    <span>ARITHMOS DEPOSIT ID</span>
                    <a className="tx-proof-link" href={readiness?.vault.address ? arithmosAddressUrl(readiness.vault.address) : arithmosTokenUrl(depositMarket.marketToken)} target="_blank" rel="noreferrer" title={depositSettlement.depositId}>
                      <code>{shortAddress(depositSettlement.depositId)}</code>
                      <ExternalLink size={11} />
                    </a>
                  </div>
                )}
                {depositSettlement?.backingPosition?.unlockAt && (
                  <div className="onboarding-step-summary">
                    <span>UNLOCKS</span>
                    <code>{new Date(Number(depositSettlement.backingPosition.unlockAt) * 1000).toLocaleString()}</code>
                  </div>
                )}
                <button
                  type="button"
                  className="onboarding-create"
                  onClick={() => setDepositMarket(null)}
                >
                  Done
                </button>
              </div>
            ) : (
              <form className="onboarding-ledger-form" onSubmit={event => void createMarketDeposit(event)}>
                <div className={`action-network-panel${depositOnRobinhood ? " action-network-ready" : ""}`} data-testid="panel-robinhood-deposit-network">
                  <div className="action-network-heading">
                    <strong>{depositOnRobinhood ? `${srcChainName} selected` : `Switch to ${srcName} before depositing`}</strong>
                    <span>{walletChainId === null ? "Checking wallet…" : depositOnRobinhood ? `Chain ID ${depositChain?.chainId ?? 4663}` : `Current: Chain ID ${walletChainId}`}</span>
                  </div>
                  <p>{depositChain ? `This deposit runs on ${srcChainName}. Depositing switches your wallet there automatically; switching does not approve or deposit tokens.` : "Shield and Add backing transactions run on Robinhood Chain. Switching only changes networks; it does not approve or deposit tokens."}</p>
                  {!depositOnRobinhood && (
                    <button
                      type="button"
                      className="setup-primary action-network-button"
                      onClick={() => void switchSourceNetwork(depositChain)}
                      disabled={robinhoodNetworkLoading || depositSubmitting || (!depositChain && readiness?.chains.robinhood.status !== "ready")}
                      data-testid="button-switch-to-robinhood-deposit"
                    >
                      <Wallet size={14} />{robinhoodNetworkLoading ? "Confirm in your wallet…" : `Switch to ${srcChainName}`}
                    </button>
                  )}
                  {robinhoodNetworkMessage && <small role="status">{robinhoodNetworkMessage}</small>}
                </div>
                {!systemB && isWethMarket(depositMarket.sourceToken) && (
                  <div className="amount-quick-picks" role="group" aria-label="Pay with">
                    <button type="button" className="amount-quick-btn" aria-pressed={!depositUseNativeEth} disabled={depositSubmitting} onClick={() => { setDepositUseNativeEth(false); setDepositAmount(""); }}>Pay with WETH</button>
                    <button type="button" className="amount-quick-btn" aria-pressed={depositUseNativeEth} disabled={depositSubmitting} onClick={() => { setDepositUseNativeEth(true); setDepositAmount(""); }}>Pay with native ETH</button>
                  </div>
                )}
                {depositFunding && (
                  <p className="bridge-action-footnote" data-testid="text-deposit-funding">
                    {depositFunding.kind === "wrapper"
                      ? `${underlyingSymbolOf(depositMarket)} has ${depositFunding.underlyingDecimals} decimals, so it is first wrapped 1:1 into ${wrapperSymbolOf(depositMarket)} (Arithmos ${underlyingSymbolOf(depositMarket)}), its 18-decimal market token. That is one extra wallet transaction. After Unshield you can unwrap it back to ${underlyingSymbolOf(depositMarket)} from Portfolio.`
                      : "Native ETH is first wrapped 1:1 into WETH (one extra wallet transaction). Keep some ETH for Robinhood gas. After Unshield you receive WETH and can unwrap it to ETH from Portfolio."}
                  </p>
                )}
                <div className="amount-label-row">
                  <label htmlFor="market-deposit-amount">Amount ({depositInputSymbol})</label>
                  <span className="amount-balance-badge">
                    {depositBalanceLoading && depositBalance === null
                      ? "Checking balance…"
                      : depositBalance !== null
                        ? `Balance: ${tokenBalance(depositBalance.toString(), depositInputDecimals)} ${depositInputSymbol}`
                        : depositBalanceError || "Balance unavailable"}
                  </span>
                </div>
                <input
                  id="market-deposit-amount"
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  className={depositExceedsBalance || depositInvalidAmount ? "amount-input-invalid" : undefined}
                  value={depositAmount}
                  onChange={event => setDepositAmount(event.target.value)}
                  placeholder="0.00"
                  required
                />
                <div className="amount-quick-picks" role="group" aria-label="Quick amount percentages">
                  {/* Max keeps 15% in the wallet so there is always room for gas. */}
                  {[25, 50, 85].map(percent => (
                    <button
                      key={percent}
                      type="button"
                      className="amount-quick-btn"
                      disabled={depositBalance === null || depositBalance <= 0n || depositSubmitting}
                      onClick={() => {
                        if (depositBalance === null || depositBalance <= 0n) return;
                        const picked = (depositBalance * BigInt(percent)) / 100n;
                        setDepositAmount(formatBaseUnitsExact(picked, depositInputDecimals));
                      }}
                    >
                      {percent === 85 ? "Max" : `${percent}%`}
                    </button>
                  ))}
                </div>
                {depositExceedsBalance && depositBalance !== null && (
                  <p className="amount-error-note" role="alert">
                    Amount exceeds your wallet balance ({tokenBalance(depositBalance.toString(), depositInputDecimals)} {depositInputSymbol} available).
                  </p>
                )}
                {depositInvalidAmount && (
                  <p className="amount-error-note" role="alert">
                    Enter a valid amount greater than 0.
                  </p>
                )}
                {depositChain && (
                  <div className="deposit-fee-note" data-testid="text-relay-fee">
                    <strong>Relay fee: {relayFeePreview ? formatNative(relayFeePreview, depositChain.native.symbol) : "checking…"}</strong>
                    <span>Paid in {depositChain.native.symbol} with the deposit. It covers the relayer&apos;s gas to credit Arithmos (live gas +20%){depositMarket.native ? "; keep extra for network gas" : ""}.</span>
                  </div>
                )}
                <div className="deposit-fee-note">
                  <strong>Bridge fee: 1%</strong>
                  <span>{depositPurpose === 1 ? "The net amount goes to your Ledger." : "The net amount becomes a backing position."}</span>
                </div>
                <p className="bridge-action-footnote">
                  {depositPurpose === 1
                    ? "A 1% bridge fee applies (0.50% to backers, 0.20% to the market creator, 0.30% to the Foundation). The net 99% is credited to your Arithmos Ledger."
                    : "Backing is locked for 7 days and earns a proportional share of 0.50% from every Shield and Unshield transaction in this market."}
                </p>
                {!readiness?.marketDepositsEnabled && <small className="setup-feedback">The bridge contracts and relayer are not enabled. No approval or deposit transaction will be sent.</small>}
                {depositMessage && <p className="ledger-transaction-message" role="status">{depositMessage}</p>}
                {!!depositTransactions.length && (
                  <ol className="ledger-transaction-list" aria-label={`${srcName} deposit transactions`}>
                    {depositTransactions.map(transaction => (
                      <li key={`${transaction.step}:${transaction.hash}`}>
                        <span>{DEPOSIT_STEP_LABELS[transaction.step]}</span>
                        <a className="tx-proof-link" href={srcTxUrl(transaction.hash)} target="_blank" rel="noreferrer" title={transaction.hash}>
                          <code>{shortAddress(transaction.hash)}</code>
                          <ExternalLink size={11} />
                        </a>
                        <strong>{transaction.status}</strong>
                      </li>
                    ))}
                  </ol>
                )}
                <button
                  type="submit"
                  className="onboarding-create"
                  disabled={
                    !readiness?.marketDepositsEnabled
                    || !ledgerReady
                    || !depositAmount
                    || depositSubmitting
                    || (!depositChain && !depositOnRobinhood)
                    || depositExceedsBalance
                    || depositInvalidAmount
                  }
                >
                  {depositSubmitting
                    ? `Waiting for ${srcName}…`
                    : depositMarket.native
                      ? depositPurpose === 1 ? "Shield" : "Add Backing"
                      : depositPurpose === 1 ? "Approve and Shield" : "Approve and Add Backing"}
                </button>
              </form>
            )}
          </section>
        </div>;
      })()}
      {userAction && (() => {
        const parsedActionAmount = parseDecimalToBaseUnits(actionAmount, userAction.market.decimals);
        const actionExceedsBalance = actionBalance !== null && parsedActionAmount !== null && parsedActionAmount > actionBalance;
        const actionInvalidAmount = actionAmount.trim() !== "" && (parsedActionAmount === null || parsedActionAmount <= 0n);
        const actionOnArithmos = walletChainId === 7_777_002;
        const actionNetworkLabel = walletChainId === 7_777_002
          ? "Arithmos"
          : walletChainId === 4663
            ? "Robinhood Chain"
            : walletChainId === null
              ? "Checking wallet…"
              : `Chain ID ${walletChainId}`;
        const actionSubmitted = Boolean(actionTransactionHash);
        const claimedHere = isReleaseClaimed(actionStatus?.transactionHash ?? actionTransactionHash);
        const actionCompleted = userAction.action === "transfer"
          ? actionSubmitted
          : isActionReleased(actionStatus) || claimedHere;
        const actionFinalWithoutRelease = Boolean(actionStatus && ACTION_FINAL_WITHOUT_RELEASE.has(actionStatus.status));
        const actionChain = systemB ? chainFor(userAction.market.sourceChainId) : undefined;
        const actionSrcName = actionChain?.name ?? "Robinhood";
        const readyToClaim = Boolean(systemB && !actionCompleted && actionStatus?.status === "awaiting-release" && typeof actionStatus.logIndex === "number");
        // System B: once the release is claimable the window can close; the claim stays in Portfolio.
        const actionAwaitingRelease = actionSubmitted && userAction.action !== "transfer" && !actionCompleted && !actionFinalWithoutRelease && !readyToClaim;
        return <div className="onboarding-scrim" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) closeUserAction(); }}>
          <section className="onboarding-modal user-action-modal" role="dialog" aria-modal="true" aria-labelledby="user-action-title" aria-describedby="user-action-description">
            <button type="button" className="onboarding-close" aria-label="Close action" onClick={closeUserAction} disabled={actionSubmitting || actionNetworkLoading || actionAwaitingRelease} title={actionAwaitingRelease ? `Available after the ${actionSrcName} release is ready` : undefined}><X size={18} /></button>
            <div className="onboarding-modal-kicker"><span>ARITHMOS LEDGER</span><span>AUTHORIZED ACTION</span></div>
            <h2 id="user-action-title">{actionCompleted
              ? userAction.action === "unshield"
                ? <>Unshield<br /><em>completed.</em></>
                : userAction.action === "backing-exit"
                  ? <>Backing exit<br /><em>completed.</em></>
                  : <>Transfer<br /><em>completed.</em></>
              : actionSubmitted
                ? <>Action<br /><em>submitted.</em></>
                : userAction.action === "unshield"
                  ? <>Unshield to<br /><em>{actionSrcName}.</em></>
                  : userAction.action === "backing-exit"
                    ? <>Exit your<br /><em>backing.</em></>
                    : <>Send to another<br /><em>Ledger.</em></>}</h2>
            <p id="user-action-description" className="onboarding-intro">
              {actionCompleted
                ? userAction.action === "transfer"
                  ? "Your Ledger transfer is confirmed on Arithmos."
                  : userAction.market.wrapper
                    ? `Confirmed on Arithmos and released to your Robinhood wallet as ${wrapperSymbolOf(userAction.market)}. Unwrap it to ${underlyingSymbolOf(userAction.market)} below or keep it.`
                    : isWethMarket(userAction.market.sourceToken)
                      ? "Confirmed on Arithmos and released to your Robinhood wallet as WETH. Unwrap it to ETH below or keep it as WETH."
                      : `Confirmed on Arithmos and released to your ${actionSrcName} wallet.`
                : actionSubmitted
                  ? readyToClaim
                    ? `Arithmos confirmed the request. Claim your tokens on ${actionSrcName} to finish; you pay that chain's gas.`
                    : actionChain
                      ? `Your Arithmos transaction is confirmed. The attestors are preparing your ${actionSrcName} release.`
                      : "Your Arithmos transaction is already confirmed. No second authorization is needed—wait for Robinhood release to complete."
                  : userAction.action === "transfer"
                    ? "Enter the recipient’s Arithmos Ledger address. The app verifies it on-chain before asking for authorization."
                    : userAction.action === "unshield"
                      ? actionChain
                        ? `The market tokens move from your Ledger into the bridge. Then you claim the ${actionSrcName} tokens to your connected wallet (you pay ${actionSrcName} gas).`
                        : "The market tokens move from your Ledger into the bridge. A separate relayer step releases Robinhood tokens to your connected EOA."
                      : actionChain
                        ? `The backing position must complete its 7-day lock. Then you claim the ${actionSrcName} tokens to your connected wallet.`
                        : "The backing position must complete its 7-day lock before the bridge can release Robinhood tokens to your connected EOA."}
            </p>
            <div className="onboarding-step-summary">
              <span>MARKET</span>
              <span className="modal-market-identity">
                <TokenLogo token={{ chainId: userAction.market.sourceChainId, address: userAction.market.sourceToken, symbol: userAction.market.symbol }} src={userAction.market.imageUrl} className="backing-token-avatar" alt={userAction.market.symbol} fallback={<span className="backing-token-fallback">{userAction.market.symbol.slice(0, 1)}</span>} />
                <code>{userAction.market.name} · {arithmosSymbolOf(userAction.market)}</code>
                {actionChain && <ChainBadge name={actionChain.name} chainId={actionChain.chainId} small />}
              </span>
            </div>
            {userAction.positionId && <div className="onboarding-step-summary"><span>BACKING POSITION</span><code>{shortAddress(userAction.positionId)}</code></div>}
            {actionSubmitted ? (
              <div className="tx-receipt-card">
                <div className={`tx-receipt-banner${actionCompleted ? " tx-receipt-done" : ""}`} role="status">
                  {actionCompleted ? <Check size={16} /> : <Activity size={16} />}
                  <div>
                    <strong>{actionCompleted
                      ? userAction.action === "transfer"
                        ? "Completed · Confirmed on Arithmos"
                        : `Completed · Released to ${actionSrcName} wallet`
                      : actionFinalWithoutRelease
                        ? actionStatus?.status === "failed-arithmos"
                          ? "Not released · Arithmos action reverted"
                          : actionStatus?.status === "cancelled" || actionStatus?.status === "source-cancelled"
                            ? "Not released · Return cancelled"
                            : "Not released · Settlement unavailable"
                        : readyToClaim
                          ? `Confirmed on Arithmos · Ready to claim on ${actionSrcName}`
                          : `Confirmed on Arithmos · Waiting for ${actionSrcName} release…`}</strong>
                    <span>{actionStatus?.message || actionMessage}</span>
                  </div>
                </div>
                <div className="onboarding-step-summary">
                  <span>ARITHMOS TX PROOF</span>
                  <a className="tx-proof-link" href={arithmosTxUrl(actionTransactionHash)} target="_blank" rel="noreferrer" title={actionTransactionHash}>
                    <code>{shortAddress(actionTransactionHash)}</code>
                    <ExternalLink size={11} />
                  </a>
                </div>
                {actionStatus?.sourceTransactionHash && (
                  <div className="onboarding-step-summary">
                    <span>{actionSrcName.toUpperCase()} RELEASE TX</span>
                    <a className="tx-proof-link" href={actionChain ? chainTxUrl(actionChain, actionStatus.sourceTransactionHash) : robinhoodTxUrl(actionStatus.sourceTransactionHash)} target="_blank" rel="noreferrer" title={actionStatus.sourceTransactionHash}>
                      <code>{shortAddress(actionStatus.sourceTransactionHash)}</code>
                      <ExternalLink size={11} />
                    </a>
                  </div>
                )}
                {readyToClaim && actionStatus?.transactionHash && (
                  <div className="release-claim-inline">
                    <button
                      type="button"
                      className="setup-primary"
                      disabled={Boolean(releaseClaiming) || !releaseIsReady(actionStatus.transactionHash)}
                      onClick={() => void claimRelease({
                        transactionHash: actionStatus.transactionHash!,
                        logIndex: actionStatus.logIndex!,
                        sourceChainId: actionStatus.sourceChainId!,
                        symbol: userAction.market.symbol,
                        decimals: userAction.market.decimals,
                        netAmount: actionStatus.netAmount ?? "0",
                      })}
                      data-testid="button-claim-release"
                    >
                      {!releaseIsReady(actionStatus.transactionHash)
                        ? <><LoaderCircle size={14} className="spin" />Waiting for confirmations…</>
                        : <><Wallet size={14} />{releaseClaiming ? "Confirm in your wallet…" : `Claim on ${actionSrcName}`}</>}
                    </button>
                    {releaseClaimMessage && releaseClaimMessageFor === actionStatus.transactionHash.toLowerCase() && <small role="status">{releaseClaimMessage}</small>}
                  </div>
                )}
                {!systemB && actionCompleted && userAction.action !== "transfer" && depositFundingFor(userAction.market, true) && (
                  <UnwrapPanel
                    market={userAction.market}
                    walletProvider={walletProvider}
                    walletAddress={walletAddress}
                    variant="modal"
                    onUnwrapped={() => void refreshPortfolioNow()}
                  />
                )}
                <button
                  type="button"
                  className="onboarding-create"
                  onClick={() => {
                    closeUserAction();
                    if (readyToClaim) setSection("portfolio");
                  }}
                  disabled={actionAwaitingRelease}
                >
                  {actionAwaitingRelease ? `Waiting for ${actionSrcName} release…` : readyToClaim ? "Claim later from Portfolio" : "Done"}
                </button>
              </div>
            ) : (
              <form className="onboarding-ledger-form" onSubmit={event => void submitUserAction(event)}>
                <div className={`action-network-panel${actionOnArithmos ? " action-network-ready" : ""}`} data-testid="status-action-network">
                  <div className="action-network-heading">
                    <Wallet size={16} />
                    <div>
                      <strong>{actionOnArithmos ? "Wallet ready on Arithmos" : `Wallet network: ${actionNetworkLabel}`}</strong>
                      <span>{userAction.action === "unshield"
                        ? "Unshield starts on Arithmos"
                        : userAction.action === "backing-exit"
                          ? "Backing exit starts on Arithmos"
                          : "Ledger transfer runs on Arithmos"} · Chain ID 7777002</span>
                    </div>
                  </div>
                  {!actionOnArithmos && (
                    <>
                      <p>Switching networks does not submit this action. You will review and authorize it separately.</p>
                      <button
                        type="button"
                        className="setup-primary action-network-button"
                        onClick={() => void switchActionToArithmos()}
                        disabled={
                          !walletProvider
                          || !walletAddress
                          || actionNetworkLoading
                          || actionSubmitting
                          || readiness?.chains.arithmos.status !== "ready"
                        }
                        data-testid="button-switch-to-arithmos"
                      >
                        <Wallet size={14} />
                        {actionNetworkLoading ? "Confirm in your wallet…" : "Switch to Arithmos"}
                      </button>
                    </>
                  )}
                  {actionOnArithmos && (
                    <p>
                      {actionBalanceLoading
                        ? "Checking your latest Ledger balance…"
                        : actionBalance !== null
                          ? "Ledger balance checked. No transaction has been sent yet."
                          : actionBalanceError || "Ledger balance is not available yet."}
                    </p>
                  )}
                  {actionNetworkMessage && <small role="status" data-testid="status-network-switch">{actionNetworkMessage}</small>}
                  {readiness?.chains.arithmos.status !== "ready" && (
                    <small role="alert">Arithmos is not currently verified as ready. No transaction can be authorized.</small>
                  )}
                </div>
                {actionSubmissionUncertain && (
                  <div className="action-uncertain-panel" role="alert" data-testid="status-action-uncertain">
                    <strong>Check before trying again</strong>
                    <p>The relay response was interrupted. Your request may still be processing, so another authorization could create a duplicate.</p>
                    <small>Check your Arithmos activity first. This button only unlocks the form; it does not send a transaction.</small>
                    <button
                      type="button"
                      className="setup-text-button"
                      onClick={allowRetryAfterUncertainAction}
                      data-testid="button-confirm-no-pending-action"
                    >
                      I checked—no request is pending
                    </button>
                  </div>
                )}
                <div className="amount-label-row">
                  <label htmlFor="user-action-amount">Amount ({arithmosSymbolOf(userAction.market)})</label>
                  <span className="amount-balance-badge">
                    {actionBalanceLoading && actionBalance === null
                      ? "Checking balance…"
                      : actionBalance !== null
                        ? `Balance: ${tokenBalance(actionBalance.toString(), userAction.market.decimals)} ${arithmosSymbolOf(userAction.market)}`
                        : actionBalanceError || "Balance unavailable"}
                  </span>
                </div>
                {actionBalanceError && (
                  <button
                    type="button"
                    className="setup-text-button action-refresh-balance"
                    onClick={() => void refreshUserActionBalance()}
                    disabled={actionBalanceLoading || actionSubmitting || actionSubmissionUncertain}
                    data-testid="button-refresh-action-balance"
                  >
                    {actionBalanceLoading ? "Checking balance…" : "Check balance again"}
                  </button>
                )}
                <input
                  id="user-action-amount"
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  className={actionExceedsBalance || actionInvalidAmount ? "amount-input-invalid" : undefined}
                  value={actionAmount}
                  onChange={event => setActionAmount(event.target.value)}
                  placeholder="0.00"
                  required
                  disabled={actionSubmitting || actionNetworkLoading || actionSubmissionUncertain}
                />
                <div className="amount-quick-picks" role="group" aria-label="Quick amount percentages">
                  {/* Max keeps 15% in the wallet so there is always room for gas. */}
                  {[25, 50, 85].map(percent => (
                    <button
                      key={percent}
                      type="button"
                      className="amount-quick-btn"
                      disabled={actionBalance === null || actionBalance <= 0n || actionSubmitting || actionSubmissionUncertain}
                      onClick={() => {
                        if (actionBalance === null || actionBalance <= 0n) return;
                        const picked = (actionBalance * BigInt(percent)) / 100n;
                        setActionAmount(formatBaseUnitsExact(picked, userAction.market.decimals));
                      }}
                    >
                      {percent === 85 ? "Max" : `${percent}%`}
                    </button>
                  ))}
                </div>
                {actionExceedsBalance && actionBalance !== null && (
                  <p className="amount-error-note" role="alert">
                    Amount exceeds your available balance ({tokenBalance(actionBalance.toString(), userAction.market.decimals)} {arithmosSymbolOf(userAction.market)} available).
                  </p>
                )}
                {actionInvalidAmount && (
                  <p className="amount-error-note" role="alert">
                    Enter a valid amount greater than 0.
                  </p>
                )}
                {userAction.action === "transfer" && <>
                  <label htmlFor="user-action-recipient">Recipient Ledger address</label>
                  <input
                    id="user-action-recipient"
                    type="text"
                    inputMode="text"
                    autoComplete="off"
                    value={actionRecipient}
                    onChange={event => setActionRecipient(event.target.value)}
                    placeholder="0x…"
                    required
                  />
                  {(() => {
                    const ownLedger = readiness?.vault.address?.toLowerCase();
                    if (!recipientLookup || (!recipientLookup.loading && !recipientLookup.error && !recipientLookup.result)) return <small className="recipient-ledger-hint">Paste their Arithmos Ledger address (from Receive on their Ledger card). Their wallet address also works if it has a Ledger.</small>;
                    if (recipientLookup.loading) return <small className="recipient-ledger-hint">Checking the address on Arithmos…</small>;
                    if (recipientLookup.error) return <small className="amount-error-note" role="alert">{recipientLookup.error}</small>;
                    if (recipientLookup.result && recipientLookup.result.ledger.toLowerCase() === ownLedger) {
                      return <small className="amount-error-note" role="alert">This is your own Ledger. Enter another Ledger address.</small>;
                    }
                    return recipientLookup.result ? (
                      <div className="onboarding-step-summary recipient-ledger-verified">
                        <span><Check size={12} /> {recipientLookup.result.via === "wallet" ? "LEDGER OF THIS WALLET" : "VERIFIED LEDGER"}</span>
                        <code title={recipientLookup.result.ledger}>{shortAddress(recipientLookup.result.ledger)}</code>
                      </div>
                    ) : null;
                  })()}
                </>}
                {userAction.action !== "transfer" && <div className="onboarding-step-summary"><span>{systemB ? `${actionSrcName.toUpperCase()} RECIPIENT` : "ROBINHOOD RECIPIENT"}</span><code>{walletAddress ? shortAddress(walletAddress) : "Wallet disconnected"}</code></div>}
                {userAction.action !== "transfer" && <div className="deposit-fee-note"><strong>Bridge fee: 1%</strong><span>{systemB ? `Deducted from the amount. You claim the net 99% on ${actionSrcName}.` : "Fee is burned on Arithmos when Robinhood confirms the claim."}</span></div>}
                {userAction.action === "unshield" && (
                  <p className="bridge-action-footnote">
                    A 1% bridge fee applies (0.50% to backers, 0.20% to the market creator, 0.30% to the Foundation). {systemB ? `The net 99% is released on ${actionSrcName}, where you claim it to your wallet.` : "The net 99% is released to your Robinhood wallet."}
                  </p>
                )}
                {userAction.action === "unshield" && (
                  <p className="action-safety-note" data-testid="text-unshield-safety">
                    Authorize once and wait for the status below. If the response is delayed, check Portfolio before trying again.
                  </p>
                )}
                {userAction.action === "backing-exit" && (
                  <p className="bridge-action-footnote">
                    A 1% bridge fee applies when exiting backing to Robinhood. Only positions past their 7-day lock can exit.
                  </p>
                )}
                {!ledgerCredentialStored ? (
                  <div className="ledger-key-missing" role="alert" data-testid="action-key-missing">
                    <KeyRound size={16} />
                    <div>
                      <strong>Your Ledger key isn’t in this browser</strong>
                      <p>Restore it from your backup to authorize transfers and unshields here.</p>
                      <button type="button" className="setup-primary" onClick={() => setKeyModal("restore")}><KeyRound size={14} />Restore key</button>
                    </div>
                  </div>
                ) : (
                  <>
                <label htmlFor="user-action-passphrase">Ledger password</label>
                <input
                  id="user-action-passphrase"
                  name="ledger-action-passphrase"
                  type="text"
                  className="masked-passphrase"
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  data-1p-ignore="true"
                  data-lpignore="true"
                  data-bwignore="true"
                  data-form-type="other"
                  minLength={8}
                  value={actionPassword}
                  onChange={event => { setActionPassword(event.target.value); setActionPasswordRejected(false); }}
                  required
                  disabled={actionSubmitting || actionNetworkLoading || actionSubmissionUncertain}
                />
                <small className="setup-feedback">The password unlocks your encrypted ML-DSA key only in this browser. It is never sent to the relayer or authorization service.</small>
                  </>
                )}
                {!readiness?.userActionsEnabled && <small className="setup-feedback">The action verifier or relayer is not enabled. No transaction will be sent.</small>}
                {actionMessage && !actionSubmissionUncertain && <p className="ledger-transaction-message" role="status">{actionMessage}</p>}
                {actionPasswordRejected ? (
                  <div className="password-error-card" role="alert" aria-labelledby="password-error-title">
                    <button type="button" className="password-error-close" aria-label="Close" onClick={() => setActionPasswordRejected(false)}><X size={16} /></button>
                    <span className="password-error-icon" aria-hidden="true"><LockKeyhole size={20} /></span>
                    <div className="password-error-body">
                      <strong id="password-error-title">Wrong password</strong>
                      <p>That password didn’t unlock your Ledger key in this browser, so nothing was sent.</p>
                      <div className="password-error-actions">
                        <button
                          type="button"
                          className="password-error-retry"
                          onClick={() => {
                            setActionPasswordRejected(false);
                            window.setTimeout(() => document.getElementById("user-action-passphrase")?.focus(), 0);
                          }}
                        >
                          Try again
                        </button>
                        <button type="button" className="password-error-restore" onClick={() => { setActionPasswordRejected(false); setKeyModal("restore"); }}>
                          Restore key from backup
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <button
                    type="submit"
                    className="onboarding-create"
                    disabled={
                      !readiness?.userActionsEnabled
                      || !ledgerReady
                      || !actionAmount
                      || actionPassword.length < 8
                      || !ledgerCredentialStored
                      || !actionOnArithmos
                      || actionBalance === null
                      || actionBalanceLoading
                      || actionNetworkLoading
                      || actionSubmissionUncertain
                      || actionSubmitting
                      || actionExceedsBalance
                      || actionInvalidAmount
                      || (userAction.action === "transfer" && (!recipientLookup?.result
                        || recipientLookup.input !== actionRecipient.trim()
                        || recipientLookup.result.ledger.toLowerCase() === readiness?.vault.address?.toLowerCase()))
                    }
                  >
                    {actionSubmitting ? "One request in progress…" : userAction.action === "unshield"
                      ? "Authorize Unshield"
                      : userAction.action === "backing-exit"
                        ? "Authorize backing exit"
                        : "Authorize transfer"}
                  </button>
                )}
              </form>
            )}
          </section>
        </div>;
      })()}
      {feeClaimModal && walletAddress && (() => {
        const { market, kind } = feeClaimModal;
        const txHash = feeClaimResult?.transactionHash ?? "";
        const paid = Boolean(txHash) && (feeClaimStatus?.status === "relaying" || feeClaimStatus?.status === "burned"
          || (feeClaimResult?.status === "confirmed" && feeClaimStatus?.status !== "failed-source" && feeClaimStatus?.status !== "not-a-fee-claim"));
        const failed = Boolean(feeClaimError) || feeClaimStatus?.status === "failed-source" || feeClaimStatus?.status === "not-a-fee-claim";
        const waiting = !paid && !failed;
        const amount = feeClaimStatus?.amount ?? feeClaimModal.amount;
        const tokenLabel = market.wrapper ? wrapperSymbolOf(market) : market.symbol;
        const kindLabel = kind === "creator" ? "creator fees" : "backer fees";
        const close = () => setFeeClaimModal(null);
        const feeChain = systemB ? chainFor(market.sourceChainId) : undefined;
        const feeSrc = feeChain?.name ?? "Robinhood";
        return <div className="onboarding-scrim" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) close(); }}>
          <section className="onboarding-modal fee-claim-modal" role="dialog" aria-modal="true" aria-labelledby="fee-claim-title">
            <button type="button" className="onboarding-close" aria-label="Close" onClick={close}><X size={18} /></button>
            <div className="onboarding-modal-kicker"><span>{feeSrc.toUpperCase()}</span><span>FEE CLAIM</span></div>
            <h2 id="fee-claim-title">{paid
              ? <>Fees<br /><em>claimed.</em></>
              : failed
                ? <>Claim<br /><em>not completed.</em></>
                : <>Claiming<br /><em>{kindLabel}.</em></>}</h2>
            <p className="onboarding-intro">{paid
              ? <><strong>{tokenBalance(amount, market.decimals)} {tokenLabel}</strong> was sent to your {feeSrc} wallet {shortAddress(walletAddress)}.</>
              : failed
                ? <>{feeClaimError || feeClaimStatus?.message || "The fee claim did not complete."} No tokens were moved.</>
                : txHash
                  ? <>Waiting for {feeSrc} to confirm the claim of {tokenBalance(amount, market.decimals)} {tokenLabel}.</>
                  : <>Confirm the claim of {tokenBalance(amount, market.decimals)} {tokenLabel} in your wallet.</>}</p>
            {paid && <div className="onboarding-ready" role="status"><Check size={17} /><span>The tokens are in your wallet now.</span></div>}
            <div className="onboarding-step-summary"><span>MARKET</span><code>{market.name} · {market.symbol}</code></div>
            {txHash && (
              <div className="onboarding-step-summary">
                <span>{feeSrc.toUpperCase()} TRANSACTION</span>
                <span className="fee-claim-tx">
                  <a className="tx-proof-link" href={feeChain ? chainTxUrl(feeChain, txHash) : robinhoodTxUrl(txHash)} target="_blank" rel="noreferrer" title={txHash}>
                    <code>{shortAddress(txHash)}</code>
                    <ExternalLink size={11} />
                  </a>
                  <button type="button" className="fee-claim-copy" onClick={() => void copyReceiveAddress(txHash)} aria-label="Copy transaction hash">
                    <Copy size={12} />{copied === txHash ? "Copied" : "Copy"}
                  </button>
                </span>
              </div>
            )}
            {paid && (
              <div className="onboarding-step-summary">
                <span>ARITHMOS FEE RECORD</span>
                <code>{feeClaimStatus?.status === "burned" ? "Settled" : "Settling…"}</code>
              </div>
            )}
            {(feeClaimStatus?.claimId || feeClaimStatus?.status) && (
              <details className="fee-claim-details">
                <summary>Details</summary>
                {feeClaimStatus?.claimId && <code title={feeClaimStatus.claimId}>Claim ID: {feeClaimStatus.claimId}</code>}
                {feeClaimStatus?.message && <span>{feeClaimStatus.message}</span>}
              </details>
            )}
            {waiting && !txHash
              ? <button type="button" className="onboarding-create" disabled><Wallet size={14} />Confirm in your wallet…</button>
              : <button type="button" className="onboarding-create" onClick={close}>{waiting ? "Close" : "Done"}</button>}
            {waiting && txHash && <p className="fee-claim-note">You can close this window. The claim keeps processing, and your balances update when it is confirmed.</p>}
          </section>
        </div>;
      })()}
      {chainsModal && (
        <ChainsModal
          overview={chainsOverview}
          onClose={() => setChainsModal(null)}
          walletAddress={walletAddress}
          walletProvider={walletProvider}
          connectWallet={connectWallet}
          onRefresh={refreshChains}
          onRegisterLaunchMarkets={openFactoryFor}
          initialChainId={chainsModal.chainId}
        />
      )}
      {keyModal && walletAddress && <div className="onboarding-scrim" role="presentation">
        <section className="onboarding-modal" role="dialog" aria-modal="true" aria-labelledby="ledger-key-modal-title" data-testid={`ledger-key-modal-${keyModal}`}>
          <button type="button" className="onboarding-close" aria-label="Close" onClick={() => setKeyModal(null)}><X size={18} /></button>
          <div className="onboarding-modal-kicker"><span>LEDGER KEY</span><span>ARITHMOS LEDGER</span></div>
          <h2 id="ledger-key-modal-title">{keyModal === "restore" ? <>Restore your<br /><em>Ledger key.</em></> : <>Back up your<br /><em>Ledger key.</em></>}</h2>
          <p className="onboarding-intro">{keyModal === "restore"
            ? "Use the .arithm backup file or backup text you saved when you created your Ledger, plus its password."
            : "Save your key so you can use this Ledger on another browser or device. The backup stays encrypted with your password."}</p>
          <div className="onboarding-step-summary"><span>CONNECTED WALLET</span><code>{shortAddress(walletAddress)}</code></div>
          {keyModal === "restore"
            ? <LedgerKeyRestoreFlow
              key={walletAddress}
              account={walletAddress}
              fetchRegisteredKeyHash={async () => {
                const response = await fetch(`/market-api/readiness?owner=${encodeURIComponent(walletAddress)}`, { cache: "no-store" });
                if (!response.ok) throw new Error("The key check is unavailable right now. Try again shortly.");
                const value = await response.json() as Readiness;
                setReadiness(value);
                setReadinessOwner(walletAddress);
                if (!("userLedgerKeyHash" in value)) throw new Error("The key check is unavailable right now. Try again shortly.");
                return value.userLedgerKeyHash ?? null;
              }}
              onRestored={() => setLedgerCredentialStored(true)}
            />
            : <LedgerKeyBackupFlow key={walletAddress} account={walletAddress} onDone={() => setLedgerBackupConfirmed(true)} />}
        </section>
      </div>}
      {onboardingOpen && walletAddress && <div className="onboarding-scrim" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) closeOnboarding(); }}>
        <section className="onboarding-modal" role="dialog" aria-modal="true" aria-labelledby="onboarding-title" aria-describedby="onboarding-description">
          <button type="button" className="onboarding-close" aria-label="Close setup guide" autoFocus onClick={closeOnboarding}><X size={18} /></button>
          <div className="onboarding-modal-kicker"><span>STEP {onboardingStep} OF 3</span><span>ARITHMOS LEDGER</span></div>
          <div className="onboarding-progress-track" aria-label={`Step ${onboardingStep} of 3`}>
            {[1, 2, 3].map(step => <span key={step} className={step <= onboardingStep ? "active" : ""} />)}
          </div>
          <h2 id="onboarding-title">
            {onboardingStep === 1 ? <>Create your<br /><em>Ledger.</em></> : onboardingStep === 2 ? <>Add Arithmos<br /><em>to your wallet.</em></> : <>Get ready to use<br /><em>Arithmos.</em></>}
          </h2>
          <p id="onboarding-description" className="onboarding-intro">
            {onboardingStep === 1
              ? "Create your key, save its backup, then approve two wallet signatures. The relayer pays Arithmos gas."
              : onboardingStep === 2
                ? "One tap asks your wallet to add Arithmos if needed, then switch to it."
                : "Claim 10 ARITHM once per wallet to pay for Arithmos transactions."}
          </p>
          {onboardingStep === 1 && (
            <>
              <div className="onboarding-step-summary"><span>CONNECTED WALLET</span><code>{shortAddress(walletAddress)}</code></div>
              <LedgerKeyCreateFlow
                key={walletAddress}
                account={walletAddress}
                networkPanel={<>
                <div className={`action-network-panel${walletChainId === 7_777_002 ? " action-network-ready" : ""}`} role="status" data-testid="panel-ledger-setup-network">
                  <div className="action-network-heading">
                    <strong>{walletChainId !== 7_777_002 ? "1. Switch to Arithmos" : signingAccess === "granted" ? "Wallet ready on Arithmos" : "2. Allow wallet connection"}</strong>
                    <span>{walletChainId === null ? "Checking wallet…" : `Current: Chain ID ${walletChainId}`}</span>
                  </div>
                  <ol className="ledger-wallet-steps" aria-label="Wallet steps">
                    <li className={walletChainId === 7_777_002 ? "done" : "active"}>Switch to Arithmos</li>
                    <li className={signingAccess === "granted" ? "done" : walletChainId === 7_777_002 ? "active" : ""}>Allow wallet connection</li>
                    <li className={signingAccess === "granted" ? "active" : ""}>Create Ledger</li>
                  </ol>
                  <p>{walletChainId !== 7_777_002
                    ? "Ledger creation uses Arithmos (Chain ID 7777002). Switching only changes networks; it does not create the Ledger."
                    : signingAccess === "granted"
                      ? "Your wallet allows this site on Arithmos. You can now create your Ledger."
                      : "Your wallet asks you to allow this site on Arithmos. This only connects your account; it does not sign or send anything."}</p>
                  {walletChainId !== 7_777_002 && (
                    <button
                      type="button"
                      className="setup-primary action-network-button"
                      onClick={() => void switchLedgerSetupToArithmos()}
                      disabled={networkLoading || ledgerSubmitting || readiness?.chains.arithmos.status !== "ready"}
                      data-testid="button-switch-to-arithmos-ledger-setup"
                    >
                      <Wallet size={14} />{networkLoading ? "Confirm in your wallet…" : "Switch to Arithmos"}
                    </button>
                  )}
                  {walletChainId === 7_777_002 && signingAccess !== "granted" && (
                    <button
                      type="button"
                      className="setup-primary action-network-button"
                      onClick={() => void allowLedgerSigning()}
                      disabled={signingAccess === "requesting" || ledgerSubmitting}
                      data-testid="button-allow-ledger-signing"
                    >
                      <Wallet size={14} />{signingAccess === "requesting" ? "Confirm in your wallet…" : "Allow wallet connection"}
                    </button>
                  )}
                  {networkMessage && <small>{networkMessage}</small>}
                </div>
                </>}
                setupBlocked={<>
                {!readiness?.userLedgerSetupEnabled && (
                  <div className="ledger-setup-status" role="status">
                    <strong>{readiness?.contracts.userVaultFactory.status === "deployed" && readiness?.contracts.actionVerifier.status === "deployed"
                      ? "Ledger relayer is unavailable"
                      : "Mainnet contracts are not deployed"}</strong>
                    <p>No transaction will be sent until both contracts and the private relayer pass readiness checks.</p>
                  </div>
                )}
                </>}
                submitting={ledgerSubmitting}
                canSubmit={Boolean(readiness?.userLedgerSetupEnabled) && walletChainId === 7_777_002 && signingAccess === "granted"}
                message={ledgerMessage}
                transactions={<>
                {!!ledgerTransactions?.length && (
                  <ol className="ledger-transaction-list" aria-label="Ledger transactions">
                    {ledgerTransactions.map(transaction => (
                      <li key={`${transaction.step}:${transaction.hash}`}>
                        <span>{transaction.step === "create-user-ledger" ? "Create Ledger" : "Register ML-DSA key"}</span>
                        <code>{shortAddress(transaction.hash)}</code>
                        <strong>{transaction.status}</strong>
                      </li>
                    ))}
                  </ol>
                )}
                </>}
                onCreateLedger={createUserLedger}
              />
            </>
          )}
          {onboardingStep === 2 && (
            <>
              {networkReady
                ? <div className="onboarding-ready" role="status"><Check size={17} /><span>Your wallet is already on Arithmos.</span></div>
                : <button type="button" className="setup-primary onboarding-network-button" onClick={() => void addOrSwitchArithmos()} disabled={!ledgerReady || networkLoading || readiness?.chains.arithmos.status !== "ready"}><Wallet size={15} />{networkLoading ? "Opening your wallet…" : "Add Arithmos to your wallet"}</button>}
              {!ledgerReady && <small className="setup-feedback">This step unlocks after your Ledger is confirmed.</small>}
              {ledgerReady && readiness?.chains.arithmos.status !== "ready" && <small className="setup-feedback">Network setup is temporarily unavailable. Please try again later.</small>}
              {networkMessage && <small className="setup-feedback" role="status">{networkMessage}</small>}
            </>
          )}
          {onboardingStep === 3 && (
            <>
              <div className="faucet-coming">
                <span className="faucet-mark"><img src="/arithmos-logo.png" alt="Arithmos" /></span>
                <div><strong>10 ARITHM for transactions</strong><p>One claim per wallet. The relayer pays the claim gas.</p></div>
                {!readiness?.faucetClaimEnabled && !faucetClaimed && <span className="coming-soon">COMING SOON</span>}
              </div>
              {walletChainId !== 7_777_002 ? (
                <div className="action-network-panel" data-testid="panel-faucet-network">
                  <div className="action-network-heading">
                    <strong>Faucet authorization requires Arithmos</strong>
                    <span>{walletChainId === null ? "Checking wallet…" : `Current: Chain ID ${walletChainId}`}</span>
                  </div>
                  <p>Switching does not claim ARITHM. You will review the faucet authorization separately.</p>
                  <button
                    type="button"
                    className="setup-primary action-network-button"
                    onClick={() => void switchLedgerSetupToArithmos()}
                    disabled={networkLoading || readiness?.chains.arithmos.status !== "ready"}
                    data-testid="button-switch-to-arithmos-faucet"
                  >
                    <Wallet size={14} />{networkLoading ? "Confirm in your wallet…" : "Switch to Arithmos"}
                  </button>
                  {networkMessage && <small role="status">{networkMessage}</small>}
                </div>
              ) : (
                <button
                  type="button"
                  className={faucetClaimed ? "onboarding-claimed" : "setup-primary onboarding-network-button"}
                  onClick={() => void claimArithmosGas()}
                  disabled={!readiness?.faucetClaimEnabled || faucetLoading || faucetClaimed}
                >
                  {faucetClaimed ? <><Check size={15} />Claimed</> : faucetLoading ? "Claiming ARITHM…" : "Claim 10 ARITHM"}
                </button>
              )}
              {!readiness?.faucetClaimEnabled && !faucetClaimed && <small className="setup-feedback">{readiness?.faucetFunded === false
                ? "The faucet is not funded yet. No claim is sent."
                : readiness?.temporarilyUnavailable
                  ? "The network is busy right now, so transactions are paused for a moment. This page checks again automatically."
                  : "The faucet contract and funded relayer are not configured. No claim is sent yet."}</small>}
              {faucetMessage && <small className="setup-feedback" role="status">{faucetMessage}</small>}
              {faucetTxHash && <div className="onboarding-step-summary"><span>CONFIRMED TRANSACTION</span><code>{shortAddress(faucetTxHash)}</code></div>}
            </>
          )}
          <button
            type="button"
            className={onboardingStep === 3 && faucetClaimed ? "setup-primary onboarding-network-button" : "onboarding-later"}
            onClick={closeOnboarding}
          >
            {onboardingStep === 3 ? "Continue to portfolio" : "I’ll come back later"}
          </button>
        </section>
      </div>}
    </div>
  );
}

function LookupResult({
  result,
  registrationEnabled,
  registrationPaused = false,
  registrationNetworkReady,
  registrationLoading,
  registrationSubmitted,
  registrationMessage,
  registrationResult,
  depositsEnabled,
  onRegister,
  onOpenDeposit,
}: {
  result: FactoryLookupResult;
  registrationEnabled: boolean;
  registrationPaused?: boolean;
  registrationNetworkReady: boolean;
  registrationLoading: boolean;
  registrationSubmitted: boolean;
  registrationMessage: string;
  registrationResult: MarketRegistrationResult | null;
  depositsEnabled: boolean;
  onRegister: (candidate: FactoryCandidate) => void;
  onOpenDeposit: (candidate: FactoryCandidate, purpose: 1 | 2) => void;
}) {
  if (result.status === "invalid") return <p role="alert" className="readonly-error">Enter a valid token contract address.</p>;
  if (result.status === "unavailable") return <p role="status" className="readonly-note">{result.message}</p>;
  if (result.status === "not-listed") return <p role="status" className="readonly-note">This exact contract address is not a PonsFamily launch or an allowlisted Robinhood tokenized stock.</p>;
  if (result.status === "unsupported") return <p role="status" className="readonly-note">{result.message}</p>;
  const candidate: FactoryCandidate = result.candidate;
  return (
    <div className="readonly-lookup-result">
      <div className="readonly-token-heading">
        <TokenLogo token={{ chainId: 4663, address: candidate.address, symbol: candidate.symbol }} src={candidate.imageUrl} alt="" loading="lazy" referrerPolicy="no-referrer" fallback={<span>{candidate.symbol.slice(0, 2)}</span>} />
        <div><strong>{candidate.name} <small>{candidate.symbol}</small></strong><span>{candidate.ponsVersion}</span></div>
      </div>
      {(() => {
        // For a wrapper market the Robinhood contract is the original token (e.g. USDG); the
        // arithmUSDG wrapper address is only shown once the wrapper exists on Robinhood Chain.
        const robinhoodToken = candidate.wrapper ? candidate.wrapper.underlying : candidate.address;
        return <div><span>Robinhood contract</span><a className="token-ca-link" href={robinhoodAddressUrl(robinhoodToken)} target="_blank" rel="noreferrer" title={`View ${robinhoodToken} on Robinhood Explorer`}><code>{shortAddress(robinhoodToken)}</code><ExternalLink size={11} /></a></div>;
      })()}
      {candidate.nativeEth && <div><span>Native ETH</span><strong>Uses the WETH market; ETH is wrapped 1:1 before Shield</strong></div>}
      {candidate.wrapper && (
        candidate.wrapper.deployed
          ? <div><span>{candidate.arithmosSymbol ?? wrapperSymbolOf(candidate)} wrapper</span><a className="token-ca-link" href={robinhoodAddressUrl(candidate.wrapper.address)} target="_blank" rel="noreferrer" title={`View ${candidate.wrapper.address} on Robinhood Explorer`}><code>{shortAddress(candidate.wrapper.address)}</code><ExternalLink size={11} /></a></div>
          : <div><span>{candidate.arithmosSymbol ?? wrapperSymbolOf(candidate)} wrapper</span><strong>{candidate.wrapper.underlyingDecimals} → 18 decimals · created during registration</strong></div>
      )}
      <div><span>Price</span><strong>{price(candidate.priceUsd)}</strong></div>
      <div><span>Arithmos market</span><strong>{candidate.marketFactoryStatus.replaceAll("-", " ")}</strong></div>
      {candidate.marketTokenAddress && <div><span>Market token</span><a className="token-ca-link" href={arithmosTokenUrl(candidate.marketTokenAddress)} target="_blank" rel="noreferrer" title={`View ${candidate.marketTokenAddress} on Arithmos Explorer`}><code>{shortAddress(candidate.marketTokenAddress)}</code><ExternalLink size={11} /></a></div>}
      {candidate.listingUrl && <a href={candidate.listingUrl} target="_blank" rel="noreferrer">{sourceLinkLabel(candidate.listingUrl)} <ExternalLink size={13} /></a>}
      {candidate.marketFactoryStatus === "market-exists" ? (
        <>
          <div className="factory-next-actions">
            <button
              type="button"
              className="factory-action-primary"
              disabled={!depositsEnabled}
              onClick={() => onOpenDeposit(candidate, 2)}
            >
              Add backing
            </button>
            <button
              type="button"
              className="factory-action-secondary"
              disabled={!depositsEnabled}
              onClick={() => onOpenDeposit(candidate, 1)}
            >
              Shield
            </button>
          </div>
          <p className="bridge-action-footnote">
            Add backing locks tokens for 7 days and earns a proportional share of 0.50% from every Shield and Unshield transaction in this market.
          </p>
        </>
      ) : registrationSubmitted ? (
        <div className="tx-receipt-banner" role="status">
          <Activity size={16} />
          <div>
            <strong>Registered on Robinhood · Waiting for Arithmos token…</strong>
            <span>{registrationMessage || "No second registration is needed. The relayer is creating the Arithmos market token."}</span>
          </div>
        </div>
      ) : (
        <button
          type="button"
          disabled={!registrationEnabled || !registrationNetworkReady || candidate.marketFactoryStatus !== "ready-to-create" || registrationLoading}
          onClick={() => onRegister(candidate)}
        >
          <Shield size={14} />
          {registrationLoading ? "Requesting attestations…" : "Register market"}
        </button>
      )}
      {!registrationEnabled && candidate.marketFactoryStatus === "ready-to-create"
        && <p className="factory-registration-status">{registrationPaused
          ? "The network is busy right now, so transactions are paused for a moment. This page checks again automatically."
          : "Registration stays locked until the Robinhood source vault, Arithmos token factory, and relayer are live."}</p>}
      {registrationMessage && !registrationSubmitted && <p className="factory-registration-status" role="status">{registrationMessage}</p>}
      {registrationResult && <div className="onboarding-step-summary">
        <span>{registrationResult.status === "confirmed" ? "ROBINHOOD TX PROOF" : "ROBINHOOD PENDING TX"}</span>
        <a className="tx-proof-link" href={robinhoodTxUrl(registrationResult.transactionHash)} target="_blank" rel="noreferrer" title={registrationResult.transactionHash}>
          <code>{shortAddress(registrationResult.transactionHash)}</code>
          <ExternalLink size={11} />
        </a>
      </div>}
    </div>
  );
}

function EmptyState({ title, description }: { title: string; description: string }) {
  return <section className="bridge-panel readonly-empty"><Activity size={20} /><h3>{title}</h3><p>{description}</p><span><Check size={13} />Only verified data will be shown</span></section>;
}
