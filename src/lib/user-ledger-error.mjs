const FALLBACK_MESSAGE = "Ledger setup failed. No confirmation was received.";
const MAX_ERROR_MESSAGE_LENGTH = 300;

function firstMessage(...values) {
  return values.find(value => typeof value === "string" && value.trim())?.trim();
}

function nestedMessage(value) {
  if (!value || typeof value !== "object") return undefined;
  const record = value;
  const data = record.data && typeof record.data === "object" ? record.data : {};
  const cause = record.cause && typeof record.cause === "object" ? record.cause : {};
  const originalError = data.originalError && typeof data.originalError === "object"
    ? data.originalError
    : {};

  return firstMessage(
    record.shortMessage,
    record.message,
    record.reason,
    data.message,
    originalError.message,
    cause.shortMessage,
    cause.message,
    cause.reason,
  );
}

/**
 * Wallet providers may reject with plain RPC objects instead of Error instances.
 * @param {unknown} error
 * @returns {string}
 */
export function userLedgerSetupErrorMessage(error) {
  const record = error && typeof error === "object" ? error : null;
  const code = record?.code;
  if (code === 4001 || code === "4001" || code === "ACTION_REJECTED") {
    return "The wallet signature was rejected. No Ledger transaction was submitted.";
  }

  if (error instanceof Error && error.message.trim()) return error.message;
  if (typeof error === "string" && error.trim()) return error.trim().slice(0, MAX_ERROR_MESSAGE_LENGTH);

  const message = nestedMessage(error);
  if (message) {
    const safeMessage = message.slice(0, MAX_ERROR_MESSAGE_LENGTH);
    const punctuation = /[.!?]$/.test(safeMessage) ? " " : ". ";
    return `Wallet request failed: ${safeMessage}${punctuation}No Ledger transaction was submitted.`;
  }
  if (code !== undefined && code !== null) {
    return `Wallet request failed with code ${String(code).slice(0, 40)}. No Ledger transaction was submitted.`;
  }
  return FALLBACK_MESSAGE;
}
