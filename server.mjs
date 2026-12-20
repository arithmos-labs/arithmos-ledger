import { createReadStream, existsSync } from "node:fs";
import { access, stat } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { lookupPonsMarket } from "./server/market-api.mjs";
import {
  getActivationQuote,
  getActiveChainVaults,
  getActivationStatus,
  getChainsOverview,
  getMarketCandidate,
  getRelayFeeQuote,
  getReturnReleaseProof,
  submitRelayTransaction,
  lookupTokenAcrossChains,
  requestChainActivation,
} from "./server/system-b-api.mjs";
import { getMarketDirectory } from "./server/market-directory-api.mjs";
import {
  readBackingPositionsFromDb,
  readMarketDirectoryFromDb,
  saveBackingPositionsToDb,
  startMarketDbBackgroundSync,
  upsertMarketDirectoryItems,
} from "./server/market-db-cache.mjs";
import { getMarketPortfolio } from "./server/market-portfolio-api.mjs";
import { resolveLedgerRecipient } from "./server/ledger-recipient-api.mjs";
import { getPublicStatus } from "./server/status-api.mjs";
import { getMarketReadiness } from "./server/market-readiness-api.mjs";
import { getMarketDepositStatus } from "./server/market-deposit-status-api.mjs";
import { getMarketBackingPositions } from "./server/market-backing-positions-api.mjs";
import { getMarketFeeClaimStatus } from "./server/market-fee-claim-status-api.mjs";
import { getMarketUserActionStatus } from "./server/market-user-action-status-api.mjs";
import { proxyArithmosRpc, proxyRobinhoodRpc, proxySourceChainRpc } from "./server/rpc-proxy-api.mjs";
import { loadLegacyWrappers, withoutHiddenMarkets } from "./server/hidden-markets.mjs";
import { requestActionAuthorization } from "./server/action-auth-api.mjs";
import {
  getMarketRegistrationAttestations,
  relayNativeFaucetClaim,
  relayUserAction,
  relayUserLedgerSetup,
} from "./server/user-ledger-api.mjs";

const packageRoot = path.dirname(fileURLToPath(import.meta.url));
const builtRoot = path.resolve(packageRoot, "dist/public");
const root = path.resolve(
  process.env.STATIC_ROOT ??
    (existsSync(path.join(builtRoot, "index.html")) ? builtRoot : path.join(packageRoot, "public")),
);
const rawPort = process.env.PORT ?? "8080";
const port = Number(rawPort);
const bridgeOnlyMode = process.env.ARITHMOS_MARKETS_BRIDGE_ONLY === "true";

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT must be a valid TCP port.");
}

const contentTypes = new Map([
  [".css", "text/css; charset=utf-8"],
  [".html", "text/html; charset=utf-8"],
  [".ico", "image/x-icon"],
  [".js", "text/javascript; charset=utf-8"],
  [".jpg", "image/jpeg"],
  [".json", "application/json; charset=utf-8"],
  [".mp4", "video/mp4"],
  [".png", "image/png"],
  [".svg", "image/svg+xml"],
  [".txt", "text/plain; charset=utf-8"],
  [".vtt", "text/vtt; charset=utf-8"],
  [".webp", "image/webp"],
  [".woff2", "font/woff2"],
]);

function sendJson(res, status, value, headers = {}) {
  res.writeHead(status, {
    "cache-control": "no-store",
    "content-type": "application/json; charset=utf-8",
    "x-content-type-options": "nosniff",
    ...headers,
  });
  res.end(JSON.stringify(value));
}

async function fileExists(filePath) {
  try {
    await access(filePath);
    return (await stat(filePath)).isFile();
  } catch {
    return false;
  }
}

const cspReportsSeen = new Set();
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob: https:",
  "connect-src 'self' https://*.arithmos.fun https://*.walletconnect.com https://*.walletconnect.org wss://*.walletconnect.com wss://*.walletconnect.org https://*.web3modal.org https://*.web3modal.com https://*.reown.com",
  "frame-src https://verify.walletconnect.com https://verify.walletconnect.org https://secure.walletconnect.com https://secure.walletconnect.org",
  "media-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "report-uri /market-api/csp-report",
].join("; ");

async function readJson(req, res, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) {
      sendJson(res, 413, { status: "invalid", error: "Request body is too large." });
      return undefined;
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    sendJson(res, 400, { status: "invalid", error: "Request body must be valid JSON." });
    return undefined;
  }
}

