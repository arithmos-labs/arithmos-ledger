import pg from "pg";

const { Pool } = pg;

const DEFAULT_SYNC_INTERVAL_MS = 20_000;
const BACKING_CACHE_TTL_MS = 15_000;
const BACKING_CACHE_STALE_MS = 5_000;

let pool = null;
let schemaPromise = null;
let syncTimer = null;
let syncInFlight = null;

function isDatabaseConfigured(env = process.env) {
  return typeof env.DATABASE_URL === "string" && env.DATABASE_URL.trim().length > 0;
}

export function getMarketDbPool(env = process.env) {
  if (!isDatabaseConfigured(env)) return null;
  if (!pool) {
    pool = new Pool({
      connectionString: env.DATABASE_URL,
      max: 6,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
    });
    pool.on("error", err => {
      console.error("[market-db-cache] Pool error:", err?.message || err);
    });
  }
  return pool;
}

export async function ensureMarketDbSchema(env = process.env) {
  const db = getMarketDbPool(env);
  if (!db) return false;
  if (!schemaPromise) {
    schemaPromise = (async () => {
      await db.query(`
        CREATE TABLE IF NOT EXISTS market_directory_cache (
          market_id TEXT PRIMARY KEY,
          source_token TEXT NOT NULL,
          market_token TEXT NOT NULL,
          name TEXT NOT NULL,
          symbol TEXT NOT NULL,
          decimals INTEGER NOT NULL,
          price_usd DOUBLE PRECISION,
          price_source TEXT,
          image_url TEXT,
          listing_url TEXT,
          total_backing TEXT NOT NULL DEFAULT '0',
          verified BOOLEAN NOT NULL DEFAULT FALSE,
          verification_reason TEXT,
          sort_order INTEGER NOT NULL DEFAULT 0,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);
      // Source classification and decimal-wrapper details for Robinhood allowlist markets (added later).
      await db.query(`
        ALTER TABLE market_directory_cache
          ADD COLUMN IF NOT EXISTS source_kind TEXT,
          ADD COLUMN IF NOT EXISTS source_label TEXT,
          ADD COLUMN IF NOT EXISTS wrapper JSONB;
      `);
      // System B: rows belong to one market-token factory (old-system rows are never served
      // once the factory changes) and carry their source chain.
      await db.query(`
        ALTER TABLE market_directory_cache
          ADD COLUMN IF NOT EXISTS factory TEXT,
          ADD COLUMN IF NOT EXISTS source_chain_id INTEGER,
          ADD COLUMN IF NOT EXISTS source_chain_name TEXT,
          ADD COLUMN IF NOT EXISTS native BOOLEAN,
          ADD COLUMN IF NOT EXISTS label JSONB;
      `);
      await db.query(`
        CREATE TABLE IF NOT EXISTS market_sync_meta (
          key TEXT PRIMARY KEY,
          value JSONB NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);
      await db.query(`
        CREATE TABLE IF NOT EXISTS backing_positions_cache (
          owner TEXT NOT NULL,
          position_id TEXT NOT NULL,
          market_id TEXT NOT NULL,
          market_token TEXT NOT NULL,
          user_vault TEXT NOT NULL,
          amount TEXT NOT NULL,
          unlock_at TEXT NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (owner, position_id)
        );
      `);
      await db.query(`
        CREATE TABLE IF NOT EXISTS backing_positions_sync (
          owner TEXT PRIMARY KEY,
          status TEXT NOT NULL,
          message TEXT NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);
      return true;
    })().catch(err => {
      schemaPromise = null;
      console.error("[market-db-cache] Schema init failed:", err?.message || err);
      return false;
    });
  }
  return schemaPromise;
}

const currentFactory = (env) => String(env.ARITHMOS_MARKET_TOKEN_FACTORY_ADDRESS || "").toLowerCase() || null;

export async function upsertMarketDirectoryItems(items, env = process.env) {
  const ready = await ensureMarketDbSchema(env);
  if (!ready) return false;
  const db = getMarketDbPool(env);
  if (!db) return false;

  const client = await db.connect();
  try {
    await client.query("BEGIN");
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      await client.query(
        `
        INSERT INTO market_directory_cache (
          market_id, source_token, market_token, name, symbol, decimals,
          price_usd, price_source, image_url, listing_url, total_backing,
          verified, verification_reason, sort_order, source_kind, source_label, wrapper,
          factory, source_chain_id, source_chain_name, native, label, updated_at
        )
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::jsonb,$18,$19,$20,$21,$22::jsonb,NOW())
        ON CONFLICT (market_id) DO UPDATE SET
          source_token = EXCLUDED.source_token,
          market_token = EXCLUDED.market_token,
          name = EXCLUDED.name,
          symbol = EXCLUDED.symbol,
          decimals = EXCLUDED.decimals,
          price_usd = COALESCE(EXCLUDED.price_usd, market_directory_cache.price_usd),
          price_source = COALESCE(EXCLUDED.price_source, market_directory_cache.price_source),
          image_url = COALESCE(EXCLUDED.image_url, market_directory_cache.image_url),
          listing_url = COALESCE(EXCLUDED.listing_url, market_directory_cache.listing_url),
          total_backing = EXCLUDED.total_backing,
          verified = EXCLUDED.verified,
          verification_reason = EXCLUDED.verification_reason,
          sort_order = EXCLUDED.sort_order,
          source_kind = COALESCE(EXCLUDED.source_kind, market_directory_cache.source_kind),
          source_label = COALESCE(EXCLUDED.source_label, market_directory_cache.source_label),
          wrapper = COALESCE(EXCLUDED.wrapper, market_directory_cache.wrapper),
          factory = EXCLUDED.factory,
          source_chain_id = EXCLUDED.source_chain_id,
          source_chain_name = EXCLUDED.source_chain_name,
          native = EXCLUDED.native,
          label = EXCLUDED.label,
          updated_at = NOW()
        `,
        [
          item.marketId,
          item.sourceToken,
          item.marketToken,
          item.name,
          item.symbol,
          Number(item.decimals ?? 18),
          typeof item.priceUsd === "number" && Number.isFinite(item.priceUsd) ? item.priceUsd : null,
          item.priceSource ?? null,
          item.imageUrl ?? null,
          item.listingUrl ?? null,
          String(item.totalBacking ?? "0"),
          Boolean(item.verified),
          item.verificationReason ?? null,
          i,
          item.sourceKind ?? null,
          item.sourceLabel ?? null,
          item.wrapper ? JSON.stringify(item.wrapper) : null,
          currentFactory(env),
          Number.isSafeInteger(item.sourceChainId) ? item.sourceChainId : null,
          item.sourceChainName ?? null,
          typeof item.native === "boolean" ? item.native : null,
          item.label ? JSON.stringify(item.label) : null,
        ],
      );
    }
    await client.query(
      `
      INSERT INTO market_sync_meta (key, value, updated_at)
      VALUES ('markets_last_sync', $1::jsonb, NOW())
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
      `,
      [JSON.stringify({ totalCount: items.length, syncedAt: new Date().toISOString() })],
    );
    await client.query("COMMIT");
    return true;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("[market-db-cache] Failed to upsert markets:", err?.message || err);
    return false;
  } finally {
    client.release();
  }
}

export async function readMarketDirectoryFromDb({ page = 1, cursor = null, limit = 10, chainId = null, query = "", chainOrder = [], env = process.env } = {}) {
  const ready = await ensureMarketDbSchema(env);
  if (!ready) return null;
  const db = getMarketDbPool(env);
  if (!db) return null;

  try {
    const metaResult = await db.query(
      `SELECT value, updated_at FROM market_sync_meta WHERE key = 'markets_last_sync'`,
    );
    if (metaResult.rows.length === 0) return null;

    const factory = currentFactory(env);
    const allResult = await db.query(`SELECT COUNT(*)::int AS count FROM market_directory_cache WHERE factory = $1`, [factory]);
    // Nothing cached for this factory yet (e.g. right after a contract upgrade): read live.
    if (Number(allResult.rows[0]?.count ?? 0) === 0) return null;
    const chainFilter = Number.isSafeInteger(Number(chainId)) && Number(chainId) > 0 ? Number(chainId) : null;
    const search = String(query || "").trim().toLowerCase().slice(0, 64);
    const like = search ? `%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
    const where = `factory = $1 AND ($2::int IS NULL OR source_chain_id = $2)
      AND ($3::text IS NULL OR lower(symbol) LIKE $3 OR lower(name) LIKE $3 OR lower(source_token) LIKE $3 OR lower(market_token) LIKE $3)`;
    const countResult = await db.query(`SELECT COUNT(*)::int AS count FROM market_directory_cache WHERE ${where}`, [factory, chainFilter, like]);
    const totalCount = Number(countResult.rows[0]?.count ?? 0);
    const offset = cursor !== null ? cursor : (page - 1) * limit;

    const rowsResult = await db.query(
      `
      SELECT
        market_id, source_token, market_token, name, symbol, decimals,
        price_usd, price_source, image_url, listing_url, total_backing,
        verified, verification_reason, source_kind, source_label, wrapper,
        source_chain_id, source_chain_name, native, label
      FROM market_directory_cache
      WHERE ${where}
      ORDER BY (CASE WHEN source_chain_id = 4663 THEN 0 WHEN source_chain_id = 1 THEN 1
                     WHEN array_position($6::int[], source_chain_id) IS NOT NULL THEN 1 + array_position($6::int[], source_chain_id)
                     ELSE 10000 END) ASC,
               (CASE WHEN total_backing ~ '^[0-9]+$' THEN total_backing::numeric ELSE 0 END) DESC,
               sort_order ASC
      LIMIT $4 OFFSET $5
      `,
      [factory, chainFilter, like, limit, offset, chainOrder.map(Number).filter(Number.isSafeInteger)],
    );

    const items = rowsResult.rows.map(row => ({
      marketId: row.market_id,
      sourceToken: row.source_token,
      marketToken: row.market_token,
      name: row.name,
      symbol: row.symbol,
      decimals: Number(row.decimals),
      priceUsd: row.price_usd === null ? null : Number(row.price_usd),
      priceSource: row.price_source ?? null,
      imageUrl: row.image_url ?? null,
      listingUrl: row.listing_url ?? null,
      totalBacking: row.total_backing ?? "0",
      verified: Boolean(row.verified),
      verificationReason: row.verification_reason ?? null,
      sourceKind: row.source_kind ?? null,
      sourceLabel: row.source_label ?? null,
      wrapper: row.wrapper ?? null,
      ...(row.source_chain_id ? {
        sourceChainId: Number(row.source_chain_id),
        sourceChainName: row.source_chain_name ?? null,
        native: Boolean(row.native),
        label: row.label ?? null,
      } : {}),
    }));

    const partial = items.some(item => !item.verified);
    const end = offset + items.length;
    const hasMore = end < totalCount;
    const totalPages = Math.max(1, Math.ceil(totalCount / limit));
    const currentPage = Math.floor(offset / limit) + 1;

    return {
      statusCode: 200,
      payload: {
        status: totalCount === 0 ? (chainFilter || search ? "ok" : "empty") : partial ? "partial" : "ok",
        ...(chainFilter || search ? { filtered: true } : {}),
        items,
        totalCount,
        page: currentPage,
        pageSize: limit,
        totalPages,
        nextCursor: hasMore ? String(end) : null,
        cached: true,
        ...(partial ? { message: "Only verified listings include price and logo data; some market checks need attention." } : {}),
      },
    };
  } catch (err) {
    console.error("[market-db-cache] Failed to read markets from DB:", err?.message || err);
    return null;
  }
}

export async function readBackingPositionsFromDb(owner, env = process.env) {
  const ready = await ensureMarketDbSchema(env);
  if (!ready) return null;
  const db = getMarketDbPool(env);
  if (!db) return null;

  const key = owner.toLowerCase();
  try {
    const syncRow = await db.query(
      `SELECT status, message, updated_at FROM backing_positions_sync WHERE owner = $1`,
      [key],
    );
    if (syncRow.rows.length === 0) return null;

    const updatedAtMs = new Date(syncRow.rows[0].updated_at).getTime();
    const ageMs = Date.now() - updatedAtMs;
    if (ageMs > BACKING_CACHE_TTL_MS) return null;

    const rows = await db.query(
      `
      SELECT position_id, market_id, market_token, user_vault, owner, amount, unlock_at
      FROM backing_positions_cache
      WHERE owner = $1
      ORDER BY unlock_at ASC, position_id ASC
      `,
      [key],
    );

    return {
      stale: ageMs > BACKING_CACHE_STALE_MS,
      result: {
        statusCode: 200,
        payload: {
          status: syncRow.rows[0].status,
          message: syncRow.rows[0].message,
          positions: rows.rows.map(row => ({
            positionId: row.position_id,
            marketId: row.market_id,
            marketToken: row.market_token,
            userVault: row.user_vault,
            owner: row.owner,
            amount: row.amount,
            unlockAt: row.unlock_at,
          })),
        },
      },
    };
  } catch (err) {
    console.error("[market-db-cache] Failed to read backing positions from DB:", err?.message || err);
    return null;
  }
}

export async function saveBackingPositionsToDb(owner, payload, env = process.env) {
  const ready = await ensureMarketDbSchema(env);
  if (!ready) return false;
  const db = getMarketDbPool(env);
  if (!db) return false;

  const key = owner.toLowerCase();
  const positions = Array.isArray(payload?.positions) ? payload.positions : [];
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query(`DELETE FROM backing_positions_cache WHERE owner = $1`, [key]);
    for (const pos of positions) {
      await client.query(
        `
        INSERT INTO backing_positions_cache (
          owner, position_id, market_id, market_token, user_vault, amount, unlock_at, updated_at
        )
        VALUES ($1,$2,$3,$4,$5,$6,$7,NOW())
        `,
        [
          key,
          pos.positionId,
          pos.marketId,
          pos.marketToken,
          pos.userVault,
          String(pos.amount),
          String(pos.unlockAt),
        ],
      );
    }
    await client.query(
      `
      INSERT INTO backing_positions_sync (owner, status, message, updated_at)
      VALUES ($1, $2, $3, NOW())
      ON CONFLICT (owner) DO UPDATE SET
        status = EXCLUDED.status,
        message = EXCLUDED.message,
        updated_at = NOW()
      `,
      [key, String(payload?.status || "ok"), String(payload?.message || "")],
    );
    await client.query("COMMIT");
    return true;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("[market-db-cache] Failed to save backing positions:", err?.message || err);
    return false;
  } finally {
    client.release();
  }
}

export function startMarketDbBackgroundSync(fetchAllMarkets, { intervalMs = DEFAULT_SYNC_INTERVAL_MS, env = process.env } = {}) {
  if (!isDatabaseConfigured(env)) {
    console.info("[market-db-cache] DATABASE_URL not set; running without Postgres cache.");
    return { triggerNow: async () => false, stop: () => {} };
  }

  const runSync = async () => {
    if (syncInFlight) return syncInFlight;
    syncInFlight = (async () => {
      try {
        const result = await fetchAllMarkets();
        if (result && result.statusCode === 200 && Array.isArray(result.payload?.items)) {
          await upsertMarketDirectoryItems(result.payload.items, env);
          return true;
        }
        return false;
      } catch (err) {
        console.error("[market-db-cache] Background sync error:", err?.message || err);
        return false;
      } finally {
        syncInFlight = null;
      }
    })();
    return syncInFlight;
  };

  void runSync();
  if (syncTimer) clearInterval(syncTimer);
  syncTimer = setInterval(() => {
    void runSync();
  }, intervalMs);
  syncTimer.unref?.();

  return {
    triggerNow: runSync,
    stop: () => {
      if (syncTimer) {
        clearInterval(syncTimer);
        syncTimer = null;
      }
    },
  };
}
