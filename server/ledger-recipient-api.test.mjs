import assert from "node:assert/strict";
import test from "node:test";
import { decodeFunctionData, encodeAbiParameters, parseAbi } from "viem";
import { resolveLedgerRecipient } from "./ledger-recipient-api.mjs";

const abi = parseAbi(["function isUserVault(address) view returns (bool)", "function vaultOf(address) view returns (address)"]);
const LEDGER = "0x1111111111111111111111111111111111111111";
const WALLET = "0x2222222222222222222222222222222222222222";
const env = { ARITHMOS_USER_VAULT_FACTORY_ADDRESS: "0xEC77B401D07a95632BECB2842Dd7E82FE90BbDd1", ARITHMOS_RPC_URL: "https://rpc.test" };
const fetchImpl = async (_url, init) => {
  const body = JSON.parse(init.body);
  const { functionName, args } = decodeFunctionData({ abi, data: body.params[0].data });
  const who = args[0].toLowerCase();
  const result = functionName === "isUserVault"
    ? encodeAbiParameters([{ type: "bool" }], [who === LEDGER])
    : encodeAbiParameters([{ type: "address" }], [who === WALLET ? LEDGER : "0x0000000000000000000000000000000000000000"]);
  return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }), { status: 200, headers: { "content-type": "application/json" } });
};

test("a registered Ledger address is used as is", async () => {
  const { payload } = await resolveLedgerRecipient(LEDGER, { env, fetchImpl });
  assert.equal(payload.status, "ledger");
  assert.equal(payload.ledger.toLowerCase(), LEDGER);
  assert.equal(payload.via, "ledger");
});

test("a wallet with a Ledger resolves to that Ledger", async () => {
  const { payload } = await resolveLedgerRecipient(WALLET, { env, fetchImpl });
  assert.equal(payload.ledger.toLowerCase(), LEDGER);
  assert.equal(payload.via, "wallet");
});

test("a plain wallet without a Ledger is rejected", async () => {
  const { statusCode, payload } = await resolveLedgerRecipient("0x3333333333333333333333333333333333333333", { env, fetchImpl });
  assert.equal(statusCode, 404);
  assert.equal(payload.status, "not-a-ledger");
});

test("malformed input is rejected", async () => {
  assert.equal((await resolveLedgerRecipient("0x123", { env, fetchImpl })).statusCode, 400);
});
