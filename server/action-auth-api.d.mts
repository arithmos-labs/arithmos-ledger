export type ActionAuthorizationApiResult = {
  statusCode: number;
  payload: Record<string, unknown>;
};

export declare function requestActionAuthorization(options?: {
  body?: unknown;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}): Promise<ActionAuthorizationApiResult>;
