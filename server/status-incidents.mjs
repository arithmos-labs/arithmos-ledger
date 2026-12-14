// Status page incidents, stored in Postgres next to the market cache. Each incident has a title,
// an impact level and a timeline of updates; the newest update carries the current state.

import { getMarketDbPool } from "./market-db-cache.mjs";

export const INCIDENT_STATES = ["investigating", "identified", "monitoring", "resolved"];
export const INCIDENT_IMPACTS = ["minor", "major", "critical"];
const PUBLIC_RESOLVED_DAYS = 14;

let schemaReady = null;
async function db(env) {
  const pool = getMarketDbPool(env);
  if (!pool) return null;
  if (!schemaReady) {
    schemaReady = (async () => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS status_incidents (
          id SERIAL PRIMARY KEY,
          title TEXT NOT NULL,
          impact TEXT NOT NULL,
          state TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          resolved_at TIMESTAMPTZ
        );
        CREATE TABLE IF NOT EXISTS status_incident_updates (
          id SERIAL PRIMARY KEY,
          incident_id INTEGER NOT NULL REFERENCES status_incidents(id) ON DELETE CASCADE,
          state TEXT NOT NULL,
          message TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);
    })().catch((error) => {
      schemaReady = null;
      throw error;
    });
  }
  await schemaReady;
  return pool;
}

const clean = (value, max) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);

export async function listIncidents({ env = process.env, includeAll = false } = {}) {
  const pool = await db(env);
  if (!pool) return { available: false, items: [] };
  const incidents = await pool.query(
    includeAll
      ? "SELECT * FROM status_incidents ORDER BY created_at DESC LIMIT 50"
      : `SELECT * FROM status_incidents WHERE resolved_at IS NULL OR resolved_at > NOW() - INTERVAL '${PUBLIC_RESOLVED_DAYS} days' ORDER BY created_at DESC LIMIT 20`,
  );
  const ids = incidents.rows.map((row) => row.id);
  const updates = ids.length
    ? await pool.query("SELECT * FROM status_incident_updates WHERE incident_id = ANY($1) ORDER BY created_at DESC", [ids])
    : { rows: [] };
  return {
    available: true,
    items: incidents.rows.map((row) => ({
      id: row.id,
      title: row.title,
      impact: row.impact,
      state: row.state,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
      resolvedAt: row.resolved_at ? row.resolved_at.toISOString() : null,
      updates: updates.rows.filter((update) => update.incident_id === row.id).map((update) => ({
        state: update.state,
        message: update.message,
        createdAt: update.created_at.toISOString(),
      })),
    })),
  };
}
