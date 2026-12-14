// Status page data: service health for the public status page.

import { rpcRequest } from "./rpc-client.mjs";
import { chainById } from "./system-b-chains.mjs";
import { getChainsOverview } from "./system-b-api.mjs";
import { sourceRpc } from "./system-b-markets.mjs";
import { listIncidents } from "./status-incidents.mjs";

const DEFAULT_ARITHMOS_RPC_URL = "https://rpc.arithmos.fun";
const RELAY_OVERHEAD_SECONDS = 20;

const cache = new Map();
async function cached(key, ttlMs, load) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value;
  if (hit?.pending) return hit.pending;
  const pending = load().then((value) => {
    cache.set(key, { at: Date.now(), value });
    return value;
  }).catch((error) => {
    cache.delete(key);
    throw error;
  });
  cache.set(key, { ...(hit ?? {}), pending });
  return pending;
}

function serviceBase(value) {
  try {
    const url = new URL(value || "");
    return ["https:", "http:"].includes(url.protocol) ? url.toString().replace(/\/$/, "") : null;
  } catch {
    return null;
  }
}

async function getJson(fetchImpl, url, timeoutMs = 6_000) {
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs), cache: "no-store" });
  const body = await response.json().catch(() => null);
  return { ok: response.ok, status: response.status, body };
}

/** Formats wei as a short decimal amount. */
export function formatNative(wei, decimals = 18) {
  try {
    const value = BigInt(wei);
    const unit = 10n ** BigInt(decimals);
    const whole = value / unit;
    const fraction = (value % unit).toString().padStart(decimals, "0").slice(0, 6).replace(/0+$/, "");
    if (value > 0n && whole === 0n && !fraction) return "<0.000001";
    return fraction ? `${whole}.${fraction}` : whole.toString();
  } catch {
    return null;
  }
}

function humanDuration(seconds) {
  if (!Number.isFinite(seconds)) return null;
  if (seconds < 60) return `~${Math.max(5, Math.round(seconds / 5) * 5)} sec`;
  return `~${Math.round(seconds / 60)} min`;
}

async function arithmosHead(env, fetchImpl) {
  const url = env.ARITHMOS_RPC_URL || DEFAULT_ARITHMOS_RPC_URL;
  const block = await rpcRequest(fetchImpl, url, "eth_getBlockByNumber", ["latest", false], { env, attempts: 2, timeoutMs: 6_000 });
  return { number: Number(BigInt(block.number)), timestamp: Number(BigInt(block.timestamp)) };
}

/** Latest block and the average block time over the last 50 blocks of a source chain. */
async function chainHead(env, fetchImpl, chainId) {
  const latest = Number(BigInt(await sourceRpc(fetchImpl, env, chainId, "eth_blockNumber", [])));
  const blockTime = await cached(`blocktime:${chainId}`, 10 * 60_000, async () => {
    const [head, past] = await Promise.all([latest, latest - 50].map((number) =>
      sourceRpc(fetchImpl, env, chainId, "eth_getBlockByNumber", [`0x${number.toString(16)}`, false])));
    return Math.max(0.1, (Number(BigInt(head.timestamp)) - Number(BigInt(past.timestamp))) / 50);
  }).catch(() => null);
  return { latest, blockTime };
}

async function collect({ env, fetchImpl }) {
  const relayerUrl = serviceBase(env.ARITHMOS_MARKET_RELAYER_URL);
  const activatorUrl = serviceBase(env.ARITHMOS_ACTIVATOR_URL);
  const [relayer, activator, arithmos, overview] = await Promise.all([
    relayerUrl ? getJson(fetchImpl, `${relayerUrl}/healthz`).catch(() => null) : null,
    activatorUrl ? getJson(fetchImpl, `${activatorUrl}/healthz`).catch(() => null) : null,
    arithmosHead(env, fetchImpl).catch(() => null),
    getChainsOverview({ env, fetchImpl }).then((result) => result.payload).catch(() => null),
  ]);
  const active = overview?.active ?? [];
  const heads = await Promise.all(active.map((chain) => chainHead(env, fetchImpl, chain.chainId).catch(() => null)));
  return { relayer, activator, arithmos, overview, active, heads, now: Date.now() };
}

const worst = (states) => (states.includes("outage") ? "outage" : states.includes("degraded") ? "degraded" : "operational");

