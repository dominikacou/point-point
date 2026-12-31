// Crée le schéma Postgres (idempotent). Usage : DATABASE_URL=... npm run db:init
// En production, le schéma est aussi créé automatiquement au premier appel API.
import pg from "pg";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL manquant. Exemple : DATABASE_URL=postgresql://… npm run db:init");
  process.exit(1);
}

const pool = new pg.Pool({
  connectionString: url,
  ssl: /sslmode=require|neon\.tech|supabase/.test(url) ? { rejectUnauthorized: false } : undefined,
});

await pool.query(`
CREATE TABLE IF NOT EXISTS games (
  id TEXT PRIMARY KEY,
  code TEXT UNIQUE,
  status TEXT NOT NULL,
  cadence TEXT NOT NULL,
  state JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS match_queue (
  player_key TEXT PRIMARY KEY,
  secret_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  cadence TEXT NOT NULL,
  game_id TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS games_status_idx ON games (status);
CREATE INDEX IF NOT EXISTS match_queue_cadence_idx ON match_queue (cadence, updated_at);
`);
console.log("Schéma Point Point prêt.");
await pool.end();
