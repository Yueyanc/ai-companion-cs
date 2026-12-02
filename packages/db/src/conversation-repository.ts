import { randomUUID } from 'node:crypto';
import type {
  CitationRef,
  ClientTier,
  Conversation,
  ConversationMessage,
  ConversationMode,
  MessageAttachment,
  ToolTraceEntry
} from '@companion/protocol';
import type { CompanionDatabase } from './client.js';

interface ConversationRow {
  id: string;
  client_id: string;
  client_nickname?: string;
  client_tier?: ClientTier;
  client_stage?: string;
  open_kfid: string;
  external_userid: string;
  mode: ConversationMode;
  handoff_reason: string | null;
  servicer_user_id: string | null;
  last_message_preview: string;
  last_message_at: string | Date;
  created_at: string | Date;
  updated_at: string | Date;
}

interface MessageRow {
  id: string;
  conversation_id: string;
  external_msg_id: string | null;
  role: 'customer' | 'assistant' | 'human_agent' | 'system';
  content: string;
  reasoning_text?: string | null;
  attachments_json?: string | null;
  tool_traces_json: string;
  citations_json: string;
  model_used: string | null;
  created_at: string | Date;
}

function toIso(val: string | Date | null | undefined): string {
  if (!val) return new Date().toISOString();
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

export class ConversationRepository {
  constructor(private readonly db: CompanionDatabase) {}

  private mapConversation(row: ConversationRow): Conversation {
    return {
      id: row.id,
      clientId: row.client_id,
      clientNickname: row.client_nickname ?? '',
      clientTier: row.client_tier ?? 'personal',
      clientStage: row.client_stage ?? 'onboarding',
      openKfId: row.open_kfid,
      externalUserId: row.external_userid,
      mode: row.mode,
      handoffReason: row.handoff_reason,
      servicerUserId: row.servicer_user_id,
      lastMessagePreview: row.last_message_preview,
      lastMessageAt: toIso(row.last_message_at),
      createdAt: toIso(row.created_at),
      updatedAt: toIso(row.updated_at)
    };
  }

  private mapMessage(row: MessageRow): ConversationMessage {
    let toolTraces: ToolTraceEntry[] = [];
    let citations: CitationRef[] = [];
    let attachments: MessageAttachment[] = [];
    try {
      toolTraces = JSON.parse(row.tool_traces_json) as ToolTraceEntry[];
    } catch {
      toolTraces = [];
    }
    try {
      citations = JSON.parse(row.citations_json) as CitationRef[];
    } catch {
      citations = [];
    }
    try {
      if (row.attachments_json) {
        attachments = JSON.parse(row.attachments_json) as MessageAttachment[];
      }
    } catch {
      attachments = [];
    }
    return {
      id: row.id,
      conversationId: row.conversation_id,
      externalMsgId: row.external_msg_id,
      role: row.role,
      content: row.content,
      reasoningText: row.reasoning_text ?? '',
      attachments,
      toolTraces,
      citations,
      modelUsed: row.model_used,
      createdAt: toIso(row.created_at)
    };
  }

  async getOrCreateActiveConversation(params: {
    clientId: string;
    openKfId: string;
    externalUserId: string;
  }): Promise<Conversation> {
    const existing = await this.db.query<ConversationRow>(
      `SELECT conv.*, c.nickname AS client_nickname, c.tier AS client_tier, c.stage AS client_stage
       FROM conversations conv
       JOIN clients c ON c.id = conv.client_id
       WHERE conv.client_id = $1 AND conv.mode != 'closed'
       ORDER BY conv.updated_at DESC
       LIMIT 1`,
      [params.clientId]
    );
    if (existing.rows[0]) {
      return this.mapConversation(existing.rows[0]);
    }

    const id = `conv_${randomUUID().replace(/-/g, '').slice(0, 14)}`;
    await this.db.query(
      `INSERT INTO conversations (id, client_id, open_kfid, external_userid, mode)
       VALUES ($1, $2, $3, $4, 'ai_active')`,
      [id, params.clientId, params.openKfId, params.externalUserId]
    );
    return (await this.getConversationById(id))!;
  }

  async getConversationById(id: string): Promise<Conversation | null> {
    const res = await this.db.query<ConversationRow>(
      `SELECT conv.*, c.nickname AS client_nickname, c.tier AS client_tier, c.stage AS client_stage
       FROM conversations conv
       JOIN clients c ON c.id = conv.client_id
       WHERE conv.id = $1`,
      [id]
    );
    return res.rows[0] ? this.mapConversation(res.rows[0]) : null;
  }

  async getLatestConversationForClient(clientId: string): Promise<Conversation | null> {
    const res = await this.db.query<ConversationRow>(
      `SELECT conv.*, c.nickname AS client_nickname, c.tier AS client_tier, c.stage AS client_stage
       FROM conversations conv
       JOIN clients c ON c.id = conv.client_id
       WHERE conv.client_id = $1
       ORDER BY conv.updated_at DESC
       LIMIT 1`,
      [clientId]
    );
    return res.rows[0] ? this.mapConversation(res.rows[0]) : null;
  }

  async countMessages(conversationId: string): Promise<number> {
    const res = await this.db.query<{ count: string }>(
      'SELECT COUNT(*) AS count FROM messages WHERE conversation_id = $1',
      [conversationId]
    );
    return Number(res.rows[0]?.count ?? 0);
  }

  async clearConversationMessages(conversationId: string): Promise<Conversation | null> {
    await this.db.query('DELETE FROM messages WHERE conversation_id = $1', [conversationId]);
    await this.db.query(
      `UPDATE conversations
       SET mode = 'ai_active',
           handoff_reason = NULL,
           servicer_user_id = NULL,
           last_message_preview = '',
           updated_at = NOW()
       WHERE id = $1`,
      [conversationId]
    );
    return this.getConversationById(conversationId);
  }

  async listConversations(filters?: { mode?: ConversationMode; limit?: number }): Promise<Conversation[]> {
    const limit = Math.min(Math.max(filters?.limit ?? 60, 1), 200);
    const params: unknown[] = [];
    let where = '';
    if (filters?.mode) {
      params.push(filters.mode);
      where = `WHERE conv.mode = $${params.length}`;
    }
    params.push(limit);
    const res = await this.db.query<ConversationRow>(
      `SELECT conv.*, c.nickname AS client_nickname, c.tier AS client_tier, c.stage AS client_stage
       FROM conversations conv
       JOIN clients c ON c.id = conv.client_id
       ${where}
       ORDER BY conv.last_message_at DESC
       LIMIT $${params.length}`,
      params
    );
    return res.rows.map(r => this.mapConversation(r));
  }

  async setConversationMode(
    id: string,
    mode: ConversationMode,
    options?: { handoffReason?: string | null; servicerUserId?: string | null }
  ): Promise<Conversation | null> {
    await this.db.query(
      `UPDATE conversations
       SET mode = $2,
           handoff_reason = CASE WHEN $2 = 'ai_active' THEN NULL ELSE COALESCE($3, handoff_reason) END,
           servicer_user_id = CASE WHEN $2 = 'ai_active' THEN NULL ELSE COALESCE($4, servicer_user_id) END,
           updated_at = NOW()
       WHERE id = $1`,
      [id, mode, options?.handoffReason ?? null, options?.servicerUserId ?? null]
    );
    return this.getConversationById(id);
  }

  async hasExternalMessage(externalMsgId: string): Promise<boolean> {
    const res = await this.db.query<{ id: string }>(
      'SELECT id FROM messages WHERE external_msg_id = $1 LIMIT 1',
      [externalMsgId]
    );
    return res.rows.length > 0;
  }

  async appendMessage(params: {
    conversationId: string;
    externalMsgId?: string | null;
    role: 'customer' | 'assistant' | 'human_agent' | 'system';
    content: string;
    reasoningText?: string;
    attachments?: MessageAttachment[];
    toolTraces?: ToolTraceEntry[];
    citations?: CitationRef[];
    modelUsed?: string | null;
  }): Promise<{ message: ConversationMessage; inserted: boolean }> {
    if (params.externalMsgId) {
      const dup = await this.db.query<MessageRow>(
        'SELECT * FROM messages WHERE external_msg_id = $1 LIMIT 1',
        [params.externalMsgId]
      );
      if (dup.rows[0]) {
        return { message: this.mapMessage(dup.rows[0]), inserted: false };
      }
    }

    const attachments = params.attachments ?? [];
    const id = `msg_${randomUUID().replace(/-/g, '').slice(0, 14)}`;
    await this.db.query(
      `INSERT INTO messages (
         id, conversation_id, external_msg_id, role, content, reasoning_text, attachments_json,
         tool_traces_json, citations_json, model_used
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        id,
        params.conversationId,
        params.externalMsgId ?? null,
        params.role,
        params.content,
        params.reasoningText ?? '',
        JSON.stringify(attachments),
        JSON.stringify(params.toolTraces ?? []),
        JSON.stringify(params.citations ?? []),
        params.modelUsed ?? null
      ]
    );

    const imgCount = attachments.filter(a => a.kind !== 'video').length;
    const vidCount = attachments.filter(a => a.kind === 'video').length;
    const mediaParts: string[] = [];
    if (imgCount > 0) mediaParts.push(imgCount === 1 ? '[图片]' : `[${imgCount}张图片]`);
    if (vidCount > 0) mediaParts.push(vidCount === 1 ? '[视频]' : `[${vidCount}个视频]`);
    const imgPrefix = mediaParts.join('');
    const cleaned = params.content.replace(/\s+/g, ' ').trim();
    const preview = [imgPrefix, cleaned].filter(Boolean).join(' ').slice(0, 120);
    await this.db.query(
      `UPDATE conversations
       SET last_message_preview = $2, last_message_at = NOW(), updated_at = NOW()
       WHERE id = $1`,
      [params.conversationId, preview]
    );

    const saved = await this.db.query<MessageRow>('SELECT * FROM messages WHERE id = $1', [id]);
    return { message: this.mapMessage(saved.rows[0]!), inserted: true };
  }

  async listMessages(conversationId: string, limit = 50): Promise<ConversationMessage[]> {
    const res = await this.db.query<MessageRow>(
      `SELECT * FROM (
         SELECT * FROM messages
         WHERE conversation_id = $1
         ORDER BY created_at DESC
         LIMIT $2
       ) sub
       ORDER BY created_at ASC`,
      [conversationId, limit]
    );
    return res.rows.map(r => this.mapMessage(r));
  }

  async getMessageById(messageId: string): Promise<ConversationMessage | null> {
    const res = await this.db.query<MessageRow>('SELECT * FROM messages WHERE id = $1', [messageId]);
    return res.rows[0] ? this.mapMessage(res.rows[0]) : null;
  }

  async countActiveHandoffs(): Promise<number> {
    const res = await this.db.query<{ count: string }>(
      "SELECT COUNT(*) AS count FROM conversations WHERE mode = 'human_handoff'"
    );
    return Number(res.rows[0]?.count ?? 0);
  }
}
