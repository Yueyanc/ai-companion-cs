import { randomBytes, randomUUID } from 'node:crypto';
import type {
  ActivationCode,
  Client,
  ClientMemory,
  ClientMemoryCategory,
  ClientTier,
  CreateActivationCodeInput,
  UpdateClientInput
} from '@companion/protocol';
import { formatVectorLiteral, type CompanionDatabase } from './client.js';

interface ClientRow {
  id: string;
  open_kfid: string;
  external_userid: string;
  nickname: string;
  tier: ClientTier;
  industry: string;
  stage: string;
  allowed_scopes_json: string;
  plan_expires_at: string | Date | null;
  daily_quota: number;
  daily_used_count: number;
  daily_used_date: string | null;
  window_expires_at: string | Date | null;
  window_quota_left: number;
  assigned_servicer_id: string | null;
  last_message_at: string | Date | null;
  created_at: string | Date;
  updated_at: string | Date;
}

interface MemoryRow {
  id: string;
  client_id: string;
  category: ClientMemoryCategory;
  fact: string;
  valid_from: string | Date;
  superseded_at: string | Date | null;
  created_at: string | Date;
}

interface ActivationCodeRow {
  code: string;
  tier: ClientTier;
  duration_days: number;
  daily_quota: number;
  allowed_scopes_json: string;
  max_uses: number;
  used_count: number;
  note: string;
  expires_at: string | Date | null;
  created_at: string | Date;
}

