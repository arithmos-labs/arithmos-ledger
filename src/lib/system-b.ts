// System B (multi-chain) browser helpers: chain catalog, wallet chain switching, chain activation,
// market registration, Shield / Add backing with the relayer's fee quote, and the user-submitted
// source release that finishes an Unshield or backing exit.
import { encodeFunctionData, toEventSelector } from "viem";

export type WalletRequester = {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
};

export type SystemBChain = {
  chainId: number;
  key: string;
  name: string;
  native: { name: string; symbol: string };
  explorer: string;
  rpcUrls: string[];
  officialTokens: Array<{ address: string; symbol: string; decimals: number }>;
  launchpads: Array<{ key: string; label: string; url?: string }>;
  vault?: string;
};

export type ChainsOverview = {
  active: SystemBChain[];
  available: SystemBChain[];
  moreComingSoon: boolean;
};

export type TokenLabel = { label: "official" | "ondo" | "launchpad" | "stock"; text: string } | null;

export type SystemBCandidate = {
  chainId: number;
  chainName: string;
  chainActive: boolean;
  vault: string | null;
  address: string;
  native: boolean;
  name: string;
  symbol: string;
  decimals: number;
  listingHash: string;
  registrationVersion: number;
  listingSource: "native" | "open" | "robinhood-allowlist" | "ponsfamily";
  label: TokenLabel;
  registered: boolean;
  arithmos?: { status: "created" | "waiting" | "unknown"; marketId?: string; marketToken?: string; transactionHash?: string | null } | null;
};

export type TokenLookupMatch = {
  chainId: number;
  chainName: string;
  active: boolean;
  activatable: boolean;
  name: string;
  symbol: string;
  decimals: number;
  label: TokenLabel;
};

export const NATIVE_TOKEN = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE";
export const ARITHMOS_CHAIN_ID = 7_777_002;
const HASH = /^0x[0-9a-fA-F]{64}$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const MARKET_REGISTERED = toEventSelector("MarketRegistered(bytes32,address,address,uint8,bytes32)");
const MARKET_DEPOSIT = toEventSelector("MarketDeposit(bytes32,bytes32,address,address,uint256,uint8,uint256)");

const vaultAbi = [
  {
    type: "function", name: "registerMarket", stateMutability: "nonpayable",
    inputs: [
      { name: "token", type: "address" }, { name: "ponsVersion", type: "uint8" }, { name: "listingHash", type: "bytes32" },
      { name: "deadline", type: "uint256" }, { name: "signatures", type: "bytes[]" },
    ],
    outputs: [{ name: "marketId", type: "bytes32" }],
  },
  {
    type: "function", name: "deposit", stateMutability: "payable",
    inputs: [
      { name: "token", type: "address" }, { name: "destinationVault", type: "address" }, { name: "requestedAmount", type: "uint256" },
      { name: "purpose", type: "uint8" }, { name: "relayFee", type: "uint256" }, { name: "quoteDeadline", type: "uint256" },
      { name: "quoteSignature", type: "bytes" },
    ],
    outputs: [{ name: "depositId", type: "bytes32" }],
  },
  {
    type: "function", name: "releaseReturn", stateMutability: "nonpayable",
    inputs: [
      { name: "requestId", type: "bytes32" }, { name: "marketId", type: "bytes32" }, { name: "backerOrOwner", type: "address" },
      { name: "recipient", type: "address" }, { name: "grossAmount", type: "uint256" }, { name: "feeAmount", type: "uint256" },
      { name: "returnKind", type: "uint8" }, { name: "arithmosTxHash", type: "bytes32" }, { name: "logIndex", type: "uint256" },
      { name: "arithmosBlockHash", type: "bytes32" }, { name: "deadline", type: "uint256" }, { name: "signatures", type: "bytes[]" },
    ],
    outputs: [],
  },
  {
    type: "function", name: "claimCreatorFees", stateMutability: "nonpayable",
    inputs: [{ name: "marketId", type: "bytes32" }, { name: "amount", type: "uint256" }], outputs: [{ name: "claimId", type: "bytes32" }],
  },
  {
    type: "function", name: "claimBackerFees", stateMutability: "nonpayable",
    inputs: [{ name: "marketId", type: "bytes32" }, { name: "amount", type: "uint256" }], outputs: [{ name: "claimId", type: "bytes32" }],
  },
] as const;

