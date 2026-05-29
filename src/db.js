import pg from 'pg'
import { randomUUID } from 'node:crypto'

const { Pool } = pg

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL is required (Postgres connection string).')
}

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  // Most managed Postgres providers require TLS; allow opting out for local dev.
  ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false },
})

// --- Schema ---
export async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS api_keys (
      id          UUID PRIMARY KEY,
      key         TEXT UNIQUE NOT NULL,
      label       TEXT,
      created_by  TEXT,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      revoked     BOOLEAN NOT NULL DEFAULT false
    );
  `)
  await pool.query(`
    CREATE TABLE IF NOT EXISTS files (
      uuid        UUID PRIMARY KEY,
      filename    TEXT NOT NULL,
      mimetype    TEXT,
      size        BIGINT,
      source_url  TEXT,
      uploaded_by TEXT,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `)
}

// Optionally import keys provided via the API_KEYS env var so existing
// deployments keep working after switching to DB-backed keys.
export async function importEnvKeys() {
  const raw = (process.env.API_KEYS || '').split(',').map(k => k.trim()).filter(Boolean)
  for (const key of raw) {
    await pool.query(
      `INSERT INTO api_keys (id, key, label, created_by)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (key) DO NOTHING`,
      [randomUUID(), key, 'env-imported', 'system']
    )
  }
}

// --- API keys ---
export async function isValidKey(token) {
  if (!token) return false
  const { rowCount } = await pool.query(
    `SELECT 1 FROM api_keys WHERE key = $1 AND revoked = false LIMIT 1`,
    [token]
  )
  return rowCount > 0
}

export async function listKeys() {
  const { rows } = await pool.query(
    `SELECT id, key, label, created_by, created_at, revoked
     FROM api_keys ORDER BY created_at DESC`
  )
  return rows
}

export async function createKey({ label, createdBy, key }) {
  const id = randomUUID()
  const { rows } = await pool.query(
    `INSERT INTO api_keys (id, key, label, created_by)
     VALUES ($1, $2, $3, $4)
     RETURNING id, key, label, created_by, created_at, revoked`,
    [id, key, label || null, createdBy || null]
  )
  return rows[0]
}

// Soft-revoke (keeps an audit trail). Returns true if a row changed.
export async function revokeKey(id) {
  const { rowCount } = await pool.query(
    `UPDATE api_keys SET revoked = true WHERE id = $1 AND revoked = false`,
    [id]
  )
  return rowCount > 0
}

export async function deleteKey(id) {
  const { rowCount } = await pool.query(`DELETE FROM api_keys WHERE id = $1`, [id])
  return rowCount > 0
}

// --- Files ---
export async function recordFile({ uuid, filename, mimetype, size, sourceUrl, uploadedBy }) {
  await pool.query(
    `INSERT INTO files (uuid, filename, mimetype, size, source_url, uploaded_by)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (uuid) DO NOTHING`,
    [uuid, filename, mimetype || null, size || null, sourceUrl || null, uploadedBy || null]
  )
}

export async function listFiles() {
  const { rows } = await pool.query(
    `SELECT uuid, filename, mimetype, size, source_url, uploaded_by, created_at
     FROM files ORDER BY created_at DESC`
  )
  return rows
}

export async function getFile(uuid) {
  const { rows } = await pool.query(`SELECT * FROM files WHERE uuid = $1`, [uuid])
  return rows[0] || null
}

export async function deleteFileRecord(uuid) {
  const { rowCount } = await pool.query(`DELETE FROM files WHERE uuid = $1`, [uuid])
  return rowCount > 0
}
