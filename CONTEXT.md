# AI Companion CS — Domain Context & Architectural Invariants

> Single source of truth for vocabulary, boundaries, and non-negotiable engineering invariants.

## 1. Domain Glossary

- **KnowledgeSource**: A configured Feishu Wiki space, Drive folder, single Docx/Wiki URL, or internal operations group chat monitored for sync. Carries a `scopeTag` (e.g., `general`, `xiaohongshu`, `douyin`, `client:acme`) for strict audience partitioning.
- **KnowledgeDoc / KnowledgeChunk**: Full Markdown document synced from Feishu (`knowledge_docs`, allowing the Agent to call `read_full_doc`) plus heading-breadcrumb-enriched chunks (`knowledge_chunks`) indexed with both `pgvector` HNSW vectors and BM25 / trigram full-text search.
- **QaEntry**: A curated Q&A pair (`question`, `altQuestions`, `answer`, `scopeTag`, `status: draft | approved | archived`). Raw Feishu group chats NEVER enter customer RAG directly; they are distilled by AI into sanitized `draft` Q&A candidates and only become searchable once an operator approves them.
- **Client**: An external B-side agency customer (`tier: 'agency'`) or C-side personal coaching subscriber (`tier: 'personal'`), keyed by `(openKfId, externalUserId)`. Tracks coaching `stage`, `allowedScopes`, `planExpiresAt`, `dailyQuota`, and WeCom KF's `48h / 5-msg` proactive window state.
- **ClientMemory**: Mem0-pattern long-term structured facts scoped strictly by `clientId` (`category`, `fact`, `validFrom`, `supersededAt`, `embedding`). Outdated facts are marked `supersededAt` rather than colliding with newer facts.
- **CompanionAgent**: A workflow-free Tool-Use reasoning loop powered by Vercel AI SDK (`ai`) giving the LLM 6 tools (`search_qa`, `search_docs`, `read_full_doc`, `update_client_memory`, `schedule_followup`, `handoff_to_human`).
- **WeComKfGateway**: Official Enterprise WeChat 「微信客服」 integration using `@wecom/crypto` (AES-256-CBC callback verify/decrypt), cursor-paginated `sync_msg`, 3-second burst-message debouncer, `send_msg`, and `service_state/trans` seamless human handoff.
- **FollowupJob**: A proactive coaching job scheduled by the AI (`schedule_followup`) or ops, executed via `pg-boss` (production Postgres) or local timer (PGlite). Respects the `48h / 5-msg` WeCom KF rule; when expired, alerts human ops in Feishu instead of failing blindly.

## 2. Core Engineering Invariants

1. **Zero Rigid Workflow Nodes**: Never hardcode branching intent flowcharts; all reasoning, multi-step retrieval, full-doc reading, memory updates, follow-up scheduling, and human escalation flow through the Agent's Tool-Use loop.
2. **Zero Internal Leak**: Raw Feishu internal chat messages are strictly isolated from customer retrieval. Only `approved` `QaEntry` rows and `KnowledgeDoc` rows matching the client's `allowedScopes` are ever returned to the Agent.
3. **Hard Tenant / Client Isolation**: Every `ClientMemory`, `Conversation`, and `FollowupJob` query MUST carry `WHERE client_id = $1`. One client can never read another client's profile or facts.
4. **WeCom KF Window & Handoff Safety**:
   - Never send AI replies when `conversation.mode === 'human_handoff'` or WeCom `service_state === 3`.
   - Always coalesce rapid burst messages (default 2.8s debounce) per `(openKfId, externalUserId)` and deduplicate inbound messages by `externalMsgId`.
   - Always check `windowExpiresAt` & `windowQuotaLeft > 0` before proactive `send_msg`; fall back to a Feishu ops wake-up alert when the 48h window has expired.
5. **Single Contract Source (`@companion/protocol`)**: All API DTOs, Agent tool schemas, and UI types come from Zod definitions in `packages/protocol`.
6. **Zero-Docker Local Parity**: Production runs on ParadeDB (`PostgreSQL 16 + pgvector + pg_search`) + `pg-boss`; local dev & CI tests run seamlessly on embedded `@electric-sql/pglite` (real PostgreSQL + real `pgvector` in-process) using the exact same SQL migrations and queries.