const erc20Abi = [
  { type: "function", name: "approve", stateMutability: "nonpayable", inputs: [{ name: "spender", type: "address" }, { name: "amount", type: "uint256" }], outputs: [{ name: "", type: "bool" }] },
] as const;

async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...init });
  const payload = await response.json().catch(() => ({})) as T & { error?: string; message?: string };
  if (!response.ok) throw new Error(payload.error || payload.message || "The request failed. Try again in a moment.");
  return payload;
}

export const fetchChainsOverview = (fresh = false) => getJson<ChainsOverview>(`/market-api/v2/chains${fresh ? "?fresh=1" : ""}`);

export const lookupTokenAcrossChains = (address: string) =>
  getJson<{ status: string; address: string; matches: TokenLookupMatch[] }>(`/market-api/v2/token-lookup?address=${encodeURIComponent(address)}`);

export const fetchSystemBCandidate = (chainId: number, address: string) =>
  getJson<{ status: "eligible" | "registered" | "chain-inactive"; candidate: SystemBCandidate }>(
    `/market-api/v2/factory/candidate?chainId=${chainId}&address=${encodeURIComponent(address)}`,
  );

export function chainHex(chainId: number) {
  return `0x${chainId.toString(16)}`;
}

export async function walletChainId(provider: WalletRequester) {
  return Number.parseInt(String(await provider.request({ method: "eth_chainId" })), 16);
}

/** Switches the wallet to `chain`, adding it from the catalog when the wallet does not know it. */
export async function ensureChain(provider: WalletRequester, chain: Pick<SystemBChain, "chainId" | "name" | "native" | "rpcUrls" | "explorer">) {
  if (await walletChainId(provider) === chain.chainId) return;
  try {
    await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: chainHex(chain.chainId) }] });
  } catch (error) {
    const code = (error as { code?: number; data?: { originalError?: { code?: number } } }).code
      ?? (error as { data?: { originalError?: { code?: number } } }).data?.originalError?.code;
    if (code !== 4902 && code !== -32603) throw new Error(`Switch your wallet to ${chain.name} to continue.`);
    await provider.request({
      method: "wallet_addEthereumChain",
      params: [{
        chainId: chainHex(chain.chainId),
        chainName: chain.name,
        nativeCurrency: { name: chain.native.name, symbol: chain.native.symbol, decimals: 18 },
        rpcUrls: chain.rpcUrls,
        blockExplorerUrls: [chain.explorer],
      }],
    });
    await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: chainHex(chain.chainId) }] }).catch(() => undefined);
  }
  if (await walletChainId(provider) !== chain.chainId) throw new Error(`Your wallet did not switch to ${chain.name}.`);
}

async function assertAccount(provider: WalletRequester, account: string) {
  const accounts = await provider.request({ method: "eth_accounts" });
  if (!Array.isArray(accounts) || !accounts.some((value) => typeof value === "string" && value.toLowerCase() === account.toLowerCase())) {
    throw new Error("The connected wallet changed. Reconnect the intended wallet.");
  }
}

async function send(provider: WalletRequester, tx: { from: string; to: string; data?: string; value?: bigint }) {
  const hash = await provider.request({
    method: "eth_sendTransaction",
    params: [{ from: tx.from, to: tx.to, ...(tx.data ? { data: tx.data } : {}), value: `0x${(tx.value ?? 0n).toString(16)}` }],
  });
  if (typeof hash !== "string" || !HASH.test(hash)) throw new Error("The wallet did not return a valid transaction hash.");
  return hash;
}

type Receipt = { status?: string; blockNumber?: string; logs?: Array<{ address?: string; topics?: string[]; data?: string }> };

export async function waitForReceipt(provider: WalletRequester, hash: string, timeoutMs = 180_000): Promise<Receipt | null> {
  const endAt = Date.now() + timeoutMs;
  while (Date.now() < endAt) {
    const receipt = await provider.request({ method: "eth_getTransactionReceipt", params: [hash] }).catch(() => null) as Receipt | null;
    if (receipt) {
      if (receipt.status !== "0x1" && receipt.status !== "0x01") throw new Error("The transaction reverted on-chain.");
      return receipt;
    }
    await new Promise((resolve) => setTimeout(resolve, 2_500));
  }
  return null;
}

/**
 * Tells the relayer about a transaction the user just sent on a source chain, so it is relayed
 * right away rather than when the block scan reaches it. Best effort: the scan remains the backstop.
 */
