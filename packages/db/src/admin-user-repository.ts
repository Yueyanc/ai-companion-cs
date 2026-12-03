import { randomUUID } from 'node:crypto';
import type { UserRole } from '@companion/protocol';
import type { CompanionDatabase } from './client.js';

export interface AdminUserRecord {
  id: string;
  username: string;
  displayName: string;
  passwordHash: string;
  role: UserRole;
  disabled: boolean;
  tokenVersion: number;
  createdAt: string;
  updatedAt: string;
}

interface AdminUserRow {
  id: string;
  username: string;
  display_name?: string | null;
  password_hash: string;
  role: string;
  disabled?: boolean | null;
  token_version: number | string;
  created_at: Date | string;
  updated_at: Date | string;
}

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

function normalizeRole(raw: string | null | undefined): UserRole {
  return raw === 'support' ? 'support' : 'admin';
}

export class AdminUserRepository {
  constructor(private readonly db: CompanionDatabase) {}

  private mapRow(row: AdminUserRow): AdminUserRecord {
    return {
      id: row.id,
      username: row.username,
      displayName: String(row.display_name ?? ''),
      passwordHash: row.password_hash,
      role: normalizeRole(row.role),
      disabled: Boolean(row.disabled),
      tokenVersion: Number(row.token_version ?? 1),
      createdAt: toIso(row.created_at),
      updatedAt: toIso(row.updated_at)
    };
  }

  async countUsers(): Promise<number> {
    const res = await this.db.query<{ count: string }>('SELECT COUNT(*) AS count FROM admin_users');
    return Number(res.rows[0]?.count ?? 0);
  }

  async countActiveAdmins(): Promise<number> {
    const res = await this.db.query<{ count: string }>(
      `SELECT COUNT(*) AS count FROM admin_users WHERE role = 'admin' AND disabled = FALSE`
    );
    return Number(res.rows[0]?.count ?? 0);
  }

  async listUsers(): Promise<AdminUserRecord[]> {
    const res = await this.db.query<AdminUserRow>(
      `SELECT * FROM admin_users ORDER BY CASE WHEN role = 'admin' THEN 0 ELSE 1 END, created_at ASC`
    );
    return res.rows.map(r => this.mapRow(r));
  }

  async getById(id: string): Promise<AdminUserRecord | null> {
    const clean = id.trim();
    if (!clean) return null;
    const res = await this.db.query<AdminUserRow>(
      'SELECT * FROM admin_users WHERE id = $1 LIMIT 1',
      [clean]
    );
    return res.rows[0] ? this.mapRow(res.rows[0]) : null;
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
      `INSERT INTO admin_users (id, username, display_name, password_hash, role, disabled, token_version)
       VALUES ($1, $2, '超级管理员', $3, 'admin', FALSE, 1)
       ON CONFLICT (username) DO NOTHING`,
      [id, username.trim(), passwordHash]
    );
    const created = await this.getByUsername(username);
    if (!created) {
      throw new Error('初始化管理员账号失败');
    }
    return created;
  }

  async createUser(params: {
    username: string;
    displayName: string;
    passwordHash: string;
    role: UserRole;
  }): Promise<AdminUserRecord> {
    const id = `usr_${randomUUID().replace(/-/g, '').slice(0, 14)}`;
    const cleanUsername = params.username.trim();
    await this.db.query(
      `INSERT INTO admin_users (id, username, display_name, password_hash, role, disabled, token_version)
       VALUES ($1, $2, $3, $4, $5, FALSE, 1)`,
      [id, cleanUsername, params.displayName.trim(), params.passwordHash, params.role]
    );
    const created = await this.getById(id);
    if (!created) {
      throw new Error('创建账号失败');
    }
    return created;
  }

  async updateUser(
    id: string,
    patch: {
      displayName?: string;
      role?: UserRole;
      disabled?: boolean;
      passwordHash?: string;
      bumpTokenVersion?: boolean;
    }
  ): Promise<AdminUserRecord | null> {
    const sets: string[] = [];
    const values: unknown[] = [id.trim()];
    let idx = 2;

    if (patch.displayName !== undefined) {
      sets.push(`display_name = $${idx++}`);
      values.push(patch.displayName.trim());
    }
    if (patch.role !== undefined) {
      sets.push(`role = $${idx++}`);
      values.push(patch.role);
    }
    if (patch.disabled !== undefined) {
      sets.push(`disabled = $${idx++}`);
      values.push(patch.disabled);
    }
    if (patch.passwordHash !== undefined) {
      sets.push(`password_hash = $${idx++}`);
      values.push(patch.passwordHash);
    }
    if (patch.bumpTokenVersion) {
      sets.push('token_version = token_version + 1');
    }
    if (sets.length === 0) {
      return this.getById(id);
    }
    sets.push('updated_at = NOW()');

    await this.db.query(`UPDATE admin_users SET ${sets.join(', ')} WHERE id = $1`, values);
    return this.getById(id);
  }

  async deleteUser(id: string): Promise<boolean> {
    const res = await this.db.query('DELETE FROM admin_users WHERE id = $1', [id.trim()]);
    return (res.rowCount ?? 0) > 0;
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
