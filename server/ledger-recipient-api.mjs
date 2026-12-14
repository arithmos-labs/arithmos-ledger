import { decodeFunctionResult, encodeFunctionData, getAddress, parseAbi } from "viem";
import { rpcRequest } from "./rpc-client.mjs";

const DEFAULT_ARITHMOS_RPC_URL = "https://rpc.arithmos.fun";
const ZERO = "0x0000000000000000000000000000000000000000";
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const factoryAbi = parseAbi([
  "function isUserVault(address) view returns (bool)",
  "function vaultOf(address) view returns (address)",
]);

/**
 * Resolves the Ledger a transfer goes to. Accepts a registered Ledger address (used as is) or a
 * wallet that owns a Ledger (resolved through the factory). Anything else is rejected: the Ledger
 * contract would refuse the transfer anyway.
 */
export async function resolveLedgerRecipient(address, { env = process.env, fetchImpl = fetch } = {}) {
  if (!ADDRESS.test(address || "")) return { statusCode: 400, payload: { status: "invalid", error: "Enter a full 0x address (40 hex characters)." } };
  const factory = env.ARITHMOS_USER_VAULT_FACTORY_ADDRESS;
  if (!ADDRESS.test(factory || "")) return { statusCode: 503, payload: { status: "unavailable", error: "Ledger lookup is not configured." } };
  const url = env.ARITHMOS_RPC_URL || DEFAULT_ARITHMOS_RPC_URL;
  const call = async (functionName, args) => {
    const data = await rpcRequest(fetchImpl, url, "eth_call", [{ to: factory, data: encodeFunctionData({ abi: factoryAbi, functionName, args }) }, "latest"], { env, attempts: 2, timeoutMs: 7_000 });
    return decodeFunctionResult({ abi: factoryAbi, functionName, data });
  };
  try {
    const input = getAddress(address);
    if (await call("isUserVault", [input])) return { statusCode: 200, payload: { status: "ledger", ledger: input, via: "ledger" } };
    const vault = await call("vaultOf", [input]);
    if (getAddress(vault) !== ZERO) return { statusCode: 200, payload: { status: "ledger", ledger: getAddress(vault), owner: input, via: "wallet" } };
    return { statusCode: 404, payload: { status: "not-a-ledger", error: "This address is not an Arithmos Ledger or a wallet with one." } };
  } catch {
    return { statusCode: 503, payload: { status: "unavailable", error: "The Ledger lookup is unavailable right now. Nothing was sent." } };
  }
}
