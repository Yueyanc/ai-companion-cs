import type { CompanionDatabase } from './client.js';

interface MigrationDef {
  version: number;
  name: string;
  buildSql(dims: number, hasBm25: boolean): string;
}

const MIGRATIONS: readonly MigrationDef[] = [
  {
    version: 1,
    name: 'initial_companion_schema',
    buildSql(dims, hasBm25) {
      const bm25Indexes = hasBm25
        ? `
          CREATE INDEX IF NOT EXISTS idx_knowledge_chunks_bm25
            ON knowledge_chunks USING bm25 (id, heading_path, content)
            WITH (key_field = 'id');
          CREATE INDEX IF NOT EXISTS idx_qa_entries_bm25
            ON qa_entries USING bm25 (id, question, answer)
            WITH (key_field = 'id');
        `
        : '';

      return `
        CREATE TABLE IF NOT EXISTS knowledge_sources (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          source_type TEXT NOT NULL CHECK (source_type IN ('feishu_wiki', 'feishu_folder', 'feishu_doc', 'feishu_chat', 'manual')),
          external_ref TEXT NOT NULL,
          scope_tag TEXT NOT NULL DEFAULT 'general',
          enabled BOOLEAN NOT NULL DEFAULT TRUE,
          sync_cursor TEXT,
          last_synced_at TIMESTAMPTZ,
          last_error TEXT NOT NULL DEFAULT '',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS knowledge_docs (
          id TEXT PRIMARY KEY,
          source_id TEXT REFERENCES knowledge_sources(id) ON DELETE SET NULL,
          doc_token TEXT NOT NULL UNIQUE,
          doc_type TEXT NOT NULL DEFAULT 'docx',
          title TEXT NOT NULL,
          url TEXT NOT NULL DEFAULT '',
          scope_tag TEXT NOT NULL DEFAULT 'general',
          revision_id TEXT,
          remote_updated_at TIMESTAMPTZ,
          content_markdown TEXT NOT NULL DEFAULT '',
          summary TEXT NOT NULL DEFAULT '',
          chunk_count INTEGER NOT NULL DEFAULT 0,
          synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE INDEX IF NOT EXISTS idx_knowledge_docs_scope ON knowledge_docs (scope_tag, updated_at DESC);

        CREATE TABLE IF NOT EXISTS knowledge_chunks (
          id TEXT PRIMARY KEY,
          doc_id TEXT NOT NULL REFERENCES knowledge_docs(id) ON DELETE CASCADE,
          chunk_index INTEGER NOT NULL,
          scope_tag TEXT NOT NULL DEFAULT 'general',
          heading_path TEXT NOT NULL DEFAULT '',
          content TEXT NOT NULL,
          embedding vector(${dims}),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE INDEX IF NOT EXISTS idx_knowledge_chunks_doc ON knowledge_chunks (doc_id, chunk_index ASC);
        CREATE INDEX IF NOT EXISTS idx_knowledge_chunks_scope ON knowledge_chunks (scope_tag);
        CREATE INDEX IF NOT EXISTS idx_knowledge_chunks_embedding
          ON knowledge_chunks USING hnsw (embedding vector_cosine_ops);

        CREATE TABLE IF NOT EXISTS qa_entries (
          id TEXT PRIMARY KEY,
          question TEXT NOT NULL,
          alt_questions_json TEXT NOT NULL DEFAULT '[]',
          answer TEXT NOT NULL,
          scope_tag TEXT NOT NULL DEFAULT 'general',
          status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'archived')),
          source_feishu_ref TEXT,
          source_label TEXT NOT NULL DEFAULT '',
          sanitization_notes TEXT NOT NULL DEFAULT '',
          embedding vector(${dims}),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE INDEX IF NOT EXISTS idx_qa_entries_status_scope ON qa_entries (status, scope_tag, updated_at DESC);
        CREATE INDEX IF NOT EXISTS idx_qa_entries_embedding
          ON qa_entries USING hnsw (embedding vector_cosine_ops);

        CREATE TABLE IF NOT EXISTS clients (
          id TEXT PRIMARY KEY,
          open_kfid TEXT NOT NULL,
          external_userid TEXT NOT NULL,
          nickname TEXT NOT NULL DEFAULT '微信用户',
          tier TEXT NOT NULL DEFAULT 'personal' CHECK (tier IN ('agency', 'personal')),
          industry TEXT NOT NULL DEFAULT '',
          stage TEXT NOT NULL DEFAULT 'onboarding',
          allowed_scopes_json TEXT NOT NULL DEFAULT '["general"]',
          plan_expires_at TIMESTAMPTZ,
          daily_quota INTEGER NOT NULL DEFAULT 50,
          daily_used_count INTEGER NOT NULL DEFAULT 0,
          daily_used_date TEXT,
          window_expires_at TIMESTAMPTZ,
          window_quota_left INTEGER NOT NULL DEFAULT 0,
          assigned_servicer_id TEXT,
          last_message_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          UNIQUE (open_kfid, external_userid)
        );

        CREATE INDEX IF NOT EXISTS idx_clients_tier_updated ON clients (tier, updated_at DESC);

        CREATE TABLE IF NOT EXISTS client_memories (
          id TEXT PRIMARY KEY,
          client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
          category TEXT NOT NULL DEFAULT 'profile',
          fact TEXT NOT NULL,
          valid_from TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          superseded_at TIMESTAMPTZ,
          embedding vector(${dims}),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE INDEX IF NOT EXISTS idx_client_memories_active
          ON client_memories (client_id, superseded_at, created_at DESC);

        CREATE TABLE IF NOT EXISTS conversations (
          id TEXT PRIMARY KEY,
          client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
          open_kfid TEXT NOT NULL,
          external_userid TEXT NOT NULL,
          mode TEXT NOT NULL DEFAULT 'ai_active' CHECK (mode IN ('ai_active', 'human_handoff', 'closed')),
          handoff_reason TEXT,
          servicer_user_id TEXT,
          last_message_preview TEXT NOT NULL DEFAULT '',
          last_message_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE INDEX IF NOT EXISTS idx_conversations_client ON conversations (client_id, updated_at DESC);
        CREATE INDEX IF NOT EXISTS idx_conversations_mode ON conversations (mode, last_message_at DESC);

        CREATE TABLE IF NOT EXISTS messages (
          id TEXT PRIMARY KEY,
          conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
          external_msg_id TEXT,
          role TEXT NOT NULL CHECK (role IN ('customer', 'assistant', 'human_agent', 'system')),
          content TEXT NOT NULL,
          tool_traces_json TEXT NOT NULL DEFAULT '[]',
          citations_json TEXT NOT NULL DEFAULT '[]',
          model_used TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_external_msg_id
          ON messages (external_msg_id)
          WHERE external_msg_id IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages (conversation_id, created_at ASC);

        CREATE TABLE IF NOT EXISTS followup_jobs (
          id TEXT PRIMARY KEY,
          client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
          topic TEXT NOT NULL,
          prompt_hint TEXT NOT NULL DEFAULT '',
          scheduled_at TIMESTAMPTZ NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending'
            CHECK (status IN ('pending', 'sent', 'need_human_wakeup', 'cancelled', 'failed')),
          sent_message TEXT,
          error_message TEXT,
          executed_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE INDEX IF NOT EXISTS idx_followup_jobs_due ON followup_jobs (status, scheduled_at ASC);

        CREATE TABLE IF NOT EXISTS activation_codes (
          code TEXT PRIMARY KEY,
          tier TEXT NOT NULL DEFAULT 'personal' CHECK (tier IN ('agency', 'personal')),
          duration_days INTEGER NOT NULL DEFAULT 30,
          daily_quota INTEGER NOT NULL DEFAULT 50,
          allowed_scopes_json TEXT NOT NULL DEFAULT '["general"]',
          max_uses INTEGER NOT NULL DEFAULT 1,
          used_count INTEGER NOT NULL DEFAULT 0,
          note TEXT NOT NULL DEFAULT '',
          expires_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS kv_cursors (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        ${bm25Indexes}
      `;
    }
  },
  {
    version: 2,
    name: 'knowledge_folders_and_tags',
    buildSql() {
      return `
        CREATE TABLE IF NOT EXISTS knowledge_folders (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          parent_id TEXT REFERENCES knowledge_folders(id) ON DELETE CASCADE,
          source_ref TEXT,
          sort_order INTEGER NOT NULL DEFAULT 0,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE INDEX IF NOT EXISTS idx_knowledge_folders_parent
          ON knowledge_folders (parent_id, sort_order ASC, name ASC);

        CREATE TABLE IF NOT EXISTS knowledge_tags (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL UNIQUE,
          color TEXT NOT NULL DEFAULT 'indigo',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        ALTER TABLE knowledge_docs
          ADD COLUMN IF NOT EXISTS folder_id TEXT REFERENCES knowledge_folders(id) ON DELETE SET NULL;
        ALTER TABLE knowledge_docs
          ADD COLUMN IF NOT EXISTS tags_json TEXT NOT NULL DEFAULT '[]';

        ALTER TABLE knowledge_sources
          ADD COLUMN IF NOT EXISTS folder_id TEXT REFERENCES knowledge_folders(id) ON DELETE SET NULL;
        ALTER TABLE knowledge_sources
          ADD COLUMN IF NOT EXISTS tags_json TEXT NOT NULL DEFAULT '[]';

        CREATE INDEX IF NOT EXISTS idx_knowledge_docs_folder
          ON knowledge_docs (folder_id, updated_at DESC);
      `;
    }
  },
  {
    version: 3,
    name: 'knowledge_docs_archived_flag',
    buildSql() {
      return `
        ALTER TABLE knowledge_docs
          ADD COLUMN IF NOT EXISTS archived BOOLEAN NOT NULL DEFAULT FALSE;

        CREATE INDEX IF NOT EXISTS idx_knowledge_docs_archived
          ON knowledge_docs (archived, updated_at DESC);
      `;
    }
  },
  {
    version: 4,
    name: 'messages_reasoning_text',
    buildSql() {
      return `
        ALTER TABLE messages
          ADD COLUMN IF NOT EXISTS reasoning_text TEXT NOT NULL DEFAULT '';
      `;
    }
  },
  {
    version: 5,
    name: 'messages_attachments_json',
    buildSql() {
      return `
        ALTER TABLE messages
          ADD COLUMN IF NOT EXISTS attachments_json TEXT NOT NULL DEFAULT '[]';
      `;
    }
  },
  {
    version: 6,
    name: 'admin_users',
    buildSql() {
      return `
        CREATE TABLE IF NOT EXISTS admin_users (
          id TEXT PRIMARY KEY,
          username TEXT NOT NULL UNIQUE,
          password_hash TEXT NOT NULL,
          role TEXT NOT NULL DEFAULT 'admin',
          token_version INTEGER NOT NULL DEFAULT 1,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `;
    }
  },
  {
    version: 7,
    name: 'qa_autopilot_curation',
    buildSql() {
      return `
        ALTER TABLE qa_entries
          ADD COLUMN IF NOT EXISTS risk_level TEXT NOT NULL DEFAULT 'low';
        ALTER TABLE qa_entries
          ADD COLUMN IF NOT EXISTS confidence REAL NOT NULL DEFAULT 1.0;
        ALTER TABLE qa_entries
          ADD COLUMN IF NOT EXISTS auto_managed BOOLEAN NOT NULL DEFAULT FALSE;
        ALTER TABLE qa_entries
          ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
        ALTER TABLE qa_entries
          ADD COLUMN IF NOT EXISTS supersedes_qa_id TEXT;
        ALTER TABLE qa_entries
          ADD COLUMN IF NOT EXISTS curated_reason TEXT NOT NULL DEFAULT '';

        CREATE INDEX IF NOT EXISTS idx_qa_entries_expires
          ON qa_entries (status, expires_at)
          WHERE expires_at IS NOT NULL;

        CREATE TABLE IF NOT EXISTS qa_curation_events (
          id TEXT PRIMARY KEY,
          action TEXT NOT NULL CHECK (action IN ('add', 'update', 'supersede', 'auto_expire', 'rollback', 'doc_conflict_archive')),
          source_kind TEXT NOT NULL CHECK (source_kind IN ('feishu_chat', 'human_reply', 'wecom_servicer', 'transcript_paste', 'doc_sync', 'scheduler')),
          source_label TEXT NOT NULL DEFAULT '',
          qa_id TEXT,
          previous_qa_id TEXT,
          risk_level TEXT NOT NULL DEFAULT 'low',
          summary TEXT NOT NULL,
          reason TEXT NOT NULL DEFAULT '',
          before_snapshot_json TEXT,
          after_snapshot_json TEXT,
          notified_feishu BOOLEAN NOT NULL DEFAULT FALSE,
          rolled_back_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE INDEX IF NOT EXISTS idx_qa_curation_events_created
          ON qa_curation_events (created_at DESC);
      `;
    }
  },
  {
    version: 8,
    name: 'qa_provenance_and_time',
    buildSql() {
      return `
        ALTER TABLE qa_entries
          ADD COLUMN IF NOT EXISTS source_occurred_at TIMESTAMPTZ;
        ALTER TABLE qa_entries
          ADD COLUMN IF NOT EXISTS source_evidence_json TEXT NOT NULL DEFAULT '[]';

        CREATE INDEX IF NOT EXISTS idx_qa_entries_source_occurred
          ON qa_entries (status, source_occurred_at DESC);
      `;
    }
  },
  {
    version: 9,
    name: 'knowledge_docs_auto_origin_tracking',
    buildSql() {
      return `
        ALTER TABLE knowledge_docs
          ADD COLUMN IF NOT EXISTS origin TEXT NOT NULL DEFAULT 'feishu_sync'
          CHECK (origin IN ('manual', 'feishu_sync'));
        ALTER TABLE knowledge_docs
          ADD COLUMN IF NOT EXISTS manually_modified BOOLEAN NOT NULL DEFAULT FALSE;
        ALTER TABLE knowledge_docs
          ADD COLUMN IF NOT EXISTS auto_classified_at TIMESTAMPTZ;

        UPDATE knowledge_docs
        SET origin = 'manual', manually_modified = TRUE
        WHERE doc_token LIKE 'manual_%'
           OR doc_type = 'markdown'
           OR source_id IN (SELECT id FROM knowledge_sources WHERE source_type = 'manual');

        UPDATE knowledge_docs
        SET manually_modified = TRUE
        WHERE source_id IN (SELECT id FROM knowledge_sources WHERE folder_id IS NOT NULL);

        UPDATE knowledge_docs
        SET manually_modified = TRUE
        WHERE manually_modified = FALSE
          AND (
            archived = TRUE
            OR (tags_json IS NOT NULL AND tags_json <> '[]' AND tags_json <> '')
            OR updated_at > synced_at + INTERVAL '3 minutes'
          );

        CREATE INDEX IF NOT EXISTS idx_knowledge_docs_auto_reclassify
          ON knowledge_docs (origin, manually_modified, archived);
      `;
    }
  },
  {
    version: 10,
    name: 'knowledge_docs_classification_reason',
    buildSql() {
      return `
        ALTER TABLE knowledge_docs
          ADD COLUMN IF NOT EXISTS classification_reason TEXT NOT NULL DEFAULT '';
      `;
    }
  },
  {
    version: 11,
    name: 'conversations_rolling_summary',
    buildSql() {
      return `
        ALTER TABLE conversations
          ADD COLUMN IF NOT EXISTS rolling_summary TEXT NOT NULL DEFAULT '';
        ALTER TABLE conversations
          ADD COLUMN IF NOT EXISTS summarized_up_to_message_id TEXT;
        ALTER TABLE conversations
          ADD COLUMN IF NOT EXISTS summary_updated_at TIMESTAMPTZ;
        ALTER TABLE conversations
          ADD COLUMN IF NOT EXISTS compacted_message_count INTEGER NOT NULL DEFAULT 0;
      `;
    }
  },
  {
    version: 12,
    name: 'admin_users_rbac_fields',
    buildSql() {
      return `
        ALTER TABLE admin_users
          ADD COLUMN IF NOT EXISTS display_name TEXT NOT NULL DEFAULT '';
        ALTER TABLE admin_users
          ADD COLUMN IF NOT EXISTS disabled BOOLEAN NOT NULL DEFAULT FALSE;
      `;
    }
  },
  {
    version: 13,
    name: 'messages_delivery_status',
    buildSql() {
      return `
        ALTER TABLE messages
          ADD COLUMN IF NOT EXISTS delivery_json TEXT;
      `;
    }
  }
];

export async function applyCompanionMigrations(db: CompanionDatabase): Promise<void> {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  const appliedRes = await db.query<{ version: number }>(
    'SELECT version FROM schema_migrations ORDER BY version ASC'
  );
  const applied = new Set(appliedRes.rows.map(r => Number(r.version)));

  for (const migration of MIGRATIONS) {
    if (applied.has(migration.version)) continue;
    await db.transaction(async tx => {
      await tx.exec(migration.buildSql(db.embeddingDimensions, db.hasBm25));
      await tx.query('INSERT INTO schema_migrations (version, name) VALUES ($1, $2)', [
        migration.version,
        migration.name
      ]);
    });
  }
}