function toIso(val: string | Date | null | undefined): string {
  if (!val) return new Date().toISOString();
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

function toIsoOrNull(val: string | Date | null | undefined): string | null {
  return val ? toIso(val) : null;
}

function todayDateKey(): string {
  return new Date().toISOString().slice(0, 10);
}

export class ClientRepository {
  constructor(private readonly db: CompanionDatabase) {}

  private mapClient(row: ClientRow): Client {
    let allowedScopes: string[] = ['general'];
    try {
      const parsed = JSON.parse(row.allowed_scopes_json) as string[];
      if (Array.isArray(parsed) && parsed.length > 0) allowedScopes = parsed;
    } catch {
      allowedScopes = ['general'];
    }
    return {
      id: row.id,
      openKfId: row.open_kfid,
      externalUserId: row.external_userid,
      nickname: row.nickname,
      tier: row.tier,
      industry: row.industry,
      stage: row.stage,
      allowedScopes,
      planExpiresAt: toIsoOrNull(row.plan_expires_at),
      dailyQuota: Number(row.daily_quota),
      dailyUsedCount: Number(row.daily_used_count),
      dailyUsedDate: row.daily_used_date,
      windowExpiresAt: toIsoOrNull(row.window_expires_at),
      windowQuotaLeft: Number(row.window_quota_left),
      assignedServicerId: row.assigned_servicer_id,
      lastMessageAt: toIsoOrNull(row.last_message_at),
      createdAt: toIso(row.created_at),
      updatedAt: toIso(row.updated_at)
    };
  }

  private mapMemory(row: MemoryRow): ClientMemory {
    return {
      id: row.id,
      clientId: row.client_id,
      category: row.category,
      fact: row.fact,
      validFrom: toIso(row.valid_from),
      supersededAt: toIsoOrNull(row.superseded_at),
      createdAt: toIso(row.created_at)
    };
  }

  private mapActivationCode(row: ActivationCodeRow): ActivationCode {
    let allowedScopes: string[] = ['general'];
    try {
      allowedScopes = JSON.parse(row.allowed_scopes_json) as string[];
    } catch {
      allowedScopes = ['general'];
    }
    return {
      code: row.code,
      tier: row.tier,
      durationDays: Number(row.duration_days),
      dailyQuota: Number(row.daily_quota),
      allowedScopes,
      maxUses: Number(row.max_uses),
      usedCount: Number(row.used_count),
      note: row.note,
      expiresAt: toIsoOrNull(row.expires_at),
      createdAt: toIso(row.created_at)
    };
  }

  async upsertClient(params: {
    openKfId: string;
    externalUserId: string;
    nickname?: string;
    tier?: ClientTier;
    allowedScopes?: string[];
  }): Promise<Client> {
    const existing = await this.findByExternal(params.openKfId, params.externalUserId);
    if (existing) {
      if (params.nickname && params.nickname !== existing.nickname) {
        await this.db.query(
          'UPDATE clients SET nickname = $2, updated_at = NOW() WHERE id = $1',
          [existing.id, params.nickname]
        );
        return (await this.getById(existing.id))!;
      }
      return existing;
    }

    const id = `cli_${randomUUID().replace(/-/g, '').slice(0, 14)}`;
    const scopes =
      params.allowedScopes && params.allowedScopes.length > 0 ? params.allowedScopes : ['general'];
    await this.db.query(
      `INSERT INTO clients (id, open_kfid, external_userid, nickname, tier, allowed_scopes_json)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        id,
        params.openKfId,
        params.externalUserId,
        params.nickname ?? '微信客户',
        params.tier ?? 'personal',
        JSON.stringify(scopes)
      ]
    );
    return (await this.getById(id))!;
  }

  async findByExternal(openKfId: string, externalUserId: string): Promise<Client | null> {
    const res = await this.db.query<ClientRow>(
      'SELECT * FROM clients WHERE open_kfid = $1 AND external_userid = $2',
      [openKfId, externalUserId]
    );
    return res.rows[0] ? this.mapClient(res.rows[0]) : null;
  }

  async getById(id: string): Promise<Client | null> {
    const res = await this.db.query<ClientRow>('SELECT * FROM clients WHERE id = $1', [id]);
    return res.rows[0] ? this.mapClient(res.rows[0]) : null;
  }

  async listClients(filters?: { tier?: ClientTier; query?: string; limit?: number }): Promise<Client[]> {
    const limit = Math.min(Math.max(filters?.limit ?? 100, 1), 300);
    const clauses: string[] = [];
    const params: unknown[] = [];

    if (filters?.tier) {
      params.push(filters.tier);
      clauses.push(`tier = $${params.length}`);
    }
    if (filters?.query?.trim()) {
      params.push(`%${filters.query.trim()}%`);
      clauses.push(
        `(nickname ILIKE $${params.length} OR industry ILIKE $${params.length} OR external_userid ILIKE $${params.length})`
      );
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    params.push(limit);
    const res = await this.db.query<ClientRow>(
      `SELECT * FROM clients ${where} ORDER BY COALESCE(last_message_at, updated_at) DESC LIMIT $${params.length}`,
      params
    );
    return res.rows.map(r => this.mapClient(r));
  }

  async listSimulatorClients(limit = 100): Promise<Client[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 200);
    const res = await this.db.query<ClientRow>(
      `SELECT * FROM clients
       WHERE open_kfid LIKE 'sim_%'
       ORDER BY COALESCE(last_message_at, updated_at) DESC
       LIMIT $1`,
      [safeLimit]
    );
    return res.rows.map(r => this.mapClient(r));
  }

  async deleteSimulatorClient(id: string): Promise<boolean> {
    const res = await this.db.query(
      "DELETE FROM clients WHERE id = $1 AND open_kfid LIKE 'sim_%'",
      [id]
    );
    return res.rowCount > 0;
  }

  async updateClient(id: string, patch: UpdateClientInput): Promise<Client | null> {
    const existing = await this.getById(id);
    if (!existing) return null;

    await this.db.query(
      `UPDATE clients
       SET nickname = $2,
           tier = $3,
           industry = $4,
           stage = $5,
           allowed_scopes_json = $6,
           plan_expires_at = $7,
           daily_quota = $8,
           assigned_servicer_id = $9,
           updated_at = NOW()
       WHERE id = $1`,
      [
        id,
        patch.nickname ?? existing.nickname,
        patch.tier ?? existing.tier,
        patch.industry ?? existing.industry,
        patch.stage ?? existing.stage,
        JSON.stringify(patch.allowedScopes ?? existing.allowedScopes),
        patch.planExpiresAt !== undefined ? patch.planExpiresAt : existing.planExpiresAt,
        patch.dailyQuota ?? existing.dailyQuota,
        patch.assignedServicerId !== undefined
          ? patch.assignedServicerId
          : existing.assignedServicerId
      ]
    );
    return this.getById(id);
  }

  /**
   * WeCom KF Rule: Whenever a customer sends an inbound message, reset their
   * 48-hour proactive messaging window and 5-message outbound quota.
   */
  async recordCustomerInbound(clientId: string): Promise<Client | null> {
    const expiresAt = new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString();
    await this.db.query(
      `UPDATE clients
       SET window_expires_at = $2,
           window_quota_left = 5,
           last_message_at = NOW(),
           updated_at = NOW()
       WHERE id = $1`,
      [clientId, expiresAt]
    );
    return this.getById(clientId);
  }

  /**
   * Atomically decrements the WeCom KF 5-message quota when sending an outbound message.
   */
  async consumeWeComWindowQuota(clientId: string): Promise<boolean> {
    const res = await this.db.query(
      `UPDATE clients
       SET window_quota_left = window_quota_left - 1,
           updated_at = NOW()
       WHERE id = $1
         AND window_quota_left > 0
         AND window_expires_at > NOW()`,
      [clientId]
    );
    return res.rowCount > 0;
  }

  /**
   * Checks whether a personal/agency client is within plan validity and daily quota,
   * incrementing their daily count on success.
   */
  async checkAndConsumeDailyQuota(
    clientId: string
  ): Promise<{ allowed: boolean; reason?: string; remaining: number }> {
    const client = await this.getById(clientId);
    if (!client) return { allowed: false, reason: '客户档案不存在', remaining: 0 };

    if (client.planExpiresAt && Date.parse(client.planExpiresAt) < Date.now()) {
      return {
        allowed: false,
        reason: '你的陪跑服务到期了，发一下新激活码就能续上，有需要也可以直接跟我说。',
        remaining: 0
      };
    }

    const today = todayDateKey();
    const usedToday = client.dailyUsedDate === today ? client.dailyUsedCount : 0;
    if (usedToday >= client.dailyQuota) {
      return {
        allowed: false,
        reason: `今天咨询次数（${client.dailyQuota} 条）用完了，明天 0 点自动恢复；有急事的话直接跟我说，我让同事先帮你处理。`,
        remaining: 0
      };
    }

    await this.db.query(
      `UPDATE clients
       SET daily_used_count = CASE WHEN daily_used_date = $2 THEN daily_used_count + 1 ELSE 1 END,
           daily_used_date = $2,
           updated_at = NOW()
       WHERE id = $1`,
      [clientId, today]
    );

    return { allowed: true, remaining: Math.max(0, client.dailyQuota - usedToday - 1) };
  }

  // ==================== MEM0-STYLE STRICTLY ISOLATED CLIENT MEMORIES ====================

  async listActiveMemories(clientId: string, limit = 30): Promise<ClientMemory[]> {
    const res = await this.db.query<MemoryRow>(
      `SELECT * FROM client_memories
       WHERE client_id = $1 AND superseded_at IS NULL
       ORDER BY created_at DESC
       LIMIT $2`,
      [clientId, limit]
    );
    return res.rows.map(r => this.mapMemory(r));
  }

  async addMemory(params: {
    clientId: string;
    category: ClientMemoryCategory;
    fact: string;
    embedding?: number[];
  }): Promise<ClientMemory> {
    const id = `mem_${randomUUID().replace(/-/g, '').slice(0, 14)}`;
    if (params.embedding) {
      await this.db.query(
        `INSERT INTO client_memories (id, client_id, category, fact, embedding)
         VALUES ($1, $2, $3, $4, $5::vector)`,
        [id, params.clientId, params.category, params.fact, formatVectorLiteral(params.embedding)]
      );
    } else {
      await this.db.query(
        `INSERT INTO client_memories (id, client_id, category, fact)
         VALUES ($1, $2, $3, $4)`,
        [id, params.clientId, params.category, params.fact]
      );
    }
    const res = await this.db.query<MemoryRow>(
      'SELECT * FROM client_memories WHERE id = $1 AND client_id = $2',
      [id, params.clientId]
    );
    return this.mapMemory(res.rows[0]!);
  }

  /**
   * Supersedes an outdated fact (soft temporal transition) while keeping audit history.
   * Strictly bounded by `client_id = $2`.
   */
  async supersedeMemory(memoryId: string, clientId: string): Promise<boolean> {
    const res = await this.db.query(
      `UPDATE client_memories
       SET superseded_at = NOW()
       WHERE id = $1 AND client_id = $2 AND superseded_at IS NULL`,
      [memoryId, clientId]
    );
    return res.rowCount > 0;
  }

  async supersedeMemoriesByKeyword(
    clientId: string,
    category: ClientMemoryCategory,
    keyword: string
  ): Promise<number> {
    const res = await this.db.query(
      `UPDATE client_memories
       SET superseded_at = NOW()
       WHERE client_id = $1 AND category = $2 AND superseded_at IS NULL AND fact ILIKE $3`,
      [clientId, category, `%${keyword}%`]
    );
    return res.rowCount;
  }

  // ==================== PERSONAL PLAN ACTIVATION CODES ====================

  async createActivationCode(input: CreateActivationCodeInput): Promise<ActivationCode> {
    const code = (
      input.code || `PEIPAO-${randomBytes(3).toString('hex').toUpperCase()}`
    ).toUpperCase();

    await this.db.query(
      `INSERT INTO activation_codes (
         code, tier, duration_days, daily_quota, allowed_scopes_json, max_uses, note
       ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        code,
        input.tier,
        input.durationDays,
        input.dailyQuota,
        JSON.stringify(input.allowedScopes),
        input.maxUses,
        input.note
      ]
    );
    const res = await this.db.query<ActivationCodeRow>(
      'SELECT * FROM activation_codes WHERE code = $1',
      [code]
    );
    return this.mapActivationCode(res.rows[0]!);
  }

  async listActivationCodes(): Promise<ActivationCode[]> {
    const res = await this.db.query<ActivationCodeRow>(
      'SELECT * FROM activation_codes ORDER BY created_at DESC LIMIT 100'
    );
    return res.rows.map(r => this.mapActivationCode(r));
  }

  async redeemActivationCode(
    clientId: string,
    rawCode: string
  ): Promise<{ ok: boolean; message: string; client?: Client }> {
    const code = rawCode.trim().toUpperCase();
    return this.db.transaction(async tx => {
      const claim = await tx.query<ActivationCodeRow>(
        `UPDATE activation_codes
         SET used_count = used_count + 1
         WHERE code = $1
           AND used_count < max_uses
           AND (expires_at IS NULL OR expires_at > NOW())
         RETURNING *`,
        [code]
      );
      const row = claim.rows[0];
      if (!row) {
        return { ok: false, message: '激活码无效、已用完或已过期，请核对后重试。' };
      }

      const clientRes = await tx.query<ClientRow>('SELECT * FROM clients WHERE id = $1', [clientId]);
      const existing = clientRes.rows[0];
      if (!existing) {
        return { ok: false, message: '客户档案不存在' };
      }

      const currentScopes = JSON.parse(existing.allowed_scopes_json) as string[];
      const grantScopes = JSON.parse(row.allowed_scopes_json) as string[];
      const mergedScopes = [...new Set([...currentScopes, ...grantScopes])];

      const baseTimeMs =
        existing.plan_expires_at && Date.parse(String(existing.plan_expires_at)) > Date.now()
          ? Date.parse(String(existing.plan_expires_at))
          : Date.now();
      const nextExpiresAt = new Date(
        baseTimeMs + Number(row.duration_days) * 24 * 60 * 60 * 1000
      ).toISOString();

      await tx.query(
        `UPDATE clients
         SET tier = $2,
             allowed_scopes_json = $3,
             plan_expires_at = $4,
             daily_quota = GREATEST(daily_quota, $5),
             updated_at = NOW()
         WHERE id = $1`,
        [clientId, row.tier, JSON.stringify(mergedScopes), nextExpiresAt, Number(row.daily_quota)]
      );

      const updated = await tx.query<ClientRow>('SELECT * FROM clients WHERE id = $1', [clientId]);
      const client = this.mapClient(updated.rows[0]!);
      return {
        ok: true,
        message: `激活成功，已开通 ${row.duration_days} 天陪跑服务（有效期至 ${nextExpiresAt.slice(0, 10)}），有啥问题直接发我就行。`,
        client
      };
    });
  }

  async countClients(): Promise<number> {
    const res = await this.db.query<{ count: string }>('SELECT COUNT(*) AS count FROM clients');
    return Number(res.rows[0]?.count ?? 0);
  }
}
