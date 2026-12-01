import { randomUUID } from 'node:crypto';
import type { CreateFollowupJobInput, FollowupJob, FollowupJobStatus } from '@companion/protocol';
import type { CompanionDatabase } from './client.js';

interface FollowupRow {
  id: string;
  client_id: string;
  client_nickname?: string;
  topic: string;
  prompt_hint: string;
  scheduled_at: string | Date;
  status: FollowupJobStatus;
  sent_message: string | null;
  error_message: string | null;
  executed_at: string | Date | null;
  created_at: string | Date;
}

function toIso(val: string | Date | null | undefined): string {
  if (!val) return new Date().toISOString();
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

function toIsoOrNull(val: string | Date | null | undefined): string | null {
  return val ? toIso(val) : null;
}

export class FollowupRepository {
  constructor(private readonly db: CompanionDatabase) {}

  private mapJob(row: FollowupRow): FollowupJob {
    return {
      id: row.id,
      clientId: row.client_id,
      clientNickname: row.client_nickname ?? '',
      topic: row.topic,
      promptHint: row.prompt_hint,
      scheduledAt: toIso(row.scheduled_at),
      status: row.status,
      sentMessage: row.sent_message,
      errorMessage: row.error_message,
      executedAt: toIsoOrNull(row.executed_at),
      createdAt: toIso(row.created_at)
    };
  }

  async createJob(input: CreateFollowupJobInput): Promise<FollowupJob> {
    const id = `fup_${randomUUID().replace(/-/g, '').slice(0, 14)}`;
    await this.db.query(
      `INSERT INTO followup_jobs (id, client_id, topic, prompt_hint, scheduled_at, status)
       VALUES ($1, $2, $3, $4, $5, 'pending')`,
      [id, input.clientId, input.topic, input.promptHint, input.scheduledAt]
    );
    return (await this.getById(id))!;
  }

  async getById(id: string): Promise<FollowupJob | null> {
    const res = await this.db.query<FollowupRow>(
      `SELECT f.*, c.nickname AS client_nickname
       FROM followup_jobs f
       JOIN clients c ON c.id = f.client_id
       WHERE f.id = $1`,
      [id]
    );
    return res.rows[0] ? this.mapJob(res.rows[0]) : null;
  }

  async listJobs(filters?: { clientId?: string; status?: FollowupJobStatus; limit?: number }): Promise<FollowupJob[]> {
    const limit = Math.min(Math.max(filters?.limit ?? 100, 1), 300);
    const clauses: string[] = [];
    const params: unknown[] = [];

    if (filters?.clientId) {
      params.push(filters.clientId);
      clauses.push(`f.client_id = $${params.length}`);
    }
    if (filters?.status) {
      params.push(filters.status);
      clauses.push(`f.status = $${params.length}`);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    params.push(limit);
    const res = await this.db.query<FollowupRow>(
      `SELECT f.*, c.nickname AS client_nickname
       FROM followup_jobs f
       JOIN clients c ON c.id = f.client_id
       ${where}
       ORDER BY f.scheduled_at ASC
       LIMIT $${params.length}`,
      params
    );
    return res.rows.map(r => this.mapJob(r));
  }

  async listDueJobs(limit = 20): Promise<FollowupJob[]> {
    const res = await this.db.query<FollowupRow>(
      `SELECT f.*, c.nickname AS client_nickname
       FROM followup_jobs f
       JOIN clients c ON c.id = f.client_id
       WHERE f.status = 'pending' AND f.scheduled_at <= NOW()
       ORDER BY f.scheduled_at ASC
       LIMIT $1`,
      [limit]
    );
    return res.rows.map(r => this.mapJob(r));
  }

  async markJobOutcome(
    id: string,
    status: FollowupJobStatus,
    options?: { sentMessage?: string | null; errorMessage?: string | null }
  ): Promise<FollowupJob | null> {
    await this.db.query(
      `UPDATE followup_jobs
       SET status = $2,
           sent_message = COALESCE($3, sent_message),
           error_message = COALESCE($4, error_message),
           executed_at = NOW()
       WHERE id = $1`,
      [id, status, options?.sentMessage ?? null, options?.errorMessage ?? null]
    );
    return this.getById(id);
  }

  async countPending(): Promise<number> {
    const res = await this.db.query<{ count: string }>(
      "SELECT COUNT(*) AS count FROM followup_jobs WHERE status = 'pending'"
    );
    return Number(res.rows[0]?.count ?? 0);
  }

  async getCursor(key: string): Promise<string | null> {
    const res = await this.db.query<{ value: string }>(
      'SELECT value FROM kv_cursors WHERE key = $1',
      [key]
    );
    return res.rows[0]?.value ?? null;
  }

  async setCursor(key: string, value: string): Promise<void> {
    await this.db.query(
      `INSERT INTO kv_cursors (key, value, updated_at)
       VALUES ($1, $2, NOW())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
      [key, value]
    );
  }
}