// Transaction reports: at most 30 per minute per client, so the endpoint cannot be used to flood
// the relayer with receipt lookups.
const relaySubmitWindows = new Map();
function relaySubmitAllowed(req) {
  const ip = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0].trim();
  const now = Date.now();
  const entry = relaySubmitWindows.get(ip);
  if (!entry || now - entry.start > 60_000) {
    if (relaySubmitWindows.size > 10_000) relaySubmitWindows.clear();
    relaySubmitWindows.set(ip, { start: now, count: 1 });
    return true;
  }
  entry.count += 1;
  return entry.count <= 30;
}

// System B (multi-chain) endpoints.
async function handleSystemB(req, res, pathname) {
  const url = new URL(req.url ?? "/", "http://localhost");
  const query = url.searchParams;
  try {
    const rpcMatch = pathname.match(/^\/market-api\/v2\/rpc\/(\d{1,10})$/);
    if (rpcMatch) {
      if (req.method !== "POST") return sendJson(res, 405, { error: "Use POST with a JSON-RPC body." });
      const body = await readJson(req, res, 64 * 1024);
      if (body === undefined) return;
      const result = await proxySourceChainRpc(rpcMatch[1], { body, headers: req.headers, remoteAddress: req.socket.remoteAddress });
      return sendJson(res, result.statusCode, result.payload);
    }
    if (req.method === "GET") {
      let result;
      if (pathname === "/market-api/v2/chains") result = await getChainsOverview({ fresh: query.get("fresh") === "1" });
      else if (pathname === "/market-api/v2/token-lookup") result = await lookupTokenAcrossChains(query.get("address"));
      else if (pathname === "/market-api/v2/factory/candidate") result = await getMarketCandidate(Number(query.get("chainId")), query.get("address"), { lookupPons: lookupPonsMarket });
      else if (pathname === "/market-api/v2/relay-fee") result = await getRelayFeeQuote(query.get("chainId"));
      else if (pathname === "/market-api/v2/activation/quote") result = await getActivationQuote(query.get("chainId"));
      else if (pathname === "/market-api/v2/activation/status") result = await getActivationStatus({ chainId: query.get("chainId"), paymentTxHash: query.get("paymentTxHash") });
      if (result) return sendJson(res, result.statusCode, result.payload);
    }
    if (req.method === "POST") {
      if (!req.headers["content-type"]?.toLowerCase().startsWith("application/json")) {
        return sendJson(res, 415, { status: "invalid", error: "Content-Type must be application/json." });
      }
      const body = await readJson(req, res, 16 * 1024);
      if (body === undefined) return;
      let result;
      if (pathname === "/market-api/v2/return-release-proof") result = await getReturnReleaseProof(body);
      else if (pathname === "/market-api/v2/activation/request") result = await requestChainActivation(body);
      else if (pathname === "/market-api/v2/market-registration-attestations") result = await getMarketRegistrationAttestations({ body });
      else if (pathname === "/market-api/v2/user-ledger") result = await relayUserLedgerSetup({ body });
      else if (pathname === "/market-api/v2/user-action") result = await relayUserAction({ body });
      else if (pathname === "/market-api/v2/relay/submit") {
        result = relaySubmitAllowed(req)
          ? await submitRelayTransaction(body)
          : { statusCode: 429, payload: { status: "rate-limited", error: "Too many reports. Try again in a minute." } };
      }
      if (result) return sendJson(res, result.statusCode, result.payload);
    }
    sendJson(res, 404, { status: "not-found", error: "Unknown endpoint." });
  } catch {
    sendJson(res, 502, { status: "unavailable", error: "The request could not be completed. Try again in a moment." });
  }
}