function build(raw) {
  const { relayer, activator, arithmos, active, heads, now } = raw;
  const health = relayer?.body ?? null;
  const components = [];

  components.push({ key: "web", name: "Web app and API", status: "operational", detail: "Serving requests." });

  const arithmosAge = arithmos ? Math.max(0, Math.round(now / 1000 - arithmos.timestamp)) : null;
  components.push({
    key: "arithmos",
    name: "Arithmos Network",
    status: !arithmos ? "outage" : arithmosAge > 300 ? "outage" : arithmosAge > 60 ? "degraded" : "operational",
    detail: arithmos ? `Block ${arithmos.number.toLocaleString("en-US")} · ${arithmosAge} s ago` : "The Arithmos RPC is not responding.",
  });

  const cycleAge = health?.lastCycleAt ? Math.round((now - Date.parse(health.lastCycleAt)) / 1000) : null;
  components.push({
    key: "relayer",
    name: "Relayer",
    status: !health ? "outage" : health.status !== "ok" ? "degraded" : cycleAge === null || cycleAge > 120 ? "degraded" : "operational",
    detail: !health ? "The relayer is not reachable." : cycleAge === null ? "Starting up." : `Last run ${cycleAge} s ago.`,
  });

  const attestors = Array.isArray(health?.attestors) ? health.attestors : [];
  const attestorsUp = attestors.filter((item) => item.ok).length;
  components.push({
    key: "attestors",
    name: "Attestors",
    status: !attestors.length ? (health ? "degraded" : "outage") : attestorsUp >= 3 ? "operational" : attestorsUp >= 2 ? "degraded" : "outage",
    detail: attestors.length ? `${attestorsUp} of ${attestors.length} online · 2 required to approve.` : "Attestor status is unavailable.",
  });

  components.push({
    key: "activator",
    name: "Chain activation",
    status: activator?.ok && activator.body?.status === "ok" ? "operational" : "outage",
    detail: activator?.ok ? "New chains can be activated." : "Chain activation is unavailable right now.",
  });

  components.push({
    key: "ledger",
    name: "Ledger actions",
    status: health?.userActionsEnabled ? "operational" : "degraded",
    detail: health?.userActionsEnabled ? "Unshield, Ledger transfers and backing exits are available." : "Ledger actions are paused.",
  });

  const chains = active.map((chain, index) => {
    const lane = health?.lanes?.[chain.chainId] ?? health?.lanes?.[String(chain.chainId)] ?? null;
    const head = heads[index];
    const confirmations = lane?.confirmations ?? chainById(chain.chainId)?.confirmations ?? 12;
    const safeBlock = head ? head.latest - confirmations + 1 : null;
    const behind = lane?.nextBlock && safeBlock !== null ? Math.max(0, safeBlock - (lane.nextBlock - 1)) : null;
    const failingLong = lane?.failingSince && now - Date.parse(lane.failingSince) > 5 * 60_000;
    const status = !lane || !head ? "degraded" : failingLong ? "outage" : lane.error || (behind ?? 0) > 500 ? "degraded" : "operational";
    const estimate = head?.blockTime ? humanDuration(confirmations * head.blockTime + RELAY_OVERHEAD_SECONDS) : null;
    const item = {
      chainId: chain.chainId,
      name: chain.name,
      native: chain.native.symbol,
      status,
      rpc: head ? "operational" : "outage",
      blocksBehind: behind,
      queuedEvents: lane?.queued ?? null,
      confirmations,
      shieldEstimate: estimate,
      shield: health?.marketDepositsEnabled && status !== "outage" ? "active" : "paused",
      registration: health?.marketRegistrationEnabled && status !== "outage" ? "active" : "paused",
    };
    return item;
  });

  const overall = worst([...components.map((item) => item.status), ...chains.map((item) => (item.status === "outage" ? "degraded" : item.status))]);
  return { overall, components, chains, checkedAt: new Date(now).toISOString() };
}

export async function getPublicStatus({ env = process.env, fetchImpl = fetch } = {}) {
  const status = await cached("public", 15_000, async () => build(await collect({ env, fetchImpl })));
  const incidents = await listIncidents({ env }).catch(() => ({ available: false, items: [] }));
  return { statusCode: 200, payload: { ...status, incidents: incidents.items, incidentsAvailable: incidents.available } };
}
