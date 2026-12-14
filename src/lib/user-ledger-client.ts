import {
  createEncryptedCredential,
  decodeCredentialBackup,
  encodeCredentialBackup,
  signActionHash,
  unlockCredential,
  verifyCredentialPassword,
  type EncryptedCredential,
} from "./ml-dsa-credential.mjs";
import { encodeAbiParameters, keccak256 } from "viem";

export type UserLedgerWalletProvider = {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
};

export type UserLedgerSetupPayload = {
  status?: string;
  error?: string;
  vaultAddress?: string | null;
  transactions?: Array<{
    step: string;
    hash: string;
    status: "pending" | "confirmed" | "failed";
    blockNumber?: number;
  }>;
};

type Nonces = { factory: string; actionVerifier: string };

const STORAGE_PREFIX = "arithmos:user-ledger-credential:v1:";
const PENDING_RESTORE_PREFIX = "arithmos:user-ledger-credential-restore:v1:";
const BACKUP_CONFIRMED_PREFIX = "arithmos:user-ledger-backup:v1:";
const STRICT_OFFLINE_PREFIX = "arithmos:user-ledger-strict-offline:v1:";
const MIN_PASSWORD_LENGTH = 8;
const ARITHMOS_CHAIN_HEX = "0x76aaea";
const EIP712_DOMAIN_TYPE = [
  { name: "name", type: "string" },
  { name: "version", type: "string" },
  { name: "chainId", type: "uint256" },
  { name: "verifyingContract", type: "address" },
];

function isUnknownChainError(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const record = error as {
    code?: unknown;
    message?: unknown;
    data?: { originalError?: { code?: unknown; message?: unknown } };
    error?: { code?: unknown; message?: unknown };
    cause?: { code?: unknown; message?: unknown };
  };
  for (const code of [
    record.code,
    record.data?.originalError?.code,
    record.error?.code,
    record.cause?.code,
  ]) {
    if (code === 4902 || code === "4902") return true;
  }
  for (const msg of [
    record.message,
    record.data?.originalError?.message,
    record.error?.message,
    record.cause?.message,
  ]) {
    if (typeof msg === "string" && /unrecognized chain|unknown chain|4902/i.test(msg)) return true;
  }
  return false;
}

function isUnauthorizedError(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const record = error as {
    code?: unknown;
    message?: unknown;
    data?: { originalError?: { code?: unknown; message?: unknown } };
    error?: { code?: unknown; message?: unknown };
    cause?: { code?: unknown; message?: unknown };
  };
  for (const code of [
    record.code,
    record.data?.originalError?.code,
    record.error?.code,
    record.cause?.code,
  ]) {
    if (code === 4100 || code === "4100") return true;
  }
  for (const msg of [
    record.message,
    record.data?.originalError?.message,
    record.error?.message,
    record.cause?.message,
  ]) {
    if (typeof msg === "string" && /not been authorized|unauthorized/i.test(msg)) return true;
  }
  return false;
}

async function authorizeWalletAccount(provider: UserLedgerWalletProvider, account: string) {
  const requested = await provider.request({ method: "eth_requestAccounts" });
  const matched = Array.isArray(requested)
    ? requested.find((item): item is string => typeof item === "string" && item.toLowerCase() === account.toLowerCase())
    : undefined;
  if (!matched) {
    throw new Error("The connected wallet changed or did not authorize this account. Reconnect the intended account and try again.");
  }
  return matched;
}

async function findAuthorizedAccount(provider: UserLedgerWalletProvider, account: string) {
  const accounts = await provider.request({ method: "eth_accounts" });
  const matched = Array.isArray(accounts)
    ? accounts.find((item): item is string => typeof item === "string" && item.toLowerCase() === account.toLowerCase())
    : undefined;
  if (matched) return matched;
  return authorizeWalletAccount(provider, account);
}

async function switchOrAddArithmos(provider: UserLedgerWalletProvider) {
  try {
    await provider.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: ARITHMOS_CHAIN_HEX }],
    });
  } catch (error) {
    if (!isUnknownChainError(error)) throw error;
    await provider.request({
      method: "wallet_addEthereumChain",
      params: [{
        chainId: ARITHMOS_CHAIN_HEX,
        chainName: "Arithmos",
        nativeCurrency: { name: "ARITHMOS", symbol: "ARITHM", decimals: 18 },
        rpcUrls: ["https://rpc.arithmos.fun"],
        blockExplorerUrls: ["https://explorer.arithmos.fun"],
      }],
    });
    const addedChain = String(await provider.request({ method: "eth_chainId" }) ?? "").toLowerCase();
    if (addedChain !== ARITHMOS_CHAIN_HEX) {
      await provider.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: ARITHMOS_CHAIN_HEX }],
      });
    }
  }
}

