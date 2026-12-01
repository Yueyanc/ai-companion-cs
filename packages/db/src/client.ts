import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite/vector';
import { Pool, type PoolClient } from 'pg';
import { applyCompanionMigrations } from './migrations.js';

export interface QueryResult<T = Record<string, unknown>> {
  rows: T[];
  rowCount: number;
}

export interface SqlExecutor {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
  exec(sql: string): Promise<void>;
}

export interface CompanionDatabase extends SqlExecutor {
  readonly driver: 'postgres' | 'pglite';
  readonly embeddingDimensions: number;
  readonly hasBm25: boolean;
  transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export interface OpenDatabaseOptions {
  databaseUrl?: string;
  embeddingDimensions?: number;
}

export function formatVectorLiteral(values: readonly number[]): string {
  return `[${values.map(v => (Number.isFinite(v) ? v.toFixed(6) : '0')).join(',')}]`;
}

export async function openCompanionDatabase(
  options: OpenDatabaseOptions = {}
): Promise<CompanionDatabase> {
  const url = (options.databaseUrl ?? '').trim();
  const dims = options.embeddingDimensions ?? 1024;

  if (url.startsWith('postgres://') || url.startsWith('postgresql://')) {
    const pool = new Pool({ connectionString: url, max: 12 });
    const probe = await pool.connect();
    let hasBm25 = false;
    try {
      await probe.query('CREATE EXTENSION IF NOT EXISTS vector;');
      try {
        await probe.query('CREATE EXTENSION IF NOT EXISTS pg_search;');
        hasBm25 = true;
      } catch {
        hasBm25 = false;
      }
    } finally {
      probe.release();
    }

    const db: CompanionDatabase = {
      driver: 'postgres',
      embeddingDimensions: dims,
      hasBm25,
      async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []) {
        const res = await pool.query(sql, params);
        return { rows: res.rows as T[], rowCount: res.rowCount ?? res.rows.length };
      },
      async exec(sql: string) {
        await pool.query(sql);
      },
      async transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
        const client: PoolClient = await pool.connect();
        try {
          await client.query('BEGIN');
          const tx: SqlExecutor = {
            async query<R = Record<string, unknown>>(sql: string, params: unknown[] = []) {
              const res = await client.query(sql, params);
              return { rows: res.rows as R[], rowCount: res.rowCount ?? res.rows.length };
            },
            async exec(sql: string) {
              await client.query(sql);
            }
          };
          const out = await fn(tx);
          await client.query('COMMIT');
          return out;
        } catch (err) {
          await client.query('ROLLBACK');
          throw err;
        } finally {
          client.release();
        }
      },
      async close() {
        await pool.end();
      }
    };

    await applyCompanionMigrations(db);
    return db;
  }

  // Embedded PostgreSQL + pgvector via PGlite (zero-Docker local dev & tests)
  let pglite: PGlite;
  if (!url || url === ':memory:' || url === 'pglite://memory') {
    pglite = new PGlite({ extensions: { vector } });
  } else {
    const rawPath = url.startsWith('pglite://') ? url.slice('pglite://'.length) : url;
    const absPath = resolve(rawPath);
    mkdirSync(dirname(absPath), { recursive: true });
    pglite = new PGlite(absPath, { extensions: { vector } });
  }

  await pglite.waitReady;
  await pglite.exec('CREATE EXTENSION IF NOT EXISTS vector;');

  const db: CompanionDatabase = {
    driver: 'pglite',
    embeddingDimensions: dims,
    hasBm25: false,
    async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []) {
      const res = await pglite.query<T>(sql, params);
      return { rows: res.rows, rowCount: res.affectedRows ?? res.rows.length };
    },
    async exec(sql: string) {
      await pglite.exec(sql);
    },
    async transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      return pglite.transaction(async pgTx => {
        const tx: SqlExecutor = {
          async query<R = Record<string, unknown>>(sql: string, params: unknown[] = []) {
            const res = await pgTx.query<R>(sql, params);
            return { rows: res.rows, rowCount: res.affectedRows ?? res.rows.length };
          },
          async exec(sql: string) {
            await pgTx.exec(sql);
          }
        };
        return fn(tx);
      });
    },
    async close() {
      await pglite.close();
    }
  };

  await applyCompanionMigrations(db);
  return db;
}
