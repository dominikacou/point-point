// Couche base de données : Postgres via `pg` quand DATABASE_URL est défini
// (production Vercel + Neon), sinon PGlite embarqué pour le développement
// et les tests locaux sans serveur externe.
import { createHash, randomUUID } from "crypto";

export const SCHEMA_SQL = `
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
`;

export interface QueryResult<T = Record<string, unknown>> { rows: T[] }
export type QueryFn = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<QueryResult<T>>;

interface Db {
  query: QueryFn;
  transaction: <T>(fn: (q: QueryFn) => Promise<T>) => Promise<T>;
}

let dbPromise: Promise<Db> | null = null;

async function createDb(): Promise<Db> {
  const url = process.env.DATABASE_URL;
  if (url) {
    const { Pool } = await import("pg");
    const pool = new Pool({
      connectionString: url,
      ssl: /sslmode=require|neon\.tech|supabase/.test(url) ? { rejectUnauthorized: false } : undefined,
      max: 5,
    });
    await pool.query(SCHEMA_SQL);
    const query: QueryFn = async (text, params) => {
      const r = await pool.query(text, params as never[]);
      return { rows: r.rows };
    };
    return {
      query,
      transaction: async (fn) => {
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          const q: QueryFn = async (text, params) => {
            const r = await client.query(text, params as never[]);
            return { rows: r.rows };
          };
          const out = await fn(q);
          await client.query("COMMIT");
          return out;
        } catch (e) {
          await client.query("ROLLBACK").catch(() => {});
          throw e;
        } finally {
          client.release();
        }
      },
    };
  }

  if (process.env.VERCEL) {
    throw new Error("DATABASE_URL manquant : ajoute une base Postgres (Neon) dans les variables d'environnement Vercel.");
  }
  // Mode local/test : Postgres embarqué (WASM), persisté dans .data/
  const { PGlite } = await import("@electric-sql/pglite");
  const dataDir = process.env.PGLITE_DIR || ".data/pglite";
  const lite = new PGlite(dataDir);
  await lite.waitReady;
  await lite.exec(SCHEMA_SQL);
  const query: QueryFn = async (text, params) => {
    const r = await lite.query(text, params as never[]);
    return { rows: r.rows as never[] };
  };
  return {
    query,
    transaction: async (fn) => {
      await lite.exec("BEGIN");
      try {
        const out = await fn(query);
        await lite.exec("COMMIT");
        return out;
      } catch (e) {
        await lite.exec("ROLLBACK").catch(() => {});
        throw e;
      }
    },
  };
}

export function getDb(): Promise<Db> {
  if (!dbPromise) dbPromise = createDb();
  return dbPromise;
}

// Sérialise les mutations dans le processus (complète les transactions SQL,
// indispensable pour PGlite qui n'a qu'une connexion).
let chain: Promise<unknown> = Promise.resolve();
export function withLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.then(() => {}, () => {});
  return run;
}

export function hashSecret(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

export function newId(): string {
  return randomUUID();
}

const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export function newRoomCode(): string {
  let code = "";
  for (let i = 0; i < 5; i++) code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  return code;
}
