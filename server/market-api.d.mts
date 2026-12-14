export function lookupPonsMarket(
  address: string | null | undefined,
  options?: { fetchImpl?: typeof fetch; env?: NodeJS.ProcessEnv },
): Promise<{ statusCode: number; payload: Record<string, unknown> }>;