export function reportTransaction(chainId: number, transactionHash: string) {
  void fetch("/market-api/v2/relay/submit", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chainId, transactionHash }),
    keepalive: true,
  }).catch(() => undefined);
}

// ---------------------------------------------------------------- chain activation

export type ActivationQuote = { chainId: number; activator: string; amount: string; reserve?: string; expiresAt: number };
export type ActivationJob = {
  chainId: number;
  status: "paid" | "deploying" | "attesting" | "active" | "refunded" | "superseded" | "failed" | string;
  paymentTxHash: string;
  deployTxHash?: string;
  vault?: string;
  refundTxHash?: string;
  error?: string;
};
export type ActivationProgress =
  | { stage: "quote"; quote: ActivationQuote }
  | { stage: "paying"; hash?: string }
  | { stage: "confirming"; hash: string }
  | { stage: "job"; job: ActivationJob };

export const fetchActivationQuote = (chainId: number) =>
  getJson<{ quote: ActivationQuote; quoteSignature: string }>(`/market-api/v2/activation/quote?chainId=${chainId}`);

export async function fetchActivationJobs(params: { chainId?: number; paymentTxHash?: string }) {
  const query = params.paymentTxHash ? `paymentTxHash=${params.paymentTxHash}` : `chainId=${params.chainId}`;
  return (await getJson<{ jobs: ActivationJob[] }>(`/market-api/v2/activation/status?${query}`)).jobs;
}

const ACTIVATION_STORAGE_KEY = "arithmos-system-b-activation";

export function savedActivation(chainId: number): { paymentTxHash: string; quote: ActivationQuote; quoteSignature: string } | null {
  try {
    const saved = JSON.parse(window.localStorage.getItem(ACTIVATION_STORAGE_KEY) || "{}");
    return saved[chainId] ?? null;
  } catch {
    return null;
  }
}

export function clearSavedActivation(chainId: number) {
  saveActivation(chainId, null);
}

function saveActivation(chainId: number, value: unknown) {
  try {
    const saved = JSON.parse(window.localStorage.getItem(ACTIVATION_STORAGE_KEY) || "{}");
    if (value === null) delete saved[chainId];
    else saved[chainId] = value;
    window.localStorage.setItem(ACTIVATION_STORAGE_KEY, JSON.stringify(saved));
  } catch {
    // Storage is optional; the activator status can still be found by chain.
  }
}

/**
 * Pays the quoted activation cost on the chain being activated, then hands the payment to the
 * activator, which deploys the canonical vault and gets the attestors to add the chain.
 * A payment that was already made (saved locally) is resubmitted instead of paying twice.
 */
export async function activateChain({
  provider, account, chain, onProgress,
}: {
  provider: WalletRequester;
  account: string;
  chain: SystemBChain;
  onProgress: (progress: ActivationProgress) => void;
}) {
  let saved = savedActivation(chain.chainId);
  if (!saved) {
    const { quote, quoteSignature } = await fetchActivationQuote(chain.chainId);
    onProgress({ stage: "quote", quote });
    await ensureChain(provider, chain);
    await assertAccount(provider, account);
    onProgress({ stage: "paying" });
    const hash = await send(provider, { from: account, to: quote.activator, value: BigInt(quote.amount) });
    saved = { paymentTxHash: hash, quote, quoteSignature };
    saveActivation(chain.chainId, saved);
    onProgress({ stage: "confirming", hash });
    await waitForReceipt(provider, hash, 300_000);
  } else {
    onProgress({ stage: "confirming", hash: saved.paymentTxHash });
  }
  // The activator waits for a few confirmations; it answers 422 "needs more confirmations" until then.
  const endAt = Date.now() + 15 * 60_000;
  let lastError = "";
  while (Date.now() < endAt) {
    const response = await fetch("/market-api/v2/activation/request", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chainId: chain.chainId, paymentTxHash: saved.paymentTxHash, quote: saved.quote, quoteSignature: saved.quoteSignature }),
      cache: "no-store",
    });
    const payload = await response.json().catch(() => ({})) as { job?: ActivationJob; error?: string };
    if (response.ok && payload.job) {
      onProgress({ stage: "job", job: payload.job });
      break;
    }
    lastError = payload.error || "The activation service did not accept the payment yet.";
    if (/already been used|already/i.test(lastError)) break;
    if (!/confirmation|retry/i.test(lastError)) throw new Error(lastError);
    await new Promise((resolve) => setTimeout(resolve, 5_000));
  }
  // Follow the job until it is final.
  while (Date.now() < endAt) {
    const jobs = await fetchActivationJobs({ paymentTxHash: saved.paymentTxHash }).catch(() => []);
    const job = jobs[0];
    if (job) {
      onProgress({ stage: "job", job });
      if (["active", "refunded", "superseded", "failed"].includes(job.status)) {
        saveActivation(chain.chainId, null);
        return job;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 5_000));
  }
  throw new Error(lastError || "Activation is still running. Reopen this window later to see its progress.");
}