export async function ensureArithmosChain(provider: UserLedgerWalletProvider) {
  const current = String(await provider.request({ method: "eth_chainId" }) ?? "").toLowerCase();
  if (current === ARITHMOS_CHAIN_HEX) return;
  try {
    await switchOrAddArithmos(provider);
  } catch (error) {
    if (!isUnauthorizedError(error)) throw error;
    await provider.request({ method: "eth_requestAccounts" });
    await switchOrAddArithmos(provider);
  }
  const after = String(await provider.request({ method: "eth_chainId" }) ?? "").toLowerCase();
  if (after !== ARITHMOS_CHAIN_HEX) {
    throw new Error("Switch your wallet to Arithmos (Chain ID 7777002) to continue.");
  }
}

function credentialStorageKey(account: string) {
  return `${STORAGE_PREFIX}${account.toLowerCase()}`;
}

function existingCredential(account: string): EncryptedCredential | null {
  const stored = window.localStorage.getItem(credentialStorageKey(account));
  if (!stored) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(stored);
  } catch {
    throw new Error("The saved encrypted credential is damaged. Remove it before creating a new Ledger.");
  }
  if (!parsed || typeof parsed !== "object") {
    throw new Error("The saved encrypted credential is damaged. Remove it before creating a new Ledger.");
  }
  return parsed as EncryptedCredential;
}

function base64ToHex(value: string) {
  const binary = atob(value);
  return `0x${Array.from(binary, character => character.charCodeAt(0).toString(16).padStart(2, "0")).join("")}`;
}

export async function signTypedData(
  provider: UserLedgerWalletProvider,
  account: string,
  domain: Record<string, unknown>,
  primaryType: string,
  types: Record<string, Array<{ name: string; type: string }>>,
  message: Record<string, string>,
) {
  const fullTypes = {
    EIP712Domain: EIP712_DOMAIN_TYPE,
    ...types,
  };
  const payload = JSON.stringify({ domain, primaryType, types: fullTypes, message });
  const requestSignature = (signer: string) => provider.request({
    method: "eth_signTypedData_v4",
    params: [signer, payload],
  });

  let signerAccount = await findAuthorizedAccount(provider, account);
  let signature: unknown;
  try {
    signature = await requestSignature(signerAccount);
  } catch (error) {
    if (!isUnauthorizedError(error)) throw error;
    // Some wallets (MetaMask with per-network site permissions) list the account but refuse to sign
    // on a network the site was not granted yet. Ask the wallet to grant this site again, then retry once.
    try {
      await provider.request({ method: "wallet_requestPermissions", params: [{ eth_accounts: {} }] });
    } catch (permissionError) {
      if (isUnauthorizedError(permissionError) || (permissionError as { code?: unknown })?.code === 4001) throw permissionError;
    }
    signerAccount = await authorizeWalletAccount(provider, account);
    try {
      signature = await requestSignature(signerAccount);
    } catch (retryError) {
      if (!isUnauthorizedError(retryError)) throw retryError;
      throw new Error(
        "Your wallet has not allowed this site to sign with this account on Arithmos. Open your wallet's connected sites, allow this account and the Arithmos network for markets.arithmos.fun, then try again. No Ledger transaction was submitted.",
      );
    }
  }
  if (typeof signature !== "string" || !/^0x[0-9a-fA-F]{130}$/.test(signature)) {
    throw new Error("Your wallet did not return a valid typed-data signature.");
  }
  return signature;
}

