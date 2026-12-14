import assert from "node:assert/strict";
import test from "node:test";
import { userLedgerSetupErrorMessage } from "./user-ledger-error.mjs";

test("explains a wallet signature rejection without implying a transaction was sent", () => {
  assert.equal(
    userLedgerSetupErrorMessage({ code: 4001, message: "User rejected the request." }),
    "The wallet signature was rejected. No Ledger transaction was submitted.",
  );
});

test("preserves ordinary application errors", () => {
  assert.equal(
    userLedgerSetupErrorMessage(new Error("Incorrect password or damaged credential.")),
    "Incorrect password or damaged credential.",
  );
});

test("extracts a readable message from a plain wallet RPC error", () => {
  assert.equal(
    userLedgerSetupErrorMessage({ code: -32603, data: { originalError: { message: "Unsupported typed-data request." } } }),
    "Wallet request failed: Unsupported typed-data request. No Ledger transaction was submitted.",
  );
});

test("uses the provider's short message when available", () => {
  assert.equal(
    userLedgerSetupErrorMessage({ shortMessage: "Wallet request was denied." }),
    "Wallet request failed: Wallet request was denied. No Ledger transaction was submitted.",
  );
});

test("keeps a fallback only for values without a usable message", () => {
  assert.equal(
    userLedgerSetupErrorMessage(null),
    "Ledger setup failed. No confirmation was received.",
  );
});