// ---------------------------------------------------------------- market registration

export async function registerSystemBMarket({
  provider, account, candidate, chain,
}: {
  provider: WalletRequester;
  account: string;
  candidate: SystemBCandidate;
  chain: SystemBChain;
}) {
  if (!candidate.vault || !ADDRESS.test(candidate.vault)) throw new Error(`${chain.name} is not active yet.`);
  await ensureChain(provider, chain);
  await assertAccount(provider, account);
  const deadline = Math.floor(Date.now() / 1000) + 240;
  const attest = await getJson<{ status: string; ponsVersion: number; listingHash: string; deadline: string; signatures: string[] }>(
    "/market-api/v2/market-registration-attestations",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sourceChainId: candidate.chainId, token: candidate.address, creator: account, listingHash: candidate.listingHash, deadline }),
    },
  );
  if (attest.status !== "attested" || !Array.isArray(attest.signatures) || attest.signatures.length < 2) {
    throw new Error("The independent market-registration attestations are unavailable.");
  }
  const data = encodeFunctionData({
    abi: vaultAbi,
    functionName: "registerMarket",
    args: [candidate.address as `0x${string}`, attest.ponsVersion, attest.listingHash as `0x${string}`, BigInt(attest.deadline), attest.signatures as `0x${string}`[]],
  });
  const hash = await send(provider, { from: account, to: candidate.vault, data });
  const receipt = await waitForReceipt(provider, hash);
  reportTransaction(chain.chainId, hash);
  const event = receipt?.logs?.find((log) => log.address?.toLowerCase() === candidate.vault!.toLowerCase() && log.topics?.[0]?.toLowerCase() === MARKET_REGISTERED.toLowerCase());
  return { status: receipt ? "confirmed" as const : "pending" as const, transactionHash: hash, marketId: event?.topics?.[1] };
}

// ---------------------------------------------------------------- Shield / Add backing

export type RelayFeeQuote = { chainId: number; vault: string; fee: string; deadline: string; signature: string };
export const fetchRelayFee = (chainId: number) => getJson<RelayFeeQuote>(`/market-api/v2/relay-fee?chainId=${chainId}`);

export type DepositStep = { step: "approve" | "deposit"; hash: string; status: "submitted" | "confirmed" | "pending" };

export async function submitSystemBDeposit({
  provider, account, chain, sourceVault, userVault, sourceToken, amount, purpose, onUpdate,
}: {
  provider: WalletRequester;
  account: string;
  chain: SystemBChain;
  sourceVault: string;
  userVault: string;
  sourceToken: string;
  amount: bigint;
  purpose: 1 | 2;
  onUpdate: (step: DepositStep) => void;
}) {
  if (amount <= 0n) throw new Error("Amount must be greater than zero.");
  await ensureChain(provider, chain);
  await assertAccount(provider, account);
  const native = sourceToken.toLowerCase() === NATIVE_TOKEN.toLowerCase();
  if (!native) {
    const allowance = BigInt(String(await provider.request({
      method: "eth_call",
      params: [{ to: sourceToken, data: `0xdd62ed3e${account.slice(2).toLowerCase().padStart(64, "0")}${sourceVault.slice(2).toLowerCase().padStart(64, "0")}` }, "latest"],
    })));
    if (allowance < amount) {
      const hash = await send(provider, { from: account, to: sourceToken, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [sourceVault as `0x${string}`, amount] }) });
      onUpdate({ step: "approve", hash, status: "submitted" });
      const receipt = await waitForReceipt(provider, hash);
      onUpdate({ step: "approve", hash, status: receipt ? "confirmed" : "pending" });
      if (!receipt) throw new Error("The approval is still pending. Try again once it confirms.");
    }
  }
  // The quote is fetched right before sending, so its fee matches current gas.
  const quote = await fetchRelayFee(chain.chainId);
  if (quote.vault.toLowerCase() !== sourceVault.toLowerCase()) throw new Error("The relay quote is for a different vault.");
  const fee = BigInt(quote.fee);
  const data = encodeFunctionData({
    abi: vaultAbi,
    functionName: "deposit",
    args: [sourceToken as `0x${string}`, userVault as `0x${string}`, amount, purpose, fee, BigInt(quote.deadline), quote.signature as `0x${string}`],
  });
  const hash = await send(provider, { from: account, to: sourceVault, data, value: native ? amount + fee : fee });
  onUpdate({ step: "deposit", hash, status: "submitted" });
  const receipt = await waitForReceipt(provider, hash);
  reportTransaction(chain.chainId, hash);
  onUpdate({ step: "deposit", hash, status: receipt ? "confirmed" : "pending" });
  const event = receipt?.logs?.find((log) => log.address?.toLowerCase() === sourceVault.toLowerCase() && log.topics?.[0]?.toLowerCase() === MARKET_DEPOSIT.toLowerCase());
  return { transactionHash: hash, depositId: event?.topics?.[1] ?? null, relayFee: fee, confirmed: Boolean(receipt) };
}

