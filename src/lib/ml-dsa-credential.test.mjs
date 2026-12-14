import assert from "node:assert/strict";
import test from "node:test";
import {
  CryptoBytes,
  CryptoPublicKeyBytes,
  CryptoSecretKeyBytes,
  cryptoSignVerify,
} from "@theqrl/mldsa87";
import {
  ML_DSA_CONTEXT,
  actionProofHash,
  createEncryptedCredential,
  decodePublicKey,
  signActionHash,
  unlockCredential,
  verifyActionHashSignature,
} from "./ml-dsa-credential.mjs";

const actionHash = `0x${"11".repeat(32)}`;

test("password-encrypted ML-DSA credential signs only the exact action hash", async () => {
  const password = "S3cure pass!";
  const credential = await createEncryptedCredential(password);

  assert.equal(credential.algorithm, "ML-DSA-87");
  assert.equal(credential.kdf.name, "scrypt");
  assert.equal(credential.kdf.N, 2 ** 15);
  assert.equal(credential.publicKeyHash.length, 66);
  assert.equal(JSON.stringify(credential).includes(password), false);
  assert.equal(Object.hasOwn(credential, "secretKey"), false);
  assert.equal(decodePublicKey(credential).length, CryptoPublicKeyBytes);

  const signature = await signActionHash(password, credential, actionHash);
  const signatureBytes = Uint8Array.from(
    signature.slice(2).match(/.{2}/g),
    byte => Number.parseInt(byte, 16),
  );
  assert.equal(signatureBytes.length, CryptoBytes);
  assert.equal(verifyActionHashSignature(credential.publicKey, signature, actionHash), true);
  assert.equal(
    verifyActionHashSignature(credential.publicKey, signature, `0x${"22".repeat(32)}`),
    false,
  );

  const unlocked = await unlockCredential(password, credential);
  assert.equal(unlocked.secretKey.length, CryptoSecretKeyBytes);
  assert.equal(
    cryptoSignVerify(
      signatureBytes,
      Uint8Array.from(actionHash.slice(2).match(/.{2}/g), byte => Number.parseInt(byte, 16)),
      unlocked.publicKey,
      new TextEncoder().encode(ML_DSA_CONTEXT),
    ),
    true,
  );
  unlocked.secretKey.fill(0);

  const proofHash = actionProofHash(decodePublicKey(credential), signatureBytes);
  assert.match(proofHash, /^0x[0-9a-f]{64}$/);
});

test("credential requires eight characters and rejects a wrong password", async () => {
  await assert.rejects(
    createEncryptedCredential("short"),
    /at least 8 characters/,
  );
  const credential = await createEncryptedCredential("long-enough-password");
  await assert.rejects(
    unlockCredential("incorrect-password", credential),
    /Incorrect password or damaged credential/,
  );
});

test("new credentials store the 32-byte seed and still sign verifiable proofs", async () => {
  const { createEncryptedCredential: create, signActionHash: sign, verifyActionHashSignature: verify } = await import("./ml-dsa-credential.mjs");
  const credential = await create("seed password 1");
  assert.equal(credential.version, 2);
  // 32-byte seed + 16-byte AES-GCM tag, base64-encoded.
  assert.equal(Buffer.from(credential.ciphertext, "base64").length, 48);
  const signature = await sign("seed password 1", credential, actionHash);
  assert.equal(verify(credential.publicKey, signature, actionHash), true);
  await assert.rejects(sign("wrong password!", credential, actionHash), /Incorrect password/);
});

test("version 1 credentials (expanded key) keep working", async () => {
  const { cryptoSignKeypair } = await import("@theqrl/mldsa87");
  const { keccak_256 } = await import("@noble/hashes/sha3.js");
  const { scryptAsync } = await import("@noble/hashes/scrypt.js");
  // Build a v1 credential exactly as the previous release did.
  const password = "legacy password";
  const publicKey = new Uint8Array(CryptoPublicKeyBytes);
  const secretKey = new Uint8Array(CryptoSecretKeyBytes);
  cryptoSignKeypair(null, publicKey, secretKey);
  const publicKeyHash = `0x${Buffer.from(keccak_256(publicKey)).toString("hex")}`;
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const derived = await scryptAsync(new TextEncoder().encode(password), salt, { N: 2 ** 15, r: 8, p: 1, dkLen: 32, maxmem: 64 * 1024 * 1024 });
  const aesKey = await crypto.subtle.importKey("raw", derived, { name: "AES-GCM" }, false, ["encrypt"]);
  const aad = new Uint8Array([...new TextEncoder().encode("Arithmos ML-DSA-87 credential v1"), ...Buffer.from(publicKeyHash.slice(2), "hex")]);
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad, tagLength: 128 }, aesKey, secretKey));
  const legacy = {
    version: 1,
    algorithm: "ML-DSA-87",
    kdf: { name: "scrypt", N: 2 ** 15, r: 8, p: 1, salt: Buffer.from(salt).toString("base64") },
    encryption: { name: "AES-GCM", iv: Buffer.from(iv).toString("base64") },
    publicKey: Buffer.from(publicKey).toString("base64"),
    publicKeyHash,
    ciphertext: Buffer.from(ciphertext).toString("base64"),
  };
  const signature = await signActionHash(password, legacy, actionHash);
  assert.equal(verifyActionHashSignature(legacy.publicKey, signature, actionHash), true);
});

test(".arithm backups round-trip as a file or pasted text, and reject damage", async () => {
  const {
    encodeCredentialBackup,
    decodeCredentialBackup,
    verifyCredentialPassword,
  } = await import("./ml-dsa-credential.mjs");
  const account = "0x6969f2DeB392BF2670F12CB5F63e62A41F2aa44D";
  const credential = await createEncryptedCredential("backup password");
  const backup = encodeCredentialBackup(credential, account, new Date("2026-12-14T00:00:00Z"));
  assert.equal(backup.fileName, "arithmos-ledger-0x6969a44d.arithm");
  assert.ok(backup.fileText.startsWith("ARITHM-LEDGER-1\n"));
  assert.ok(backup.text.startsWith("arithm1:"));
  assert.equal(backup.fileText.includes("backup password"), false);

  for (const input of [backup.fileText, backup.text, `  ${backup.text.slice(0, 40)}\n${backup.text.slice(40)}  `]) {
    const decoded = decodeCredentialBackup(input);
    assert.equal(decoded.account, account.toLowerCase());
    assert.deepEqual(decoded.credential, credential);
  }
  assert.equal(await verifyCredentialPassword("backup password", decodeCredentialBackup(backup.text).credential), credential.publicKeyHash);
  await assert.rejects(verifyCredentialPassword("not the password", credential), /Incorrect password/);

  assert.throws(() => decodeCredentialBackup('{"version":1}'), /not an Arithmos Ledger backup/);
  assert.throws(() => decodeCredentialBackup(backup.text.slice(0, 60)), /incomplete or damaged/);
  assert.throws(() => decodeCredentialBackup(`${backup.text.slice(0, -8)}AAAAAAAA`), /incomplete or damaged|not a valid/);
});
