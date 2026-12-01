import { randomUUID } from 'node:crypto';
import type { CompanionDatabase } from './client.js';

export interface AdminUserRecord {
  id: string;
  username: string;
  passwordHash: string;
  role: string;
  tokenVersion: number;
  createdAt: string;
  updatedAt: string;
}

interface AdminUserRow {
  id: string;
  username: string;
  password_hash: string;
  role: string;
  token_version: number | string;
  created_at: Date | string;
  updated_at: Date | string;
}

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

export class AdminUserRepository {
  constructor(private readonly db: CompanionDatabase) {}

  private mapRow(row: AdminUserRow): AdminUserRecord {
    return {
      id: row.id,
      username: row.username,
      passwordHash: row.password_hash,
      role: row.role,
      tokenVersion: Number(row.token_version ?? 1),
      createdAt: toIso(row.created_at),
      updatedAt: toIso(row.updated_at)
    };
  }

  async countUsers(): Promise<number> {
    const res = await this.db.query<{ count: string }>('SELECT COUNT(*) AS count FROM admin_users');
    return Number(res.rows[0]?.count ?? 0);
  }

  async getByUsername(username: string): Promise<AdminUserRecord | null> {
    const clean = username.trim();
    if (!clean) return null;
    const res = await this.db.query<AdminUserRow>(
      'SELECT * FROM admin_users WHERE username = $1 LIMIT 1',
      [clean]
    );
    return res.rows[0] ? this.mapRow(res.rows[0]) : null;
  }

  /**
   * Seeds the initial administrator account if (and only if) `admin_users` is empty.
   * Safe and idempotent across restarts: once seeded or password-changed, existing DB rows win.
   */
  async ensureInitialAdmin(username: string, passwordHash: string): Promise<AdminUserRecord> {
    const existingCount = await this.countUsers();
    if (existingCount > 0) {
      const match = await this.getByUsername(username);
      if (match) return match;
      const anyRes = await this.db.query<AdminUserRow>(
        'SELECT * FROM admin_users ORDER BY created_at ASC LIMIT 1'
      );
      if (anyRes.rows[0]) return this.mapRow(anyRes.rows[0]);
    }

    const id = `adm_${randomUUID().replace(/-/g, '').slice(0, 14)}`;
    await this.db.query(
      `INSERT INTO admin_users (id, username, password_hash, role, token_version)
       VALUES ($1, $2, $3, 'admin', 1)
       ON CONFLICT (username) DO NOTHING`,
      [id, username.trim(), passwordHash]
    );
    const created = await this.getByUsername(username);
    if (!created) {
      throw new Error('初始化管理员账号失败');
    }
    return created;
  }

  async updatePassword(username: string, newPasswordHash: string): Promise<AdminUserRecord | null> {
    await this.db.query(
      `UPDATE admin_users
       SET password_hash = $2,
           token_version = token_version + 1,
           updated_at = NOW()
       WHERE username = $1`,
      [username.trim(), newPasswordHash]
    );
    return this.getByUsername(username);
  }
}