// ---------------------------------------------------------------- Unshield / backing exit release

/** Gets the attested release for an Arithmos return request and submits it on the source chain. */
/**
 * Whether a return can be claimed on its source chain yet: true once 2 of 3 attestors have signed
 * the release (they wait for Arithmos confirmations first). Any error means "not yet".
 */
export async function isReleaseClaimable(transactionHash: string, logIndex: number) {
  try {
    const proof = await getJson<{ status: string }>("/market-api/v2/return-release-proof", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ transactionHash, logIndex }),
    });
    return proof.status === "attested";
  } catch {
    return false;
  }
}

export async function claimSourceRelease({
  provider, account, chain, transactionHash, logIndex,
}: {
  provider: WalletRequester;
  account: string;
  chain: SystemBChain;
  transactionHash: string;
  logIndex: number;
}) {
  const proof = await getJson<{ status: string; chainId: number; vault: string; args: unknown[] }>("/market-api/v2/return-release-proof", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ transactionHash, logIndex }),
  });
  if (proof.status !== "attested" || Number(proof.chainId) !== chain.chainId) throw new Error("The release proof is unavailable right now.");
  await ensureChain(provider, chain);
  await assertAccount(provider, account);
  const [requestId, marketId, owner, recipient, gross, fee, kind, arithmosTx, index, blockHash, deadline, signatures] = proof.args as [
    string, string, string, string, string, string, number | string, string, number | string, string, string, string[],
  ];
  const data = encodeFunctionData({
    abi: vaultAbi,
    functionName: "releaseReturn",
    args: [
      requestId as `0x${string}`, marketId as `0x${string}`, owner as `0x${string}`, recipient as `0x${string}`,
      BigInt(gross), BigInt(fee), Number(kind), arithmosTx as `0x${string}`, BigInt(index), blockHash as `0x${string}`,
      BigInt(deadline), signatures as `0x${string}`[],
    ],
  });
  const hash = await send(provider, { from: account, to: proof.vault, data });
  const receipt = await waitForReceipt(provider, hash);
  reportTransaction(chain.chainId, hash);
  return { transactionHash: hash, confirmed: Boolean(receipt) };
}

// ---------------------------------------------------------------- fee claims

export async function claimSystemBFees({
  provider, account, chain, sourceVault, marketId, amount, kind,
}: {
  provider: WalletRequester;
  account: string;
  chain: SystemBChain;
  sourceVault: string;
  marketId: string;
  amount: bigint;
  kind: "creator" | "backer";
}) {
  await ensureChain(provider, chain);
  await assertAccount(provider, account);
  const data = encodeFunctionData({
    abi: vaultAbi,
    functionName: kind === "creator" ? "claimCreatorFees" : "claimBackerFees",
    args: [marketId as `0x${string}`, amount],
  });
  const hash = await send(provider, { from: account, to: sourceVault, data });
  const receipt = await waitForReceipt(provider, hash);
  reportTransaction(chain.chainId, hash);
  return { transactionHash: hash, confirmed: Boolean(receipt) };
}

export function formatNative(wei: string | bigint, symbol: string, digits = 6) {
  const value = typeof wei === "bigint" ? wei : BigInt(wei);
  const whole = value / 10n ** 18n;
  const fraction = (value % 10n ** 18n).toString().padStart(18, "0").slice(0, digits).replace(/0+$/, "");
  return `${whole}${fraction ? `.${fraction}` : ""} ${symbol}`;
}