export async function createUserLedgerOnchain({
  account,
  provider,
  factoryAddress,
  verifierAddress,
  relayerAddress,
  nonces,
  password,
  passwordConfirmation,
}: {
  account: string;
  provider: UserLedgerWalletProvider;
  factoryAddress: string;
  verifierAddress: string;
  relayerAddress: string;
  nonces: Nonces;
  password: string;
  passwordConfirmation: string;
}): Promise<UserLedgerSetupPayload> {
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new Error("Choose a password with at least 8 characters.");
  }
  if (password !== passwordConfirmation) throw new Error("The passwords do not match.");
  await findAuthorizedAccount(provider, account);

  const savedCredential = existingCredential(account);
  let credential: EncryptedCredential;
  if (savedCredential) {
    const unlocked = await unlockCredential(password, savedCredential);
    unlocked.secretKey.fill(0);
    credential = savedCredential;
  } else {
    credential = await createEncryptedCredential(password);
    window.localStorage.setItem(credentialStorageKey(account), JSON.stringify(credential));
  }

  await ensureArithmosChain(provider);

  const deadline = Math.floor(Date.now() / 1000) + 240;
  const createSignature = await signTypedData(
    provider,
    account,
    {
      name: "Arithmos User Vault Factory",
      version: "1",
      chainId: 7_777_002,
      verifyingContract: factoryAddress,
    },
    "CreateVault",
    {
      CreateVault: [
        { name: "owner", type: "address" },
        { name: "relayer", type: "address" },
        { name: "nonce", type: "uint256" },
        { name: "deadline", type: "uint256" },
      ],
    },
    {
      owner: account,
      relayer: relayerAddress,
      nonce: nonces.factory,
      deadline: String(deadline),
    },
  );

  const accountList = await provider.request({ method: "eth_accounts" });
  if (!Array.isArray(accountList) || !accountList.some((item) =>
    typeof item === "string" && item.toLowerCase() === account.toLowerCase()
  )) {
    throw new Error("The connected wallet changed. Reconnect the intended account and try again.");
  }

  const registerSignature = await signTypedData(
    provider,
    account,
    {
      name: "Arithmos Action Verifier",
      version: "1",
      chainId: 7_777_002,
      verifyingContract: verifierAddress,
    },
    "RegisterMLDSAKey",
    {
      RegisterMLDSAKey: [
        { name: "account", type: "address" },
        { name: "publicKeyHash", type: "bytes32" },
        { name: "nonce", type: "uint256" },
        { name: "deadline", type: "uint256" },
      ],
    },
    {
      account,
      publicKeyHash: credential.publicKeyHash,
      nonce: nonces.actionVerifier,
      deadline: String(deadline),
    },
  );

  const currentAccounts = await provider.request({ method: "eth_accounts" });
  if (!Array.isArray(currentAccounts) || !currentAccounts.some((item) =>
    typeof item === "string" && item.toLowerCase() === account.toLowerCase()
  )) {
    throw new Error("The connected wallet changed. Reconnect the intended account and try again.");
  }

  const response = await fetch("/market-api/user-ledger", {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({
      account,
      publicKeyHash: credential.publicKeyHash,
      createDeadline: deadline,
      registerDeadline: deadline,
      createSignature,
      registerSignature,
    }),
  });
  let payload: UserLedgerSetupPayload;
  try {
    payload = await response.json() as UserLedgerSetupPayload;
  } catch {
    throw new Error("The transaction service returned an invalid response.");
  }
  if (!response.ok && response.status !== 207) {
    const message = typeof payload.error === "string"
      ? payload.error
      : `Ledger setup failed with HTTP ${response.status}.`;
    throw Object.assign(new Error(message), { transactionPayload: payload });
  }
  return payload;
}

export function hasStoredUserLedgerCredential(account: string) {
  try {
    return Boolean(window.localStorage.getItem(credentialStorageKey(account)));
  } catch {
    return false;
  }
}