const server = createServer(async (req, res) => {
  const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
  // The app lives at the root. Old /bridge links keep working by moving to /.
  if (bridgeOnlyMode && (req.method === "GET" || req.method === "HEAD") && (pathname === "/bridge" || pathname === "/bridge/")) {
    const search = new URL(req.url ?? "/", "http://localhost").search;
    res.writeHead(301, {
      "cache-control": "public, max-age=3600",
      location: `/${search}`,
    });
    res.end();
    return;
  }

  if (pathname.startsWith("/market-api/v2/")) {
    await handleSystemB(req, res, pathname);
    return;
  }

  if (pathname === "/market-api/rpc/arithmos" || pathname === "/market-api/rpc/robinhood") {
    if (req.method !== "POST") {
      sendJson(res, 405, { error: "Use POST with a JSON-RPC body." });
      return;
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 64 * 1024) {
        sendJson(res, 413, { error: "Request body is too large." });
        return;
      }
      chunks.push(chunk);
    }
    let body;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      sendJson(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Invalid JSON." } });
      return;
    }
    const proxy = pathname === "/market-api/rpc/robinhood" ? proxyRobinhoodRpc : proxyArithmosRpc;
    const result = await proxy({ body, headers: req.headers, remoteAddress: req.socket.remoteAddress });
    sendJson(res, result.statusCode, result.payload);
    return;
  }

  if (req.method === "POST" && [
    "/market-api/user-ledger",
    "/market-api/faucet/claim",
    "/market-api/market-registration-attestations",
    "/market-api/user-action",
    "/market-api/action-authorization",
  ].includes(pathname)) {
    try {
      if (!req.headers["content-type"]?.toLowerCase().startsWith("application/json")) {
        sendJson(res, 415, { status: "invalid", error: "Content-Type must be application/json." });
        return;
      }
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 16 * 1024) {
          sendJson(res, 413, { status: "invalid", error: "Request body is too large." });
          return;
        }
        chunks.push(chunk);
      }
      let body;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        sendJson(res, 400, { status: "invalid", error: "Request body must be valid JSON." });
        return;
      }
      const result = pathname === "/market-api/user-ledger"
        ? await relayUserLedgerSetup({ body })
        : pathname === "/market-api/faucet/claim"
          ? await relayNativeFaucetClaim({ body })
          : pathname === "/market-api/market-registration-attestations"
            ? await getMarketRegistrationAttestations({ body })
            : pathname === "/market-api/user-action"
              ? await relayUserAction({ body })
              : await requestActionAuthorization({ body });
      sendJson(res, result.statusCode, result.payload);
    } catch {
      sendJson(res, 400, { status: "invalid", error: "Unable to process transaction authorization." });
    }
    return;
  }

  if (pathname === "/market-api/csp-report") {
    // Content-Security-Policy is report-only for now: violations are logged
    // so the policy can be enforced once real traffic shows it breaks nothing.
    if (req.method !== "POST") return sendJson(res, 405, { error: "Use POST." });
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 16 * 1024) return sendJson(res, 413, { error: "Report is too large." });
      chunks.push(chunk);
    }
    try {
      const report = JSON.parse(Buffer.concat(chunks).toString("utf8"))?.["csp-report"] ?? {};
      const key = `${report["violated-directive"] ?? report["effective-directive"] ?? "?"} ${String(report["blocked-uri"] ?? "?").slice(0, 120)}`;
      if (!cspReportsSeen.has(key) && cspReportsSeen.size < 500) {
        cspReportsSeen.add(key);
        console.warn(`[csp-report-only] ${key}`);
      }
    } catch {}
    res.writeHead(204);
    res.end();
    return;
  }
  if (pathname === "/market-api/status") {
    if (req.method !== "GET") return sendJson(res, 405, { error: "Use GET." });
    const result = await getPublicStatus().catch(() => ({ statusCode: 503, payload: { overall: "outage", components: [], chains: [], incidents: [], error: "Status is unavailable right now." } }));
    return sendJson(res, result.statusCode, result.payload);
  }

  if (req.method !== "GET" && req.method !== "HEAD") {
    sendJson(res, 405, { error: "Method not allowed" });
    return;
  }

  if (pathname === "/healthz") {
    sendJson(res, 200, { status: "ok", service: "arithmos-markets" });
    return;
  }

  if (pathname === "/market-api/factory/lookup") {
    if (req.method !== "GET") {
      sendJson(res, 405, { status: "method-not-allowed", message: "Use GET for market lookup." });
      return;
    }
    const lookupUrl = new URL(req.url ?? "/", "http://localhost");
    const result = await lookupPonsMarket(lookupUrl.searchParams.get("address"));
    sendJson(res, result.statusCode, result.payload);
    return;
  }

  if (pathname === "/market-api/ledger-recipient") {
    if (req.method !== "GET") {
      sendJson(res, 405, { status: "method-not-allowed", message: "Use GET to look up a Ledger." });
      return;
    }
    const lookupUrl = new URL(req.url ?? "/", "http://localhost");
    const result = await resolveLedgerRecipient(lookupUrl.searchParams.get("address") ?? "");
    sendJson(res, result.statusCode, result.payload);
    return;
  }

  if (pathname === "/market-api/readiness") {
    if (req.method !== "GET") {
      sendJson(res, 405, { status: "method-not-allowed", message: "Use GET for readiness." });
      return;
    }
    const readinessUrl = new URL(req.url ?? "/", "http://localhost");
    sendJson(res, 200, await getMarketReadiness({ owner: readinessUrl.searchParams.get("owner") ?? "" }));
    return;
  }

  if (pathname === "/market-api/deposit-status") {
    if (req.method !== "GET") {
      sendJson(res, 405, { status: "method-not-allowed", message: "Use GET to check a deposit." });
      return;
    }
    const statusUrl = new URL(req.url ?? "/", "http://localhost");
    const result = await getMarketDepositStatus({
      transactionHash: statusUrl.searchParams.get("transactionHash") ?? undefined,
      owner: statusUrl.searchParams.get("owner") ?? undefined,
      sourceChainId: statusUrl.searchParams.get("chainId") ?? undefined,
    });
    sendJson(res, result.statusCode, result.payload);
    return;
  }

  if (pathname === "/market-api/backing-positions") {
    if (req.method !== "GET") {
      sendJson(res, 405, { status: "method-not-allowed", message: "Use GET for backing positions." });
      return;
    }
    const positionsUrl = new URL(req.url ?? "/", "http://localhost");
    const owner = positionsUrl.searchParams.get("owner") ?? undefined;
    const forceRefresh = positionsUrl.searchParams.get("refresh") === "1";
    if (owner && /^0x[a-fA-F0-9]{40}$/.test(owner) && !forceRefresh) {
      const cached = await readBackingPositionsFromDb(owner);
      if (cached) {
        if (cached.stale) {
          void getMarketBackingPositions({ owner }).then(fresh => {
            if (fresh.statusCode === 200) void saveBackingPositionsToDb(owner, fresh.payload);
          }).catch(() => {});
        }
        sendJson(res, cached.result.statusCode, cached.result.payload);
        return;
      }
    }
    const result = await getMarketBackingPositions({ owner });
    if (owner && result.statusCode === 200) {
      void saveBackingPositionsToDb(owner, result.payload);
    }
    sendJson(res, result.statusCode, result.payload);
    return;
  }

  if (pathname === "/market-api/fee-claim-status") {
    if (req.method !== "GET") {
      sendJson(res, 405, { status: "method-not-allowed", message: "Use GET for fee-claim status." });
      return;
    }
    const feeUrl = new URL(req.url ?? "/", "http://localhost");
    const result = await getMarketFeeClaimStatus({
      transactionHash: feeUrl.searchParams.get("transactionHash") ?? undefined,
      owner: feeUrl.searchParams.get("owner") ?? undefined,
      sourceChainId: feeUrl.searchParams.get("chainId") ?? undefined,
    });
    sendJson(res, result.statusCode, result.payload);
    return;
  }

  if (pathname === "/market-api/user-action-status") {
    if (req.method !== "GET") {
      sendJson(res, 405, { status: "method-not-allowed", message: "Use GET for UserVault action status." });
      return;
    }
    const actionUrl = new URL(req.url ?? "/", "http://localhost");
    const result = await getMarketUserActionStatus({
      transactionHash: actionUrl.searchParams.get("transactionHash") ?? undefined,
      owner: actionUrl.searchParams.get("owner") ?? undefined,
    });
    sendJson(res, result.statusCode, result.payload);
    return;
  }

  if (pathname === "/market-api/portfolio") {
    if (req.method !== "GET") {
      sendJson(res, 405, { status: "method-not-allowed", message: "Use GET for portfolio balances." });
      return;
    }
    const portfolioUrl = new URL(req.url ?? "/", "http://localhost");
    const result = await getMarketPortfolio({
      owner: portfolioUrl.searchParams.get("owner") ?? "",
      cursor: portfolioUrl.searchParams.get("cursor") ?? undefined,
      limit: portfolioUrl.searchParams.get("limit") ?? undefined,
      chainId: /^\d{1,10}$/.test(portfolioUrl.searchParams.get("chainId") ?? "") ? Number(portfolioUrl.searchParams.get("chainId")) : null,
      query: (portfolioUrl.searchParams.get("q") ?? "").trim().slice(0, 64),
      heldOnly: portfolioUrl.searchParams.get("held") === "1",
    });
    await loadLegacyWrappers();
    sendJson(res, result.statusCode, withoutHiddenMarkets(result.payload));
    return;
  }

  if (pathname === "/market-api/markets") {
    if (req.method !== "GET") {
      sendJson(res, 405, { status: "method-not-allowed", message: "Use GET for the market directory." });
      return;
    }
    const directoryUrl = new URL(req.url ?? "/", "http://localhost");
    const rawCursor = directoryUrl.searchParams.get("cursor");
    const rawLimit = directoryUrl.searchParams.get("limit");
    const forceRefresh = directoryUrl.searchParams.get("refresh") === "1";
    const parsedCursor = rawCursor === null || rawCursor === "" ? 0 : (/^\d+$/.test(rawCursor) ? Number(rawCursor) : null);
    const parsedLimit = rawLimit === null || rawLimit === "" ? 10 : (/^\d+$/.test(rawLimit) ? Number(rawLimit) : null);
    // System B filters: one source chain and/or a symbol, name or address search.
    const filterChainId = /^\d{1,10}$/.test(directoryUrl.searchParams.get("chainId") ?? "") ? Number(directoryUrl.searchParams.get("chainId")) : null;
    const filterQuery = (directoryUrl.searchParams.get("q") ?? "").trim().slice(0, 64);
    const filtered = Boolean(filterChainId || filterQuery);
    if (!forceRefresh && parsedCursor !== null && parsedLimit !== null && parsedLimit >= 1 && parsedLimit <= 10) {
      const chainOrder = (await getActiveChainVaults().catch(() => ({}))).order ?? [];
      const cached = await readMarketDirectoryFromDb({ cursor: parsedCursor, limit: parsedLimit, chainId: filterChainId, query: filterQuery, chainOrder });
      if (cached) {
        await loadLegacyWrappers();
        sendJson(res, cached.statusCode, withoutHiddenMarkets(cached.payload));
        return;
      }
    }
    const result = await getMarketDirectory({
      cursor: rawCursor ?? undefined,
      limit: rawLimit ?? undefined,
      chainId: filterChainId,
      query: filterQuery,
    });
    if (!filtered && result.statusCode === 200 && Array.isArray(result.payload?.items) && result.payload.items.length > 0 && parsedCursor === 0) {
      void upsertMarketDirectoryItems(result.payload.items);
    }
    await loadLegacyWrappers();
    sendJson(res, result.statusCode, withoutHiddenMarkets(result.payload));
    return;
  }

  let decodedPath;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    sendJson(res, 400, { error: "Invalid path" });
    return;
  }

  const requestedPath = path.resolve(root, `.${decodedPath}`);
  if (!requestedPath.startsWith(`${root}${path.sep}`) && requestedPath !== root) {
    sendJson(res, 400, { error: "Invalid path" });
    return;
  }

  const filePath = await fileExists(requestedPath)
    ? requestedPath
    : path.join(root, "index.html");
  if (!(await fileExists(filePath))) {
    sendJson(res, 503, { error: "Portal build is unavailable" });
    return;
  }

  const extension = path.extname(filePath).toLowerCase();
  const headers = {
    "cache-control": filePath.endsWith("index.html")
      ? "no-cache"
      : decodedPath.startsWith("/guide/")
        ? "public, max-age=86400"
        : "public, max-age=31536000, immutable",
    "content-type": contentTypes.get(extension) ?? "application/octet-stream",
    "referrer-policy": "strict-origin-when-cross-origin",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
  };
  if (filePath.endsWith("index.html")) headers["content-security-policy-report-only"] = CONTENT_SECURITY_POLICY;

  if (extension === ".mp4") {
    const { size } = await stat(filePath);
    headers["accept-ranges"] = "bytes";
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
    if (range && (range[1] || range[2])) {
      let start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
      let end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
      if (start >= size || start > end) {
        res.writeHead(416, { ...headers, "content-range": `bytes */${size}` });
        res.end();
        return;
      }
      res.writeHead(206, { ...headers, "content-range": `bytes ${start}-${end}/${size}`, "content-length": end - start + 1 });
      if (req.method === "HEAD") {
        res.end();
        return;
      }
      createReadStream(filePath, { start, end }).pipe(res);
      return;
    }
    headers["content-length"] = size;
  }

  res.writeHead(200, headers);

  if (req.method === "HEAD") {
    res.end();
    return;
  }
  createReadStream(filePath).pipe(res);
});

const marketDbSync = startMarketDbBackgroundSync(
  () => getMarketDirectory({ cursor: "0", limit: "500", maxLimit: 500 }),
);

server.listen(port, "0.0.0.0", () => {
  process.stdout.write(`Arithmos portal listening on port ${port}.\n`);
});

const shutdown = () => {
  marketDbSync.stop();
  server.close(() => process.exit(0));
};
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
