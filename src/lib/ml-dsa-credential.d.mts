export declare const ML_DSA_ALGORITHM: "ML-DSA-87";
export declare const ML_DSA_CONTEXT: "ARITHMOS_ACTION_V1";
export declare const ML_DSA_PUBLIC_KEY_BYTES: number;
export declare const ML_DSA_SECRET_KEY_BYTES: number;
export declare const ML_DSA_SIGNATURE_BYTES: number;
export declare const PASSWORD_MIN_LENGTH: 8;

export type EncryptedCredential = {
  version: 1 | 2;
  algorithm: "ML-DSA-87";
  kdf: { name: "scrypt"; N: number; r: number; p: number; salt: string };
  encryption: { name: "AES-GCM"; iv: string };
  publicKey: string;
  publicKeyHash: `0x${string}`;
  ciphertext: string;
};

export declare function createEncryptedCredential(password: string): Promise<EncryptedCredential>;
export declare function unlockCredential(
  password: string,
  credential: EncryptedCredential,
): Promise<{ publicKey: Uint8Array; publicKeyHash: `0x${string}`; secretKey: Uint8Array }>;
export declare function signActionHash(
  password: string,
  credential: EncryptedCredential,
  actionHash: `0x${string}`,
): Promise<`0x${string}`>;
export declare function verifyActionHashSignature(
  publicKey: string | Uint8Array,
  signature: string | Uint8Array,
  actionHash: `0x${string}`,
): boolean;
export declare function actionProofHash(publicKey: Uint8Array, signature: Uint8Array): `0x${string}`;
export declare function decodePublicKey(credential: EncryptedCredential): Uint8Array;
export declare const BACKUP_FILE_HEADER: "ARITHM-LEDGER-1";
export declare const BACKUP_TEXT_PREFIX: "arithm1:";
export declare const BACKUP_FILE_EXTENSION: ".arithm";
export declare function verifyCredentialPassword(password: string, credential: EncryptedCredential): Promise<`0x${string}`>;
export declare function encodeCredentialBackup(
  credential: EncryptedCredential,
  account: string,
  createdAt?: Date,
): { fileName: string; fileText: string; text: string };
export declare function decodeCredentialBackup(input: string): {
  account: `0x${string}`;
  createdAt: string;
  credential: EncryptedCredential;
};