function safeStorage() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function readJson<T>(key: string): T | null {
  const raw = safeStorage()?.getItem(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function storedUserLedgerCredential(account: string): EncryptedCredential | null {
  try {
    return existingCredential(account);
  } catch {
    return null;
  }
}

/// Asks the browser not to clear this site's storage on its own. Browsers may
/// decline; the backup file is what protects against a lost device.
export async function requestPersistentLedgerStorage() {
  try {
    if (navigator.storage?.persisted && await navigator.storage.persisted()) return true;
    return Boolean(await navigator.storage?.persist?.());
  } catch {
    return false;
  }
}

/// Creates the ML-DSA key for a wallet and keeps it, encrypted, in this
/// browser. Runs entirely offline.
export async function generateUserLedgerKey(account: string, password: string, passwordConfirmation: string) {
  if (password.length < MIN_PASSWORD_LENGTH) throw new Error("Choose a password with at least 8 characters.");
  if (password !== passwordConfirmation) throw new Error("The passwords do not match.");
  const credential = await createEncryptedCredential(password);
  safeStorage()?.setItem(credentialStorageKey(account), JSON.stringify(credential));
  safeStorage()?.removeItem(`${BACKUP_CONFIRMED_PREFIX}${account.toLowerCase()}`);
  void requestPersistentLedgerStorage();
  return credential;
}

export function buildUserLedgerBackup(account: string) {
  const credential = existingCredential(account);
  if (!credential) throw new Error("There is no Ledger key in this browser to back up.");
  return encodeCredentialBackup(credential, account);
}

export function isUserLedgerBackupConfirmed(account: string) {
  const credential = storedUserLedgerCredential(account);
  if (!credential) return false;
  return safeStorage()?.getItem(`${BACKUP_CONFIRMED_PREFIX}${account.toLowerCase()}`) === credential.publicKeyHash.toLowerCase();
}

export function confirmUserLedgerBackup(account: string) {
  const credential = existingCredential(account);
  if (!credential) return;
  safeStorage()?.setItem(`${BACKUP_CONFIRMED_PREFIX}${account.toLowerCase()}`, credential.publicKeyHash.toLowerCase());
}

/// Reads a backup and checks its password. Works offline. The key is held as
/// a pending restore until the chain confirms it is this wallet's key.
export async function stageUserLedgerRestore(account: string, backupText: string, password: string) {
  const backup = decodeCredentialBackup(backupText);
  if (backup.account.toLowerCase() !== account.toLowerCase()) {
    throw new Error(`This backup belongs to wallet ${backup.account.slice(0, 6)}…${backup.account.slice(-4)}. Connect that wallet, or choose the backup for this one.`);
  }
  try {
    await verifyCredentialPassword(password, backup.credential);
  } catch {
    throw new Error("Incorrect password for this backup.");
  }
  safeStorage()?.setItem(`${PENDING_RESTORE_PREFIX}${account.toLowerCase()}`, JSON.stringify(backup.credential));
  return backup.credential.publicKeyHash;
}

export function pendingUserLedgerRestore(account: string): EncryptedCredential | null {
  return readJson<EncryptedCredential>(`${PENDING_RESTORE_PREFIX}${account.toLowerCase()}`);
}

export function discardUserLedgerRestore(account: string) {
  safeStorage()?.removeItem(`${PENDING_RESTORE_PREFIX}${account.toLowerCase()}`);
}

/// Online step of a restore: keeps the staged key only if it is the key
/// registered on-chain for this wallet.
export function finishUserLedgerRestore(account: string, registeredKeyHash: string | null | undefined) {
  const pending = pendingUserLedgerRestore(account);
  if (!pending) throw new Error("Restore your backup again; the staged key was not found.");
  if (!registeredKeyHash) {
    throw new Error("This wallet has no key registered on Arithmos yet, so there is nothing to restore.");
  }
  if (pending.publicKeyHash.toLowerCase() !== registeredKeyHash.toLowerCase()) {
    discardUserLedgerRestore(account);
    throw new Error("This backup holds an older or different key than the one registered for this wallet. Use your most recent backup.");
  }
  const storage = safeStorage();
  if (!storage) throw new Error("This browser blocks site storage, so the key cannot be kept here.");
  storage.setItem(credentialStorageKey(account), JSON.stringify(pending));
  storage.setItem(`${BACKUP_CONFIRMED_PREFIX}${account.toLowerCase()}`, pending.publicKeyHash.toLowerCase());
  discardUserLedgerRestore(account);
  void requestPersistentLedgerStorage();
}

export function isStrictOfflineSigning(account: string) {
  return safeStorage()?.getItem(`${STRICT_OFFLINE_PREFIX}${account.toLowerCase()}`) === "1";
}

export function setStrictOfflineSigning(account: string, enabled: boolean) {
  if (enabled) safeStorage()?.setItem(`${STRICT_OFFLINE_PREFIX}${account.toLowerCase()}`, "1");
  else safeStorage()?.removeItem(`${STRICT_OFFLINE_PREFIX}${account.toLowerCase()}`);
}

export type SignedLedgerAction = {
  actionHash: string;
  mlDsaSignature: string;
  publicKey: string;
  publicKeyHash: string;
};

/// ML-DSA part of an authorization. Needs only the password and this
/// browser's key, so it can run offline.
export async function signLedgerAction(account: string, password: string, actionHash: string): Promise<SignedLedgerAction> {
  if (!/^0x[0-9a-fA-F]{64}$/.test(actionHash)) throw new Error("The on-chain action hash is invalid.");
  const credential = existingCredential(account);
  if (!credential) throw new Error("This browser has no Ledger key for this wallet. Restore it from your backup first.");
  const mlDsaSignature = await signActionHash(password, credential, actionHash as `0x${string}`);
  return {
    actionHash,
    mlDsaSignature,
    publicKey: base64ToHex(credential.publicKey),
    publicKeyHash: credential.publicKeyHash,
  };
}

export async function authorizeUserAction({
  account,
  provider,
  verifierAddress,
  actionHash,
  password,
}: {
  account: string;
  provider: UserLedgerWalletProvider;
  verifierAddress: string;
  actionHash: string;
  password: string;
}): Promise<string> {
  if (!/^0x[0-9a-fA-F]{64}$/.test(actionHash)) throw new Error("The on-chain action hash is invalid.");
  if (!existingCredential(account)) throw new Error("This browser has no Ledger key for this wallet. Restore it from your backup first.");
  const signed = await signLedgerAction(account, password, actionHash);
  return completeLedgerActionAuthorization({ account, provider, verifierAddress, signed });
}

/// Online part of an authorization: the wallet signature and the action-auth permit.
export async function completeLedgerActionAuthorization({
  account,
  provider,
  verifierAddress,
  signed,
}: {
  account: string;
  provider: UserLedgerWalletProvider;
  verifierAddress: string;
  signed: SignedLedgerAction;
}): Promise<string> {
  if (!/^0x[0-9a-fA-F]{40}$/.test(account) || !/^0x[0-9a-fA-F]{40}$/.test(verifierAddress)) {
    throw new Error("The connected account or Action Verifier address is invalid.");
  }
  const { actionHash, mlDsaSignature, publicKey, publicKeyHash } = signed;
  if (!/^0x[0-9a-fA-F]{64}$/.test(actionHash)) throw new Error("The on-chain action hash is invalid.");
  if (String(await provider.request({ method: "eth_chainId" })).toLowerCase() !== "0x76aaea") {
    throw new Error("Switch your wallet to Arithmos before authorizing this action.");
  }
  const accounts = await provider.request({ method: "eth_accounts" });
  if (!Array.isArray(accounts) || !accounts.some(value =>
    typeof value === "string" && value.toLowerCase() === account.toLowerCase()
  )) throw new Error("The connected wallet changed. Reconnect the intended account.");

  const signatureHash = keccak256(mlDsaSignature as `0x${string}`);
  const proofHash = keccak256(encodeAbiParameters(
    [{ type: "bytes32" }, { type: "bytes32" }],
    [publicKeyHash as `0x${string}`, signatureHash],
  ));
  const validUntil = Math.floor(Date.now() / 1000) + 60;
  const walletSignature = await signTypedData(
    provider,
    account,
    {
      name: "Arithmos Action Verifier",
      version: "1",
      chainId: 7_777_002,
      verifyingContract: verifierAddress,
    },
    "ActionAuthorization",
    {
      ActionAuthorization: [
        { name: "account", type: "address" },
        { name: "actionHash", type: "bytes32" },
        { name: "publicKeyHash", type: "bytes32" },
        { name: "proofHash", type: "bytes32" },
        { name: "validUntil", type: "uint64" },
      ],
    },
    {
      account,
      actionHash,
      publicKeyHash,
      proofHash,
      validUntil: String(validUntil),
    },
  );
  const currentAccounts = await provider.request({ method: "eth_accounts" });
  if (!Array.isArray(currentAccounts) || !currentAccounts.some(value =>
    typeof value === "string" && value.toLowerCase() === account.toLowerCase()
  )) throw new Error("The connected wallet changed before authorization was submitted.");

  const response = await fetch("/market-api/action-authorization", {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({
      account,
      actionHash,
      publicKey,
      mlDsaSignature,
      walletSignature,
      validUntil,
    }),
    cache: "no-store",
  });
  const payload = await response.json() as { authorization?: string; error?: string };
  if (!response.ok || typeof payload.authorization !== "string" || !/^0x[0-9a-fA-F]+$/.test(payload.authorization)) {
    throw new Error(payload.error || "The Action Verifier did not authorize this transaction.");
  }
  return payload.authorization;
}
