export type UserLedgerRelayResult = {
  statusCode: number;
  payload: Record<string, unknown>;
};

export declare function relayUserLedgerSetup(options?: {
  body?: unknown;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}): Promise<UserLedgerRelayResult>;

export declare function relayNativeFaucetClaim(options?: {
  body?: unknown;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}): Promise<UserLedgerRelayResult>;

export declare function getMarketRegistrationAttestations(options?: {
  body?: unknown;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}): Promise<UserLedgerRelayResult>;

export declare function relayUserAction(options?: {
  body?: unknown;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}): Promise<UserLedgerRelayResult>;
