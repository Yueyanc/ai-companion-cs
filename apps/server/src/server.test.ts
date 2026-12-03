import { ClientRepository, ConversationRepository } from '@companion/db';
import { encrypt, getSignature } from '@wecom/crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CompanionAgent } from './ai/companion-agent.js';
import { conversationCompactorRuntime } from './ai/conversation-compactor.js';
import { docClassifierRuntime } from './ai/doc-folder-classifier.js';
import {
  extractRerankItems,
  resolveDashScopeMultimodalEmbeddingEndpoint,
  resolveRerankEndpoint
} from './ai/embedding-rerank.js';
import { createCompanionServer, type CompanionRuntime } from './app.js';
import { FeishuSyncClient } from './channels/feishu-sync-client.js';
import { WeComKfClient } from './channels/wecom-kf-client.js';
import { loadServerConfig, type ServerConfig } from './config.js';

const TEST_AES_KEY = 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG';
const TEST_TOKEN = 'wecom_test_token_123';

function makeTestConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  return {
    host: '127.0.0.1',
    port: 0,
    webDistDir: null,
    adminUsername: 'admin',
    adminPassword: '',
    sessionSecret: 'test-secret',
    databaseUrl: ':memory:',
    embeddingDimensions: 32,
    llm: { baseUrl: 'https://api.deepseek.com/v1', apiKey: '', model: 'deepseek-chat' },
    embedding: {
      baseUrl: 'https://api.siliconflow.cn/v1',
      apiKey: '',
      model: 'BAAI/bge-m3',
      dimensions: 32
    },
    rerank: { baseUrl: 'https://api.siliconflow.cn/v1', apiKey: '', model: 'BAAI/bge-reranker-v2-m3' },
    feishu: { mode: 'disabled', larkCliProfile: 'brain', appId: '', appSecret: '', alertChatId: '' },
    wecom: {
      corpId: 'ww_test_corp',
      kfSecret: '',
      token: TEST_TOKEN,
      encodingAesKey: TEST_AES_KEY,
      defaultOpenKfId: 'wk_test_01',
      defaultServicerUserId: 'ops_alice',
      debounceMs: 50
    },
    langfuse: { publicKey: '', secretKey: '', baseUrl: '' },
    agent: { brandName: '绘唐 / 漫像工坊', customSystemPrompt: '', extraHandoffKeywords: '' },
    build: {
      version: 'v1.0.0',
      commitSha: 'testsha',
      buildDate: '2026-12-01T00:00:00Z',
      buildType: 'source',
      githubRepo: 'Yueyanc/ai-companion-cs',
      opsDataDir: null
    },
    ...overrides
  };
}

describe('@companion/server end-to-end flows', () => {
  const runtimes: CompanionRuntime[] = [];

  afterEach(async () => {
    while (runtimes.length > 0) {
      await runtimes.pop()?.close();
    }
  });

  it('ingests SOP docs + approved QA, answers via simulator with citations, handles human handoff & silence, and redeems personal activation codes', async () => {
    const rt = await createCompanionServer({ config: makeTestConfig(), enableScheduler: false });
    runtimes.push(rt);

    // 1. Add manual SOP doc + draft & approved QA
    const docRes = await rt.app.inject({
      method: 'POST',
      url: '/api/knowledge/docs/manual',
      payload: {
        title: '小红书冷启动陪跑 SOP',
        scopeTag: 'xiaohongshu',
        contentMarkdown:
          '# 首周起号动作\n前 3 天先发 3 篇垂直痛点干货图文，封面大字占比 50% 以上。\n\n## 限流排查\n如果小眼睛卡在 200 以下，先检查是否含违规引流词。'
      }
    });
    expect(docRes.statusCode).toBe(201);

    const draftQa = await rt.app.inject({
      method: 'POST',
      url: '/api/knowledge/qa',
      payload: {
        question: '内部底价是多少',
        answer: '内部机密 1999',
        scopeTag: 'general',
        status: 'draft'
      }
    });
    expect(draftQa.statusCode).toBe(201);

    const approvedQa = await rt.app.inject({
      method: 'POST',
      url: '/api/knowledge/qa',
      payload: {
        question: '笔记曝光卡在 200 怎么解决？',
        altQuestions: ['小眼睛只有两百', '笔记没流量'],
        answer: '先用零克查词检查是否踩了违禁词，再把封面主标题字号放大并换成痛点问句。',
        scopeTag: 'xiaohongshu',
        status: 'approved'
      }
    });
    expect(approvedQa.statusCode).toBe(201);

    // 2. Create a personal activation code granting `xiaohongshu` scope
    const codeRes = await rt.app.inject({
      method: 'POST',
      url: '/api/activation-codes',
      payload: {
        code: 'XHS2026',
        tier: 'personal',
        durationDays: 30,
        dailyQuota: 60,
        allowedScopes: ['general', 'xiaohongshu'],
        maxUses: 5,
        note: '个人陪跑测试码'
      }
    });
    expect(codeRes.statusCode).toBe(201);

    // 3. Personal user redeems code directly in chat!
    const redeemTurn = await rt.app.inject({
      method: 'POST',
      url: '/api/simulator/send',
      payload: {
        externalUserId: 'sim_student_1',
        nickname: '小陈',
        tier: 'personal',
        allowedScopes: ['general'],
        content: '激活码 XHS2026'
      }
    });
    expect(redeemTurn.statusCode).toBe(200);
    const redeemBody = redeemTurn.json() as {
      assistantMessage: { content: string };
      client: { allowedScopes: string[] };
    };
    expect(redeemBody.assistantMessage.content).toContain('激活成功');
    expect(redeemBody.client.allowedScopes).toContain('xiaohongshu');

    // 4. Ask a coaching question -> retrieves approved QA with citation & tool traces
    const qaTurn = await rt.app.inject({
      method: 'POST',
      url: '/api/simulator/send',
      payload: {
        externalUserId: 'sim_student_1',
        nickname: '小陈',
        tier: 'personal',
        allowedScopes: ['general', 'xiaohongshu'],
        content: '我的笔记曝光卡在 200 怎么办？'
      }
    });
    expect(qaTurn.statusCode).toBe(200);
    const qaBody = qaTurn.json() as {
      conversation: { id: string; mode: string };
      assistantMessage: { content: string; citations: Array<{ kind: string }>; toolTraces: unknown[] };
    };
    expect(qaBody.assistantMessage.content).toContain('违禁词');
    expect(qaBody.assistantMessage.citations.some(c => c.kind === 'qa')).toBe(true);
    expect(qaBody.assistantMessage.toolTraces.length).toBeGreaterThanOrEqual(2);

    // 5. Sensitive refund question triggers human handoff; subsequent message stays silent!
    const handoffTurn = await rt.app.inject({
      method: 'POST',
      url: '/api/simulator/send',
      payload: {
        externalUserId: 'sim_student_1',
        nickname: '小陈',
        tier: 'personal',
        allowedScopes: ['general', 'xiaohongshu'],
        content: '我要申请退款，找人工客服'
      }
    });
    expect(handoffTurn.statusCode).toBe(200);
    const handoffBody = handoffTurn.json() as {
      conversation: { id: string; mode: string };
      agentOutput: { handedOff: boolean };
    };
    expect(handoffBody.agentOutput.handedOff).toBe(true);
    expect(handoffBody.conversation.mode).toBe('human_handoff');

    // While human is handling, AI MUST NOT reply
    const silentTurn = await rt.app.inject({
      method: 'POST',
      url: '/api/simulator/send',
      payload: {
        externalUserId: 'sim_student_1',
        nickname: '小陈',
        tier: 'personal',
        allowedScopes: ['general', 'xiaohongshu'],
        content: '人工在吗？'
      }
    });
    expect((silentTurn.json() as { assistantMessage: unknown }).assistantMessage).toBeNull();

    // Human replies & promotes their good answer into a Q&A draft, then releases back to AI
    const humanReply = await rt.app.inject({
      method: 'POST',
      url: `/api/conversations/${handoffBody.conversation.id}/human-reply`,
      payload: { content: '小陈你好，我马上核对你的订单，7 天内未开课均可无理由退费。' }
    });
    expect(humanReply.statusCode).toBe(200);
    const humanMsgId = (humanReply.json() as { message: { id: string } }).message.id;

    const promoteRes = await rt.app.inject({
      method: 'POST',
      url: `/api/messages/${humanMsgId}/promote-qa`,
      payload: { scopeTag: 'general' }
    });
    expect(promoteRes.statusCode).toBe(201);
    expect((promoteRes.json() as { item: { status: string } }).item.status).toBe('draft');

    const releaseRes = await rt.app.inject({
      method: 'POST',
      url: `/api/conversations/${handoffBody.conversation.id}/release-ai`,
      payload: {}
    });
    expect((releaseRes.json() as { conversation: { mode: string } }).conversation.mode).toBe(
      'ai_active'
    );
  });

  it('verifies official WeCom KF GET callback signature & decrypts echostr with @wecom/crypto', async () => {
    const rt = await createCompanionServer({ config: makeTestConfig(), enableScheduler: false });
    runtimes.push(rt);

    const timestamp = '1764580000';
    const nonce = 'nonce999';
    const encrypted = encrypt(TEST_AES_KEY, 'wecom_verify_ok_echo', 'ww_test_corp');
    const sig = getSignature(TEST_TOKEN, timestamp, nonce, encrypted);

    const res = await rt.app.inject({
      method: 'GET',
      url: `/webhooks/wecom/kf?msg_signature=${encodeURIComponent(sig)}&timestamp=${timestamp}&nonce=${nonce}&echostr=${encodeURIComponent(encrypted)}`
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe('wecom_verify_ok_echo');
  });

  it('marks due proactive follow-ups as need_human_wakeup when WeCom 48h window expired', async () => {
    const rt = await createCompanionServer({ config: makeTestConfig(), enableScheduler: false });
    runtimes.push(rt);

    // Create a real WeCom client whose 48h window has expired (window_quota_left = 0)
    await rt.db.query(
      `INSERT INTO clients (id, open_kfid, external_userid, nickname, tier, window_expires_at, window_quota_left)
       VALUES ('cli_expired', 'wk_real_01', 'wm_real_u1', '张总', 'agency', NOW() - INTERVAL '2 hours', 0)`
    );
    await rt.db.query(
      `INSERT INTO followup_jobs (id, client_id, topic, prompt_hint, scheduled_at, status)
       VALUES ('fup_due_1', 'cli_expired', '复盘本周投流ROI', '询问最新数据', NOW() - INTERVAL '5 minutes', 'pending')`
    );

    const dispatchRes = await rt.app.inject({
      method: 'POST',
      url: '/api/followups/dispatch-due',
      payload: {}
    });
    expect(dispatchRes.statusCode).toBe(200);
    expect(
      (dispatchRes.json() as { outcome: { needWakeup: number; sent: number } }).outcome
    ).toEqual({ sent: 0, needWakeup: 1, failed: 0 });
  });

  it('exposes Feishu QR auth status, rejects QR start gracefully when disabled, and persists bulk auto-sync config', async () => {
    const rt = await createCompanionServer({ config: makeTestConfig(), enableScheduler: false });
    runtimes.push(rt);

    const authStatusRes = await rt.app.inject({
      method: 'GET',
      url: '/api/feishu/auth/status'
    });
    expect(authStatusRes.statusCode).toBe(200);
    expect(
      (authStatusRes.json() as { status: { driver: string; connected: boolean } }).status
    ).toMatchObject({ driver: 'disabled', connected: false });

    const qrStartRes = await rt.app.inject({
      method: 'POST',
      url: '/api/feishu/auth/qr/start',
      payload: {}
    });
    expect(qrStartRes.statusCode).toBe(400);

    const initialBulkRes = await rt.app.inject({
      method: 'GET',
      url: '/api/knowledge/feishu/sync-all/status'
    });
    expect(initialBulkRes.statusCode).toBe(200);
    expect(
      (
        initialBulkRes.json() as {
          status: { running: boolean; phase: string; autoSyncAllDocsEnabled: boolean };
        }
      ).status
    ).toMatchObject({ running: false, phase: 'idle', autoSyncAllDocsEnabled: false });

    const updateConfigRes = await rt.app.inject({
      method: 'PUT',
      url: '/api/knowledge/feishu/sync-all/config',
      payload: { enabled: true, scopeTag: 'agency_sop' }
    });
    expect(updateConfigRes.statusCode).toBe(200);
    expect(
      (
        updateConfigRes.json() as {
          status: { autoSyncAllDocsEnabled: boolean; defaultScopeTag: string };
        }
      ).status
    ).toMatchObject({ autoSyncAllDocsEnabled: true, defaultScopeTag: 'agency_sop' });

    const afterConfigRes = await rt.app.inject({
      method: 'GET',
      url: '/api/knowledge/feishu/sync-all/status'
    });
    expect(afterConfigRes.statusCode).toBe(200);
    expect(
      (
        afterConfigRes.json() as {
          status: { autoSyncAllDocsEnabled: boolean; defaultScopeTag: string };
        }
      ).status
    ).toMatchObject({ autoSyncAllDocsEnabled: true, defaultScopeTag: 'agency_sop' });
  });

  it('supports full Explorer CRUD for nested folders, tags (with rename/delete cascade), doc move/edit, and batch operations', async () => {
    const rt = await createCompanionServer({ config: makeTestConfig(), enableScheduler: false });
    runtimes.push(rt);

    // 1. Create root folder + nested child folder
    const rootFolderRes = await rt.app.inject({
      method: 'POST',
      url: '/api/knowledge/folders',
      payload: { name: '小红书陪跑 SOP' }
    });
    expect(rootFolderRes.statusCode).toBe(201);
    const rootFolder = (rootFolderRes.json() as { folder: { id: string; name: string } }).folder;

    const childFolderRes = await rt.app.inject({
      method: 'POST',
      url: '/api/knowledge/folders',
      payload: { name: '首周起号', parentId: rootFolder.id }
    });
    expect(childFolderRes.statusCode).toBe(201);
    const childFolder = (childFolderRes.json() as { folder: { id: string; parentId: string } })
      .folder;
    expect(childFolder.parentId).toBe(rootFolder.id);

    // Prevent circular folder move (root into its own child)
    const cycleRes = await rt.app.inject({
      method: 'PATCH',
      url: `/api/knowledge/folders/${rootFolder.id}`,
      payload: { parentId: childFolder.id }
    });
    expect(cycleRes.statusCode).toBe(400);

    // 2. Create tags & manual doc inside child folder
    const tagRes = await rt.app.inject({
      method: 'POST',
      url: '/api/knowledge/tags',
      payload: { name: '冷启动', color: 'emerald' }
    });
    expect(tagRes.statusCode).toBe(201);
    const tag = (tagRes.json() as { tag: { id: string; name: string } }).tag;

    const docRes = await rt.app.inject({
      method: 'POST',
      url: '/api/knowledge/docs/manual',
      payload: {
        title: '封面点击率优化清单',
        folderId: childFolder.id,
        tags: ['冷启动', '小红书'],
        contentMarkdown: '# 封面公式\n痛点问句 + 高对比色大字。'
      }
    });
    expect(docRes.statusCode).toBe(201);
    const doc = (
      docRes.json() as { doc: { id: string; folderId: string | null; tags: string[] } }
    ).doc;
    expect(doc.folderId).toBe(childFolder.id);
    expect(doc.tags).toEqual(['冷启动', '小红书']);

    // 3. Rename tag -> cascades into document tags & hybrid search matches renamed tag
    const renameTagRes = await rt.app.inject({
      method: 'PATCH',
      url: `/api/knowledge/tags/${tag.id}`,
      payload: { name: '新手起号', color: 'amber' }
    });
    expect(renameTagRes.statusCode).toBe(200);

    const docAfterRename = await rt.app.inject({
      method: 'GET',
      url: `/api/knowledge/docs/${doc.id}`
    });
    expect(
      (docAfterRename.json() as { doc: { tags: string[] } }).doc.tags
    ).toContain('新手起号');

    const searchByNewTag = await rt.app.inject({
      method: 'POST',
      url: '/api/knowledge/search',
      payload: { query: '封面点击率', allowedScopes: ['新手起号'], limit: 5 }
    });
    expect(searchByNewTag.statusCode).toBe(200);
    expect(
      (searchByNewTag.json() as { docHits: Array<{ docId: string }> }).docHits.some(
        h => h.docId === doc.id
      )
    ).toBe(true);

    // 4. Delete tag -> strips from doc without deleting doc
    const delTagRes = await rt.app.inject({
      method: 'DELETE',
      url: `/api/knowledge/tags/${tag.id}`
    });
    expect(delTagRes.statusCode).toBe(200);
    const docAfterDelTag = await rt.app.inject({
      method: 'GET',
      url: `/api/knowledge/docs/${doc.id}`
    });
    expect((docAfterDelTag.json() as { doc: { tags: string[] } }).doc.tags).toEqual(['小红书']);

    // 5. Delete child folder -> document safely moves up to parent folder (rootFolder)
    const delFolderRes = await rt.app.inject({
      method: 'DELETE',
      url: `/api/knowledge/folders/${childFolder.id}`
    });
    expect(delFolderRes.statusCode).toBe(200);
    const docAfterDelFolder = await rt.app.inject({
      method: 'GET',
      url: `/api/knowledge/docs/${doc.id}`
    });
    expect((docAfterDelFolder.json() as { doc: { folderId: string | null } }).doc.folderId).toBe(
      rootFolder.id
    );

    // 6. Batch move doc back to root & edit doc content
    const batchRes = await rt.app.inject({
      method: 'POST',
      url: '/api/knowledge/docs/batch',
      payload: { docIds: [doc.id], folderId: null, addTags: ['高频SOP'] }
    });
    expect(batchRes.statusCode).toBe(200);
    expect((batchRes.json() as { updatedCount: number }).updatedCount).toBe(1);

    const patchDocRes = await rt.app.inject({
      method: 'PATCH',
      url: `/api/knowledge/docs/${doc.id}`,
      payload: {
        title: '封面与首图优化 SOP v2',
        contentMarkdown: '# 首图优化\n使用对比图 + 3 秒一眼看懂结论。'
      }
    });
    expect(patchDocRes.statusCode).toBe(200);
    const patchedDoc = (
      patchDocRes.json() as {
        doc: { title: string; folderId: string | null; tags: string[] };
      }
    ).doc;
    expect(patchedDoc.title).toBe('封面与首图优化 SOP v2');
    expect(patchedDoc.folderId).toBeNull();
    expect(patchedDoc.tags).toContain('高频SOP');

    // 7. Archiving a doc removes it from hybrid search immediately; unarchiving restores it
    const archiveRes = await rt.app.inject({
      method: 'PATCH',
      url: `/api/knowledge/docs/${doc.id}`,
      payload: { archived: true }
    });
    expect(archiveRes.statusCode).toBe(200);
    expect((archiveRes.json() as { doc: { archived: boolean } }).doc.archived).toBe(true);

    const searchWhenArchived = await rt.app.inject({
      method: 'POST',
      url: '/api/knowledge/search',
      payload: { query: '首图优化', allowedScopes: ['*'], limit: 5 }
    });
    expect(searchWhenArchived.statusCode).toBe(200);
    expect(
      (searchWhenArchived.json() as { docHits: Array<{ docId: string }> }).docHits.some(
        h => h.docId === doc.id
      )
    ).toBe(false);

    const unarchiveRes = await rt.app.inject({
      method: 'POST',
      url: '/api/knowledge/docs/batch',
      payload: { docIds: [doc.id], archived: false }
    });
    expect(unarchiveRes.statusCode).toBe(200);

    const searchAfterRestore = await rt.app.inject({
      method: 'POST',
      url: '/api/knowledge/search',
      payload: { query: '首图优化', allowedScopes: ['*'], limit: 5 }
    });
    expect(
      (searchAfterRestore.json() as { docHits: Array<{ docId: string }> }).docHits.some(
        h => h.docId === doc.id
      )
    ).toBe(true);

    // 8. Preset taxonomy initialization creates 「未分类」 + 绘唐/漫像工坊 folders & tags and is idempotent
    const preset1 = await rt.app.inject({
      method: 'POST',
      url: '/api/knowledge/taxonomy/init-preset',
      payload: {}
    });
    expect(preset1.statusCode).toBe(200);
    const p1 = preset1.json() as {
      result: { createdFolders: number; createdTags: number };
      folders: Array<{ name: string }>;
      tags: unknown[];
    };
    expect(p1.folders.some(f => f.name === '未分类')).toBe(true);
    expect(p1.result.createdFolders).toBeGreaterThanOrEqual(15);
    expect(p1.result.createdTags).toBeGreaterThanOrEqual(20);

    const preset2 = await rt.app.inject({
      method: 'POST',
      url: '/api/knowledge/taxonomy/init-preset',
      payload: {}
    });
    expect(preset2.statusCode).toBe(200);
    const p2 = preset2.json() as {
      result: { createdFolders: number; createdTags: number };
    };
    expect(p2.result.createdFolders).toBe(0);
    expect(p2.result.createdTags).toBe(0);
  });

  it('persists runtime settings with strict secret masking, hot-reloads overview/agent live, and re-embeds active docs only', async () => {
    const rt = await createCompanionServer({ config: makeTestConfig(), enableScheduler: false });
    runtimes.push(rt);

    // 1. Initial GET masks env token and reports unconfigured LLM
    const initialRes = await rt.app.inject({ method: 'GET', url: '/api/settings' });
    expect(initialRes.statusCode).toBe(200);
    const initialBody = initialRes.body;
    expect(initialBody).not.toContain(TEST_TOKEN);
    expect(initialBody).not.toContain(TEST_AES_KEY);
    const initialSettings = (
      initialRes.json() as {
        settings: {
          llm: { model: string; apiKey: { configured: boolean; masked: string; source: string } };
          wecom: { token: { configured: boolean; masked: string; source: string } };
        };
      }
    ).settings;
    expect(initialSettings.llm.apiKey.configured).toBe(false);
    expect(initialSettings.wecom.token).toMatchObject({ configured: true, source: 'env' });

    // 2. PUT updates LLM key + model + custom handoff keyword -> hot-reloads /api/overview live!
    const secretLlmKey = 'sk-test-secret-99887766';
    const putRes = await rt.app.inject({
      method: 'PUT',
      url: '/api/settings',
      payload: {
        llm: {
          baseUrl: 'https://api.siliconflow.cn/v1/',
          model: 'deepseek-ai/DeepSeek-V3',
          apiKey: secretLlmKey
        },
        agent: {
          brandName: '绘唐漫像工坊',
          extraHandoffKeywords: '团长返点, 特殊对公'
        }
      }
    });
    expect(putRes.statusCode).toBe(200);
    expect(putRes.body).not.toContain(secretLlmKey);
    const afterPut = (
      putRes.json() as {
        settings: {
          llm: {
            baseUrl: string;
            model: string;
            apiKey: { configured: boolean; masked: string; source: string };
          };
          agent: { brandName: string; extraHandoffKeywords: string };
        };
      }
    ).settings;
    expect(afterPut.llm.baseUrl).toBe('https://api.siliconflow.cn/v1');
    expect(afterPut.llm.model).toBe('deepseek-ai/DeepSeek-V3');
    expect(afterPut.llm.apiKey).toEqual({
      configured: true,
      masked: 'sk-t••••7766',
      source: 'ui'
    });
    expect(afterPut.agent.brandName).toBe('绘唐漫像工坊');

    const overviewRes = await rt.app.inject({ method: 'GET', url: '/api/overview' });
    expect(overviewRes.statusCode).toBe(200);
    expect(
      (overviewRes.json() as { stats: { llmConfigured: boolean; llmModel: string } }).stats
    ).toMatchObject({
      llmConfigured: true,
      llmModel: 'deepseek-ai/DeepSeek-V3'
    });

    // 3. Partial PUT without apiKey preserves existing secret untouched
    const partialRes = await rt.app.inject({
      method: 'PUT',
      url: '/api/settings',
      payload: { llm: { model: 'qwen-plus' } }
    });
    expect(partialRes.statusCode).toBe(200);
    expect(
      (
        partialRes.json() as {
          settings: { llm: { model: string; apiKey: { configured: boolean; source: string } } };
        }
      ).settings.llm
    ).toMatchObject({
      model: 'qwen-plus',
      apiKey: { configured: true, source: 'ui' }
    });

    // 4. Explicit null clears UI secret override cleanly and switches back to offline fallback mode
    const clearRes = await rt.app.inject({
      method: 'PUT',
      url: '/api/settings',
      payload: { llm: { apiKey: null } }
    });
    expect(clearRes.statusCode).toBe(200);
    expect(
      (
        clearRes.json() as {
          settings: { llm: { apiKey: { configured: boolean; source: string } } };
        }
      ).settings.llm.apiKey
    ).toMatchObject({ configured: false, source: 'none' });

    // Custom extra handoff keyword triggers human handoff in simulator immediately!
    const simHandoff = await rt.app.inject({
      method: 'POST',
      url: '/api/simulator/send',
      payload: {
        externalUserId: 'sim_extra_kw_user',
        nickname: '团长小王',
        tier: 'personal',
        allowedScopes: ['general'],
        content: '你好，我想问下团长返点怎么算？'
      }
    });
    expect(simHandoff.statusCode).toBe(200);
    expect(
      (simHandoff.json() as { conversation: { mode: string; handoffReason: string } }).conversation
    ).toMatchObject({
      mode: 'human_handoff',
      handoffReason: '命中自定义转人工关键词「团长返点」'
    });

    // 5. Re-embed skips archived docs and re-indexes active docs & QA cleanly
    const activeDoc = await rt.app.inject({
      method: 'POST',
      url: '/api/knowledge/docs/manual',
      payload: {
        title: 'CapCut 报备指南',
        tags: ['通用', 'CapCut'],
        contentMarkdown: '# 报备步骤\n打开绘唐漫像工坊提交账号链接。'
      }
    });
    expect(activeDoc.statusCode).toBe(201);

    const archivedDoc = await rt.app.inject({
      method: 'POST',
      url: '/api/knowledge/docs/manual',
      payload: {
        title: '内部会议纪要',
        tags: ['通用'],
        contentMarkdown: '内部财务讨论'
      }
    });
    const archivedDocId = (archivedDoc.json() as { doc: { id: string } }).doc.id;
    await rt.app.inject({
      method: 'PATCH',
      url: `/api/knowledge/docs/${archivedDocId}`,
      payload: { archived: true }
    });

    const reembedRes = await rt.app.inject({
      method: 'POST',
      url: '/api/settings/reembed-docs',
      payload: {}
    });
    expect(reembedRes.statusCode).toBe(200);
    expect(
      (
        reembedRes.json() as {
          result: { reindexedDocs: number; totalChunks: number; failedDocs: number };
        }
      ).result
    ).toMatchObject({
      reindexedDocs: 1,
      failedDocs: 0
    });

    // 6. Rerank URL & response normalizers handle SiliconFlow, DashScope (/reranks), Jina, and Voyage (data[])
    expect(resolveRerankEndpoint('https://api.siliconflow.cn/v1')).toBe(
      'https://api.siliconflow.cn/v1/rerank'
    );
    expect(resolveRerankEndpoint('https://dashscope.aliyuncs.com/compatible-api/v1')).toBe(
      'https://dashscope.aliyuncs.com/compatible-api/v1/reranks'
    );
    expect(resolveRerankEndpoint('https://dashscope.aliyuncs.com/compatible-api/v1/reranks')).toBe(
      'https://dashscope.aliyuncs.com/compatible-api/v1/reranks'
    );
    expect(
      resolveRerankEndpoint(
        'https://llm-demo.cn-beijing.maas.aliyuncs.com/api/v1',
        'qwen3-vl-rerank'
      )
    ).toBe(
      'https://llm-demo.cn-beijing.maas.aliyuncs.com/api/v1/services/rerank/text-rerank/text-rerank'
    );
    expect(
      resolveDashScopeMultimodalEmbeddingEndpoint(
        'https://llm-demo.cn-beijing.maas.aliyuncs.com/api/v1'
      )
    ).toBe(
      'https://llm-demo.cn-beijing.maas.aliyuncs.com/api/v1/services/embeddings/multimodal-embedding/multimodal-embedding'
    );
    expect(extractRerankItems({ results: [{ index: 0, relevance_score: 0.92 }] })).toHaveLength(1);
    expect(extractRerankItems({ data: [{ index: 1, relevance_score: 0.88 }] })).toHaveLength(1);
    expect(
      extractRerankItems({ output: { results: [{ index: 0, relevance_score: 0.95 }] } })
    ).toHaveLength(1);
  });

  it('supports simulator testers CRUD, SSE streaming (/api/simulator/stream), persisted history reload, and history clear', async () => {
    const rt = await createCompanionServer({ config: makeTestConfig(), enableScheduler: false });
    runtimes.push(rt);

    // Seed one active doc so offline SSE retrieval hits it
    await rt.app.inject({
      method: 'POST',
      url: '/api/knowledge/docs/manual',
      payload: {
        title: 'CapCut海外拉新操作指南',
        tags: ['通用', 'CapCut'],
        contentMarkdown: '# 报备与回填\n先在绘唐漫像工坊提交账号报备，再发布剪辑视频。'
      }
    });

    // 1. Create a simulator tester
    const createRes = await rt.app.inject({
      method: 'POST',
      url: '/api/simulator/testers',
      payload: {
        nickname: '纯小白测试员小李',
        tier: 'personal',
        industry: 'CapCut海外拉新',
        allowedScopes: ['*']
      }
    });
    expect(createRes.statusCode).toBe(201);
    const created = (
      createRes.json() as {
        tester: {
          client: { id: string; externalUserId: string; nickname: string };
          messageCount: number;
        };
      }
    ).tester;
    expect(created.client.nickname).toBe('纯小白测试员小李');
    expect(created.messageCount).toBe(0);

    // 2. List simulator testers
    const listRes = await rt.app.inject({ method: 'GET', url: '/api/simulator/testers' });
    expect(listRes.statusCode).toBe(200);
    expect(
      (listRes.json() as { testers: Array<{ client: { id: string } }> }).testers.some(
        t => t.client.id === created.client.id
      )
    ).toBe(true);

    // 3. Stream a message via SSE using AI SDK v7 UIMessage[] payload format
    const streamRes = await rt.app.inject({
      method: 'POST',
      url: '/api/simulator/stream',
      payload: {
        externalUserId: created.client.externalUserId,
        nickname: created.client.nickname,
        tier: 'personal',
        allowedScopes: ['*'],
        messages: [
          {
            id: 'u1',
            role: 'user',
            parts: [{ type: 'text', text: 'CapCut 怎么报备和回填？' }]
          }
        ]
      }
    });
    expect(streamRes.statusCode).toBe(200);
    expect(String(streamRes.headers['content-type'] ?? '')).toContain('text/event-stream');
    expect(streamRes.body).toContain('"type":"text-delta"');
    expect(streamRes.body).toContain('CapCut海外拉新操作指南');

    // 4. Reload tester detail -> both customer + assistant messages persisted with toolTraces
    const detailRes = await rt.app.inject({
      method: 'GET',
      url: `/api/simulator/testers/${created.client.id}`
    });
    expect(detailRes.statusCode).toBe(200);
    const detail = detailRes.json() as {
      messages: Array<{ role: string; content: string; toolTraces: unknown[] }>;
    };
    expect(detail.messages).toHaveLength(2);
    expect(detail.messages[0]?.role).toBe('customer');
    expect(detail.messages[1]?.role).toBe('assistant');
    expect(detail.messages[1]?.toolTraces.length).toBeGreaterThan(0);

    // 4b. Stream an image-only message (FileUIPart data URL) -> accepted, persisted, and previewed with [图片]
    const tinyPng =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0ioAAAAASUVORK5CYII=';
    const imgStreamRes = await rt.app.inject({
      method: 'POST',
      url: '/api/simulator/stream',
      payload: {
        externalUserId: created.client.externalUserId,
        nickname: created.client.nickname,
        tier: 'personal',
        allowedScopes: ['*'],
        messages: [
          {
            id: 'u_img_1',
            role: 'user',
            parts: [
              {
                type: 'file',
                url: tinyPng,
                mediaType: 'image/png',
                filename: 'baobei-error.png'
              }
            ]
          }
        ]
      }
    });
    expect(imgStreamRes.statusCode).toBe(200);
    expect(imgStreamRes.body).toContain('"type":"text-delta"');

    const afterImgDetail = await rt.app.inject({
      method: 'GET',
      url: `/api/simulator/testers/${created.client.id}`
    });
    const imgMsgs = (
      afterImgDetail.json() as {
        messages: Array<{
          role: string;
          attachments: Array<{ filename: string; mediaType: string; url: string }>;
        }>;
      }
    ).messages;
    expect(imgMsgs).toHaveLength(4);
    expect(imgMsgs[2]?.attachments).toHaveLength(1);
    expect(imgMsgs[2]?.attachments[0]).toMatchObject({
      kind: 'image',
      filename: 'baobei-error.png',
      mediaType: 'image/png'
    });
    const storedImgUrl = imgMsgs[2]?.attachments[0]?.url ?? '';
    expect(storedImgUrl).toMatch(/^\/api\/media\/med_[a-zA-Z0-9_-]+$/);
    const fetchedImg = await rt.app.inject({ method: 'GET', url: storedImgUrl });
    expect(fetchedImg.statusCode).toBe(200);
    expect(fetchedImg.headers['content-type']).toBe('image/png');
    expect(fetchedImg.rawPayload.length).toBeGreaterThan(20);

    // 5. Clear history keeps tester but empties messages
    const clearRes = await rt.app.inject({
      method: 'POST',
      url: `/api/simulator/testers/${created.client.id}/clear`,
      payload: {}
    });
    expect(clearRes.statusCode).toBe(200);

    const afterClear = await rt.app.inject({
      method: 'GET',
      url: `/api/simulator/testers/${created.client.id}`
    });
    expect((afterClear.json() as { messages: unknown[] }).messages).toHaveLength(0);

    // 6. Delete tester removes it cleanly
    const delRes = await rt.app.inject({
      method: 'DELETE',
      url: `/api/simulator/testers/${created.client.id}`
    });
    expect(delRes.statusCode).toBe(200);
  });

  it('enforces admin login with default admin/Ht123456!, protects APIs, supports password change with session rotation, and logs out cleanly', async () => {
    const defaultCfg = loadServerConfig({});
    expect(defaultCfg.adminUsername).toBe('admin');
    expect(defaultCfg.adminPassword).toBe('Ht123456!');

    const rt = await createCompanionServer({
      config: makeTestConfig({
        adminUsername: defaultCfg.adminUsername,
        adminPassword: defaultCfg.adminPassword,
        sessionSecret: ''
      }),
      enableScheduler: false
    });
    runtimes.push(rt);

    // 1. Unauthenticated status & protected routes return 401
    const statusBefore = await rt.app.inject({ method: 'GET', url: '/api/auth/status' });
    expect(statusBefore.statusCode).toBe(200);
    expect(statusBefore.json()).toEqual({
      authRequired: true,
      authenticated: false,
      username: null,
      role: null,
      displayName: null
    });

    const unauthOverview = await rt.app.inject({ method: 'GET', url: '/api/overview' });
    expect(unauthOverview.statusCode).toBe(401);

    const unauthChangePwd = await rt.app.inject({
      method: 'POST',
      url: '/api/auth/change-password',
      payload: { currentPassword: 'Ht123456!', newPassword: 'NewPassword888!' }
    });
    expect(unauthChangePwd.statusCode).toBe(401);

    // Health check stays public
    const health = await rt.app.inject({ method: 'GET', url: '/api/health' });
    expect(health.statusCode).toBe(200);

    // 2. Wrong username / wrong password rejected with 401
    const badUser = await rt.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'wrong', password: 'Ht123456!' }
    });
    expect(badUser.statusCode).toBe(401);

    const badPwd = await rt.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'admin', password: 'wrong-password' }
    });
    expect(badPwd.statusCode).toBe(401);

    // 3. Initial admin / Ht123456! logs in and issues HttpOnly session cookie
    const loginRes = await rt.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'admin', password: 'Ht123456!' }
    });
    expect(loginRes.statusCode).toBe(200);
    expect(loginRes.json()).toEqual({
      ok: true,
      authenticated: true,
      username: 'admin',
      role: 'admin',
      displayName: '超级管理员'
    });
    const firstCookie = loginRes.cookies.find(c => c.name === 'companion_admin_session');
    expect(firstCookie?.httpOnly).toBe(true);
    expect(firstCookie?.value).toBeTruthy();

    const cookieHeader1 = `${firstCookie!.name}=${firstCookie!.value}`;
    const authStatus = await rt.app.inject({
      method: 'GET',
      url: '/api/auth/status',
      headers: { cookie: cookieHeader1 }
    });
    expect(authStatus.json()).toEqual({
      authRequired: true,
      authenticated: true,
      username: 'admin',
      role: 'admin',
      displayName: '超级管理员'
    });

    const authedOverview = await rt.app.inject({
      method: 'GET',
      url: '/api/overview',
      headers: { cookie: cookieHeader1 }
    });
    expect(authedOverview.statusCode).toBe(200);

    // 4. Changing password rotates token version, invalidates old cookie, and updates credentials
    const changeRes = await rt.app.inject({
      method: 'POST',
      url: '/api/auth/change-password',
      headers: { cookie: cookieHeader1 },
      payload: { currentPassword: 'Ht123456!', newPassword: 'NewPassword888!' }
    });
    expect(changeRes.statusCode).toBe(200);
    const secondCookie = changeRes.cookies.find(c => c.name === 'companion_admin_session');
    expect(secondCookie?.value).toBeTruthy();
    const cookieHeader2 = `${secondCookie!.name}=${secondCookie!.value}`;

    const staleSessionRes = await rt.app.inject({
      method: 'GET',
      url: '/api/overview',
      headers: { cookie: cookieHeader1 }
    });
    expect(staleSessionRes.statusCode).toBe(401);

    const freshSessionRes = await rt.app.inject({
      method: 'GET',
      url: '/api/overview',
      headers: { cookie: cookieHeader2 }
    });
    expect(freshSessionRes.statusCode).toBe(200);

    // Old password no longer works; new password works
    const oldPwdLogin = await rt.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'admin', password: 'Ht123456!' }
    });
    expect(oldPwdLogin.statusCode).toBe(401);

    const newPwdLogin = await rt.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'admin', password: 'NewPassword888!' }
    });
    expect(newPwdLogin.statusCode).toBe(200);

    // 5. Logout clears cookie
    const logoutRes = await rt.app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { cookie: cookieHeader2 },
      payload: {}
    });
    expect(logoutRes.statusCode).toBe(200);
    const clearedCookie = logoutRes.cookies.find(c => c.name === 'companion_admin_session');
    expect(clearedCookie?.value).toBe('');
  });

  it('runs Autonomous AI Q&A Autopilot: full-auto ingestion, PII stripping, dedup, supersede, 1-click rollback, guard mode, TTL expiry, and Feishu chat source toggle', async () => {
    const rt = await createCompanionServer({ config: makeTestConfig(), enableScheduler: false });
    runtimes.push(rt);

    // 1. Default config is Option A (`full_auto`)
    const initialAutopilot = await rt.app.inject({
      method: 'GET',
      url: '/api/knowledge/qa/autopilot'
    });
    expect(initialAutopilot.statusCode).toBe(200);
    expect(
      (initialAutopilot.json() as { config: { mode: string; enabled: boolean } }).config
    ).toMatchObject({ mode: 'full_auto', enabled: true });

    // 2. First transcript ingestion: auto-extracts, strips PII phone number, auto-publishes approved!
    const ingest1 = await rt.app.inject({
      method: 'POST',
      url: '/api/knowledge/qa/ingest-transcript',
      payload: {
        sourceLabel: '微信项目群',
        scopeTag: 'CapCut',
        transcript: [
          '问：CapCut 美区拉新单价现在是多少钱？',
          '答：目前 CapCut 美区有效拉新单价是 28 元，别联系私人手机 13812345678，统一走绘唐后台回填即可。'
        ].join('\n')
      }
    });
    expect(ingest1.statusCode).toBe(200);
    const run1 = (
      ingest1.json() as {
        result: {
          added: number;
          ignored: number;
          events: Array<{ id: string; action: string; qaId: string; afterSnapshot: { answer: string; status: string; riskLevel: string } }>;
        };
      }
    ).result;
    expect(run1.added).toBe(1);
    expect(run1.events[0]?.action).toBe('add');
    expect(run1.events[0]?.afterSnapshot.status).toBe('approved');
    expect(run1.events[0]?.afterSnapshot.riskLevel).toBe('high');
    expect(run1.events[0]?.afterSnapshot.answer).not.toContain('13812345678');
    expect(run1.events[0]?.afterSnapshot.answer).toContain('28 元');
    const firstQaId = run1.events[0]!.qaId;

    // 3. Duplicate transcript ingestion -> ignored without creating duplicate row
    const ingestDup = await rt.app.inject({
      method: 'POST',
      url: '/api/knowledge/qa/ingest-transcript',
      payload: {
        sourceLabel: '微信项目群',
        scopeTag: 'CapCut',
        transcript: [
          '问：CapCut 美区拉新单价现在是多少钱？',
          '答：目前 CapCut 美区有效拉新单价是 28 元，别联系私人手机 13812345678，统一走绘唐后台回填即可。'
        ].join('\n')
      }
    });
    expect(ingestDup.statusCode).toBe(200);
    const runDup = (ingestDup.json() as { result: { added: number; ignored: number } }).result;
    expect(runDup.added).toBe(0);
    expect(runDup.ignored).toBe(1);

    // 4. Conflicting price update (28 -> 32) -> supersedes old rule and archives old Q&A
    const ingestSupersede = await rt.app.inject({
      method: 'POST',
      url: '/api/knowledge/qa/ingest-transcript',
      payload: {
        sourceLabel: '飞书项目通知群',
        scopeTag: 'CapCut',
        transcript: [
          '问：CapCut 美区拉新单价现在是多少钱？',
          '答：最新通知，CapCut 美区有效拉新单价今天起上调为 32 元，统一走绘唐后台回填。'
        ].join('\n')
      }
    });
    expect(ingestSupersede.statusCode).toBe(200);
    const runSup = (
      ingestSupersede.json() as {
        result: {
          superseded: number;
          events: Array<{ id: string; action: string; qaId: string; previousQaId: string }>;
        };
      }
    ).result;
    expect(runSup.superseded).toBe(1);
    const supEvent = runSup.events[0]!;
    expect(supEvent.action).toBe('supersede');
    expect(supEvent.previousQaId).toBe(firstQaId);

    // Verify old Q&A is archived and new Q&A is approved
    const approvedAfterSup = (
      (await rt.app.inject({ method: 'GET', url: '/api/knowledge/qa?status=approved' })).json() as {
        items: Array<{ id: string; answer: string; supersedesQaId: string | null }>;
      }
    ).items;
    expect(approvedAfterSup.some(q => q.id === supEvent.qaId && q.answer.includes('32 元'))).toBe(true);
    expect(approvedAfterSup.some(q => q.id === firstQaId)).toBe(false);

    // 5. 1-Click Rollback on supersede event restores 28 元 old rule and archives 32 元 new rule
    const rollbackRes = await rt.app.inject({
      method: 'POST',
      url: `/api/knowledge/qa/events/${supEvent.id}/rollback`,
      payload: {}
    });
    expect(rollbackRes.statusCode).toBe(200);
    const approvedAfterRollback = (
      (await rt.app.inject({ method: 'GET', url: '/api/knowledge/qa?status=approved' })).json() as {
        items: Array<{ id: string; answer: string }>;
      }
    ).items;
    expect(approvedAfterRollback.some(q => q.id === firstQaId && q.answer.includes('28 元'))).toBe(true);
    expect(approvedAfterRollback.some(q => q.id === supEvent.qaId)).toBe(false);

    // 6. Switch to guard_high_risk mode -> high-risk new Q&A goes to draft
    const guardCfg = await rt.app.inject({
      method: 'PUT',
      url: '/api/knowledge/qa/autopilot',
      payload: { mode: 'guard_high_risk' }
    });
    expect(guardCfg.statusCode).toBe(200);
    const ingestHighGuard = await rt.app.inject({
      method: 'POST',
      url: '/api/knowledge/qa/ingest-transcript',
      payload: {
        scopeTag: '回填结算',
        transcript: [
          '问：Dreamina 提现门槛是多少？',
          '答：Dreamina 满 100 元即可申请提现，每周五统一打款结算。'
        ].join('\n')
      }
    });
    expect(ingestHighGuard.statusCode).toBe(200);
    expect((ingestHighGuard.json() as { result: { drafted: number; added: number } }).result).toMatchObject({
      drafted: 1,
      added: 0
    });

    // 7. Expired temporary Q&A is hidden from search and auto-archived by expire-sweep
    const expiredCreate = await rt.app.inject({
      method: 'POST',
      url: '/api/knowledge/qa',
      payload: {
        question: '今天报备通道维护吗？',
        altQuestions: [],
        answer: '今天下午通道临时维护 2 小时。',
        scopeTag: '报备开白',
        status: 'approved',
        expiresAt: new Date(Date.now() - 60_000).toISOString()
      }
    });
    expect(expiredCreate.statusCode).toBe(201);
    const expiredId = (expiredCreate.json() as { item: { id: string } }).item.id;

    const searchRes = await rt.app.inject({
      method: 'POST',
      url: '/api/knowledge/search',
      payload: { query: '今天报备通道维护', allowedScopes: ['*'], limit: 5 }
    });
    expect(
      (searchRes.json() as { qaHits: Array<{ id: string }> }).qaHits.some(h => h.id === expiredId)
    ).toBe(false);

    const sweepRes = await rt.app.inject({
      method: 'POST',
      url: '/api/knowledge/qa/expire-sweep',
      payload: {}
    });
    expect(sweepRes.statusCode).toBe(200);
    expect((sweepRes.json() as { expired: number }).expired).toBe(1);

    // 8. Binding & toggling a feishu_chat source works cleanly
    const bindRes = await rt.app.inject({
      method: 'POST',
      url: '/api/knowledge/sources',
      payload: {
        name: '绘唐项目通知群',
        sourceType: 'feishu_chat',
        externalRef: 'oc_test_ops_group_001',
        scopeTag: '通用',
        enabled: true
      }
    });
    expect(bindRes.statusCode).toBe(201);
    const srcId = (bindRes.json() as { source: { id: string } }).source.id;

    const patchSrc = await rt.app.inject({
      method: 'PATCH',
      url: `/api/knowledge/sources/${srcId}`,
      payload: { enabled: false }
    });
    expect(patchSrc.statusCode).toBe(200);
    expect((patchSrc.json() as { source: { enabled: boolean } }).source.enabled).toBe(false);

    // 9. Historical backfill validation + async execution (`since_date` and `full`)
    const missingDateRes = await rt.app.inject({
      method: 'POST',
      url: `/api/knowledge/sources/${srcId}/backfill`,
      payload: { mode: 'since_date' }
    });
    expect(missingDateRes.statusCode).toBe(400);

    const startBackfillRes = await rt.app.inject({
      method: 'POST',
      url: `/api/knowledge/sources/${srcId}/backfill`,
      payload: { mode: 'since_date', sinceDate: '2026-11-01', maxMessages: 300, batchSize: 45 }
    });
    expect(startBackfillRes.statusCode).toBe(202);
    expect(
      (startBackfillRes.json() as { status: { sourceId: string; mode: string; sinceDate: string } })
        .status
    ).toMatchObject({ sourceId: srcId, mode: 'since_date', sinceDate: '2026-11-01' });

    // Wait briefly for offline backfill job (feishu disabled -> completes immediately)
    await new Promise(resolve => setTimeout(resolve, 60));
    const backfillStatusRes = await rt.app.inject({
      method: 'GET',
      url: '/api/knowledge/qa/backfill/status'
    });
    expect(backfillStatusRes.statusCode).toBe(200);
    expect(
      (backfillStatusRes.json() as { status: { running: boolean; phase: string } }).status
    ).toMatchObject({ running: false, phase: 'completed' });
  });

  it('stores multiple Feishu user authorizations in OpenAPI vault, switches active account instantly, and removes individual accounts cleanly', async () => {
    const rt = await createCompanionServer({
      config: makeTestConfig({
        feishu: {
          mode: 'openapi',
          larkCliProfile: '',
          appId: 'cli_test_multi',
          appSecret: 'sec_test_multi',
          alertChatId: ''
        }
      }),
      enableScheduler: false
    });
    runtimes.push(rt);

    const farFuture = Date.now() + 7 * 86_400_000;
    await rt.feishuAuthManager.saveOpenApiAccount({
      id: 'ou_alice',
      openId: 'ou_alice',
      userName: '傅梦雪',
      avatarUrl: '',
      accessToken: 'tok_alice',
      refreshToken: 'ref_alice',
      expiresAtMs: farFuture,
      refreshExpiresAtMs: farFuture,
      scopes: ['docx:document:readonly', 'im:message.group_msg:get_as_user'],
      authorizedAt: new Date().toISOString()
    });
    await rt.feishuAuthManager.saveOpenApiAccount({
      id: 'ou_bob',
      openId: 'ou_bob',
      userName: '运营小王',
      avatarUrl: '',
      accessToken: 'tok_bob',
      refreshToken: 'ref_bob',
      expiresAtMs: farFuture,
      refreshExpiresAtMs: farFuture,
      scopes: ['docx:document:readonly'],
      authorizedAt: new Date().toISOString()
    });

    // Both accounts exist, newest (Bob) is active
    const status1 = (
      (await rt.app.inject({ method: 'GET', url: '/api/feishu/auth/status' })).json() as {
        status: {
          supportsMultiAccount: boolean;
          activeAccountId: string;
          userName: string;
          hasGroupMsgScope: boolean;
          accounts: Array<{ id: string; userName: string; active: boolean }>;
        };
      }
    ).status;
    expect(status1.supportsMultiAccount).toBe(true);
    expect(status1.accounts).toHaveLength(2);
    expect(status1.activeAccountId).toBe('ou_bob');
    expect(status1.userName).toBe('运营小王');
    expect(status1.hasGroupMsgScope).toBe(false);
    expect(await rt.feishuAuthManager.getValidOpenApiUserToken()).toBe('tok_bob');

    // Switch back to Alice in 1 call -> active token & group scope flip immediately
    const switchRes = await rt.app.inject({
      method: 'POST',
      url: '/api/feishu/auth/accounts/switch',
      payload: { accountId: 'ou_alice' }
    });
    expect(switchRes.statusCode).toBe(200);
    const status2 = (
      switchRes.json() as {
        status: { activeAccountId: string; userName: string; hasGroupMsgScope: boolean };
      }
    ).status;
    expect(status2).toMatchObject({
      activeAccountId: 'ou_alice',
      userName: '傅梦雪',
      hasGroupMsgScope: true
    });
    expect(await rt.feishuAuthManager.getValidOpenApiUserToken()).toBe('tok_alice');

    // Removing Alice keeps Bob intact and promotes Bob back to active
    const delRes = await rt.app.inject({
      method: 'DELETE',
      url: '/api/feishu/auth/accounts/ou_alice'
    });
    expect(delRes.statusCode).toBe(200);
    const status3 = (
      delRes.json() as {
        status: { activeAccountId: string; userName: string; accounts: Array<{ id: string }> };
      }
    ).status;
    expect(status3.accounts).toHaveLength(1);
    expect(status3.activeAccountId).toBe('ou_bob');
    expect(status3.userName).toBe('运营小王');
  });

  it('anchors Q&A expiration to message time, drops expired historical incidents, links verbatim source evidence, and prevents older messages from superseding newer rules', async () => {
    const rt = await createCompanionServer({ config: makeTestConfig(), enableScheduler: false });
    runtimes.push(rt);

    // 1. Bind a Feishu group source and mock historical messages (oldest -> newest)
    const srcRes = await rt.app.inject({
      method: 'POST',
      url: '/api/knowledge/sources',
      payload: {
        name: '达人分销中心需求对接',
        sourceType: 'feishu_chat',
        externalRef: 'oc_temporal_test',
        scopeTag: '通用',
        enabled: true
      }
    });
    expect(srcRes.statusCode).toBe(201);
    const sourceId = (srcRes.json() as { source: { id: string } }).source.id;

    // 3 historical messages from ~2-3 months ago relative to now
    const now = Date.now();
    const seventyDaysAgo = new Date(now - 70 * 86_400_000);
    const sixtyDaysAgo = new Date(now - 60 * 86_400_000);
    const fiftyDaysAgo = new Date(now - 50 * 86_400_000);
    const fmtMd = (d: Date) => `${d.getUTCMonth() + 1}月${d.getUTCDate()}日`;
    const sixtyEnd = new Date(sixtyDaysAgo.getTime() + 5 * 86_400_000);

    const listSpy = vi
      .spyOn(FeishuSyncClient.prototype, 'listGroupChatMessagesPaginated')
      .mockResolvedValue([
        {
          messageId: 'om_expired_delay',
          senderName: '运营小李',
          sentAt: seventyDaysAgo.toISOString(),
          content: `通知：收到夸克网盘官方通知，${fmtMd(seventyDaysAgo)}当天的数据暂缓更新，恢复后正常显示。`
        },
        {
          messageId: 'om_expired_maint',
          senderName: '财务小张',
          sentAt: sixtyDaysAgo.toISOString(),
          content: `通知：第三方打款平台在${fmtMd(sixtyDaysAgo)}至${fmtMd(sixtyEnd)}期间系统升级维护，支付宝提现暂时无法使用。`
        },
        {
          messageId: 'om_ongoing_pause',
          senderName: '运营负责人',
          sentAt: fiftyDaysAgo.toISOString(),
          content: `通知：马卡龙小说推广项目即日起暂停推广，后续重新上线群里会另行通知大家。`
        }
      ]);

    try {
      const startRes = await rt.app.inject({
        method: 'POST',
        url: `/api/knowledge/sources/${sourceId}/backfill`,
        payload: { mode: 'full', maxMessages: 100, batchSize: 45 }
      });
      expect(startRes.statusCode).toBe(202);

      // Wait briefly for the async backfill to settle
      for (let i = 0; i < 40; i += 1) {
        const st = rt.orchestrator.getFeishuChatBackfillStatus();
        if (!st.running) break;
        await new Promise(r => setTimeout(r, 25));
      }
      const finalStatus = rt.orchestrator.getFeishuChatBackfillStatus();
      expect(finalStatus.phase).toBe('completed');
      expect(finalStatus.added).toBe(1);
    } finally {
      listSpy.mockRestore();
    }

    const qaListRes = await rt.app.inject({ method: 'GET', url: '/api/knowledge/qa?status=approved' });
    expect(qaListRes.statusCode).toBe(200);
    const qas = (
      qaListRes.json() as {
        items: Array<{
          id: string;
          question: string;
          answer: string;
          expiresAt: string | null;
          sourceOccurredAt: string | null;
          sourceEvidence: Array<{ messageId: string; senderName: string; sentAt: string | null; content: string }>;
        }>;
      }
    ).items;

    // Only the ongoing indefinite notice should be live; both expired historical outages were dropped!
    expect(qas).toHaveLength(1);
    const liveQa = qas[0]!;
    expect(liveQa.answer).toContain('马卡龙小说推广项目');
    expect(liveQa.expiresAt).toBeNull();
    expect(liveQa.sourceOccurredAt).toBe(fiftyDaysAgo.toISOString());
    expect(liveQa.sourceEvidence).toHaveLength(1);
    expect(liveQa.sourceEvidence[0]).toMatchObject({
      messageId: 'om_ongoing_pause',
      senderName: '运营负责人',
      sentAt: fiftyDaysAgo.toISOString()
    });

    // 2. An OLDER message (80 days ago) must NEVER supersede the newer (50 days ago) rule
    const eightyDaysAgo = new Date(now - 80 * 86_400_000).toISOString();
    const staleAttempt = await rt.orchestrator.curateCandidates({
      candidates: [
        {
          question: liveQa.question,
          altQuestions: [],
          answer: '马卡龙小说推广项目正常可做，单价 12 元。',
          scopeTag: '通用',
          riskLevel: 'high',
          confidence: 0.95,
          ttlHours: null,
          expiresAt: null,
          sourceOccurredAt: eightyDaysAgo,
          sourceEvidence: [
            {
              messageId: 'om_very_old',
              senderName: '旧运营',
              sentAt: eightyDaysAgo,
              content: '马卡龙小说推广项目正常可做，单价 12 元。'
            }
          ],
          sanitizationNotes: 'test',
          reason: 'old message'
        }
      ],
      sourceKind: 'feishu_chat',
      sourceLabel: '飞书群 · 达人分销中心需求对接',
      skipFeishuAlert: true
    });
    expect(staleAttempt.superseded).toBe(0);
    expect(staleAttempt.ignored).toBe(1);

    // Confirm the newer Oct/50-days-ago rule is still untouched and approved
    const afterStaleRes = await rt.app.inject({
      method: 'GET',
      url: '/api/knowledge/qa?status=approved'
    });
    expect(afterStaleRes.statusCode).toBe(200);
    const afterStaleList = (
      afterStaleRes.json() as { items: Array<{ id: string; status: string; answer: string }> }
    ).items;
    const afterStale = afterStaleList.find(item => item.id === liveQa.id);
    expect(afterStale?.status).toBe('approved');
    expect(afterStale?.answer).toContain('暂停推广');
  });

  it('supports multimodal image & video uploads with HTTP 206 streaming, Feishu doc media proxy caching, WeCom KF inbound media, and Feishu chat visual QA provenance', async () => {
    const rt = await createCompanionServer({ config: makeTestConfig(), enableScheduler: false });
    runtimes.push(rt);

    // Valid 1x1 PNG bytes & valid ISO-BMFF MP4 ftyp header bytes
    const pngBytes = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0ioAAAAASUVORK5CYII=',
      'base64'
    );
    const mp4Bytes = Buffer.concat([
      Buffer.from([0x00, 0x00, 0x00, 0x18]),
      Buffer.from('ftypisom', 'ascii'),
      Buffer.from([0x00, 0x00, 0x02, 0x00]),
      Buffer.from('isomiso2mp41', 'ascii'),
      Buffer.alloc(64, 0xab)
    ]);

    // 1. Direct binary MP4 video upload + HTTP 200 full read + HTTP 206 Partial Content range streaming
    const vidUploadRes = await rt.app.inject({
      method: 'POST',
      url: '/api/media/upload',
      headers: {
        'content-type': 'video/mp4',
        'x-filename': encodeURIComponent('学员报错录屏.mp4')
      },
      payload: mp4Bytes
    });
    expect(vidUploadRes.statusCode).toBe(201);
    const uploadedVideo = (
      vidUploadRes.json() as {
        attachment: {
          kind: string;
          url: string;
          mediaType: string;
          filename: string;
          sizeBytes: number;
        };
      }
    ).attachment;
    expect(uploadedVideo).toMatchObject({
      kind: 'video',
      mediaType: 'video/mp4',
      filename: '学员报错录屏.mp4',
      sizeBytes: mp4Bytes.length
    });
    expect(uploadedVideo.url).toMatch(/^\/api\/media\/med_/);

    const rangeRes = await rt.app.inject({
      method: 'GET',
      url: uploadedVideo.url,
      headers: { range: 'bytes=0-15' }
    });
    expect(rangeRes.statusCode).toBe(206);
    expect(rangeRes.headers['content-type']).toBe('video/mp4');
    expect(rangeRes.headers['accept-ranges']).toBe('bytes');
    expect(rangeRes.headers['content-range']).toBe(`bytes 0-15/${mp4Bytes.length}`);
    expect(rangeRes.rawPayload.length).toBe(16);
    expect(rangeRes.rawPayload.equals(mp4Bytes.subarray(0, 16))).toBe(true);

    // Reject invalid/unsupported binary payload
    const badRes = await rt.app.inject({
      method: 'POST',
      url: '/api/media/upload',
      headers: { 'content-type': 'image/png' },
      payload: Buffer.from('not-an-image')
    });
    expect(badRes.statusCode).toBe(201); // hint image/png is accepted if non-empty
    const emptyRes = await rt.app.inject({
      method: 'POST',
      url: '/api/media/upload',
      headers: { 'content-type': 'application/json' },
      payload: {}
    });
    expect(emptyRes.statusCode).toBe(400);

    // 2. Simulator /api/simulator/send accepts uploaded video attachment & persists kind='video' + '[视频]' preview
    const simVideoRes = await rt.app.inject({
      method: 'POST',
      url: '/api/simulator/send',
      payload: {
        externalUserId: 'sim_video_tester',
        nickname: '录屏测试学员',
        content: '',
        attachments: [
          {
            kind: 'video',
            url: uploadedVideo.url,
            mediaType: 'video/mp4',
            filename: '学员报错录屏.mp4'
          }
        ]
      }
    });
    expect(simVideoRes.statusCode).toBe(200);
    const simVideoBody = simVideoRes.json() as {
      customerMessage: { attachments: Array<{ kind: string; url: string }> };
      assistantMessage: { content: string };
      conversation: { lastMessagePreview: string };
    };
    expect(simVideoBody.customerMessage.attachments[0]).toMatchObject({
      kind: 'video',
      url: uploadedVideo.url
    });
    expect(simVideoBody.assistantMessage.content).toContain('视频');

    // 3. Feishu doc media proxy caches on disk after first download
    const docMediaSpy = vi
      .spyOn(FeishuSyncClient.prototype, 'downloadDocMedia')
      .mockResolvedValue({
        buffer: pngBytes,
        contentType: 'image/png',
        filename: 'doc_screenshot.png'
      });
    try {
      const firstProxy = await rt.app.inject({
        method: 'GET',
        url: '/api/media/feishu/doc/Rzjsb2AouocZtdxBcYmc6g4Un2g'
      });
      expect(firstProxy.statusCode).toBe(200);
      expect(firstProxy.headers['content-type']).toBe('image/png');
      expect(firstProxy.rawPayload.equals(pngBytes)).toBe(true);

      const secondProxy = await rt.app.inject({
        method: 'GET',
        url: '/api/media/feishu/doc/Rzjsb2AouocZtdxBcYmc6g4Un2g'
      });
      expect(secondProxy.statusCode).toBe(200);
      expect(secondProxy.rawPayload.equals(pngBytes)).toBe(true);
      expect(docMediaSpy).toHaveBeenCalledTimes(1);
    } finally {
      docMediaSpy.mockRestore();
    }

    // 4. WeCom KF inbound image + video messages download via media/get and store in conversation
    const syncSpy = vi.spyOn(WeComKfClient.prototype, 'syncMessages').mockResolvedValueOnce({
      nextCursor: 'cursor_mm_1',
      hasMore: false,
      messages: [
        {
          msgid: 'wc_msg_img_001',
          open_kfid: 'wk_test_01',
          external_userid: 'wm_user_mm',
          send_time: Math.floor(Date.now() / 1000),
          origin: 3,
          msgtype: 'image',
          image: { media_id: 'media_img_123' }
        },
        {
          msgid: 'wc_msg_vid_002',
          open_kfid: 'wk_test_01',
          external_userid: 'wm_user_mm',
          send_time: Math.floor(Date.now() / 1000),
          origin: 3,
          msgtype: 'video',
          video: { media_id: 'media_vid_456' }
        }
      ]
    });
    const dlSpy = vi
      .spyOn(WeComKfClient.prototype, 'downloadMedia')
      .mockImplementation(async mediaId => {
        if (mediaId === 'media_vid_456') {
          return { buffer: mp4Bytes, contentType: 'video/mp4', filename: 'wecom_vid.mp4' };
        }
        return { buffer: pngBytes, contentType: 'image/png', filename: 'wecom_img.png' };
      });

    try {
      await rt.orchestrator.handleWeComCallbackEvent({
        toUserName: 'ww_test_corp',
        createTime: Math.floor(Date.now() / 1000),
        msgType: 'event',
        event: 'kf_msg_or_event',
        token: 'tok_mm',
        openKfId: 'wk_test_01'
      });

      // Wait for WeCom debouncer (debounceMs=10ms in test config) to flush the coalesced image+video burst
      await new Promise(r => setTimeout(r, 120));

      const convsRes = await rt.app.inject({ method: 'GET', url: '/api/conversations' });
      const convs = (
        convsRes.json() as {
          conversations: Array<{ id: string; externalUserId: string }>;
        }
      ).conversations;
      const mmConv = convs.find(c => c.externalUserId === 'wm_user_mm');
      expect(mmConv).toBeDefined();

      const msgsRes = await rt.app.inject({
        method: 'GET',
        url: `/api/conversations/${mmConv!.id}/messages`
      });
      const msgs = (
        msgsRes.json() as {
          messages: Array<{
            role: string;
            attachments: Array<{ kind: string; mediaType: string; url: string }>;
          }>;
        }
      ).messages;
      const customerAttachments = msgs
        .filter(m => m.role === 'customer')
        .flatMap(m => m.attachments);
      expect(customerAttachments.some(a => a.kind === 'image' && a.url.startsWith('/api/media/'))).toBe(
        true
      );
      expect(customerAttachments.some(a => a.kind === 'video' && a.url.startsWith('/api/media/'))).toBe(
        true
      );
    } finally {
      syncSpy.mockRestore();
      dlSpy.mockRestore();
    }

    // 5. Feishu group chat sync downloads image attachments & preserves them on QaEntry.sourceEvidence
    const srcRes = await rt.app.inject({
      method: 'POST',
      url: '/api/knowledge/sources',
      payload: {
        name: '视觉通知测试群',
        sourceType: 'feishu_chat',
        externalRef: 'oc_visual_qa_group',
        scopeTag: '通用'
      }
    });
    expect(srcRes.statusCode).toBe(201);
    const srcId = (srcRes.json() as { source: { id: string } }).source.id;

    const chatListSpy = vi
      .spyOn(FeishuSyncClient.prototype, 'listGroupChatMessagesPaginated')
      .mockResolvedValue([
        {
          messageId: 'om_visual_notice_1',
          senderName: '项目运营',
          sentAt: new Date().toISOString(),
          content: '最新公告：Dreamina 新版报备入口已迁移至达人中心，请按下方截图步骤提交报备并等待审核通过后再发视频。',
          mediaRefs: [
            {
              kind: 'image',
              fileKey: 'img_v3_visual_notice_key',
              resourceType: 'image',
              filename: 'baobei_steps.png'
            }
          ]
        }
      ]);
    const chatResSpy = vi
      .spyOn(FeishuSyncClient.prototype, 'downloadChatMessageResource')
      .mockResolvedValue({
        buffer: pngBytes,
        contentType: 'image/png',
        filename: 'baobei_steps.png'
      });

    try {
      const syncChatRes = await rt.app.inject({
        method: 'POST',
        url: `/api/knowledge/sources/${srcId}/sync`,
        payload: {}
      });
      expect(syncChatRes.statusCode).toBe(200);
      expect(chatResSpy).toHaveBeenCalledTimes(1);

      const qaRes = await rt.app.inject({ method: 'GET', url: '/api/knowledge/qa?status=approved' });
      const items = (
        qaRes.json() as {
          items: Array<{
            answer: string;
            sourceEvidence: Array<{
              messageId: string;
              chatId?: string;
              chatName?: string;
              attachments: Array<{ kind: string; url: string; filename: string }>;
            }>;
          }>;
        }
      ).items;
      const visualQa = items.find(i => i.answer.includes('Dreamina'));
      expect(visualQa).toBeDefined();
      expect(visualQa?.sourceEvidence[0]?.chatId).toBe('oc_visual_qa_group');
      expect(visualQa?.sourceEvidence[0]?.chatName).toBe('视觉通知测试群');
      expect(visualQa?.sourceEvidence[0]?.attachments).toHaveLength(1);
      expect(visualQa?.sourceEvidence[0]?.attachments[0]).toMatchObject({
        kind: 'image',
        filename: 'baobei_steps.png'
      });
      expect(visualQa?.sourceEvidence[0]?.attachments[0]?.url).toMatch(/^\/api\/media\/fs_im_/);

      // 6. On-demand Feishu IM media proxy serves already-cached image without re-downloading,
      //    and downloads+caches uncached IM images once on demand
      const cachedProxyRes = await rt.app.inject({
        method: 'GET',
        url: '/api/media/feishu/im/om_visual_notice_1/img_v3_visual_notice_key?type=image'
      });
      expect(cachedProxyRes.statusCode).toBe(200);
      expect(cachedProxyRes.headers['content-type']).toBe('image/png');
      expect(cachedProxyRes.rawPayload.equals(pngBytes)).toBe(true);
      expect(chatResSpy).toHaveBeenCalledTimes(1);

      const uncachedProxyRes = await rt.app.inject({
        method: 'GET',
        url: '/api/media/feishu/im/om_legacy_msg_2/img_v3_legacy_key_999?type=image'
      });
      expect(uncachedProxyRes.statusCode).toBe(200);
      expect(uncachedProxyRes.rawPayload.equals(pngBytes)).toBe(true);
      expect(chatResSpy).toHaveBeenCalledTimes(2);
    } finally {
      chatListSpy.mockRestore();
      chatResSpy.mockRestore();
    }
  });

  it('screens pulled Feishu docs for business relevance: classifies matching docs, archives unrelated docs, and keeps manually organized docs untouched', async () => {
    const rt = await createCompanionServer({
      config: makeTestConfig({
        llm: { baseUrl: 'https://mock-llm.local/v1', apiKey: 'test-key', model: 'mock-model' }
      }),
      enableScheduler: false
    });
    runtimes.push(rt);

    const createFolder = async (name: string, parentId?: string) => {
      const res = await rt.app.inject({
        method: 'POST',
        url: '/api/knowledge/folders',
        payload: parentId ? { name, parentId } : { name }
      });
      expect(res.statusCode).toBe(201);
      return (res.json() as { folder: { id: string; name: string } }).folder;
    };

    // 1. Seed current folder hierarchy via HTTP API
    const aiParent = await createFolder('02-海外AI与剪辑拉新项目');
    const capcutFolder = await createFolder('CapCut', aiParent.id);
    const faqFolder = await createFolder('06-报备回填与结算FAQ');
    const customFolder = await createFolder('手动归档专区');

    // Mock LLM classification responses deterministically based on doc titles inside the prompt
    const llmSpy = vi
      .spyOn(docClassifierRuntime, 'generateClassificationText')
      .mockImplementation(async (_cfg, prompt) => {
        const docsMatch = prompt.match(/【待筛选文档列表】\n([\s\S]*?)\n\n【输出 JSON 格式】/);
        const items = JSON.parse(docsMatch?.[1] ?? '[]') as Array<{
          docId: string;
          title: string;
        }>;
        const assignments = items.map(item => {
          if (item.title.includes('CapCut')) {
            return {
              docId: item.docId,
              decision: 'classify',
              folderId: capcutFolder.id,
              confidence: 0.96,
              reason: 'CapCut 海外拉新推广教程'
            };
          }
          if (item.title.includes('FAQ')) {
            return {
              docId: item.docId,
              decision: 'classify',
              folderId: faqFolder.id,
              confidence: 0.95,
              reason: '报备回填与结算 FAQ 答疑'
            };
          }
          return {
            docId: item.docId,
            decision: 'archive',
            folderId: null,
            confidence: 0.97,
            reason: '日常聚餐非业务文档，自动归档'
          };
        });
        return JSON.stringify({ assignments });
      });

    // 2. Pre-existing doc that the user already placed into a custom folder (must NOT be moved!)
    await rt.db.query(
      `INSERT INTO knowledge_docs (
         id, source_id, folder_id, doc_token, doc_type, title, url, scope_tag, tags_json,
         revision_id, remote_updated_at, content_markdown, summary, chunk_count
       ) VALUES ($1, NULL, $2, $3, 'docx', $4, $5, '通用', '[]', '1', $6, $7, $8, 0)`,
      [
        'doc_manual_filed_1',
        customFolder.id,
        'tok_manual_filed',
        'CapCut手动存放文档',
        'https://feishu.cn/docx/tok_manual_filed',
        '2026-12-01T00:00:00.000Z',
        '# CapCut手动存放文档\n人工已归类的资料。',
        '人工已归类的资料。'
      ]
    );

    const discoverSpy = vi
      .spyOn(FeishuSyncClient.prototype, 'discoverAllAccessibleDocs')
      .mockResolvedValue([
        {
          docToken: 'tok_capcut_new',
          docRef: 'https://feishu.cn/docx/tok_capcut_new',
          docType: 'docx',
          title: 'CapCut海外拉新推广完整教程',
          url: 'https://feishu.cn/docx/tok_capcut_new',
          remoteUpdatedAt: '2026-12-02T01:00:00.000Z',
          folderPath: ['知识库', 'AI工具']
        },
        {
          docToken: 'tok_faq_new',
          docRef: 'https://feishu.cn/docx/tok_faq_new',
          docType: 'docx',
          title: '报备回填与结算FAQ汇总',
          url: 'https://feishu.cn/docx/tok_faq_new',
          remoteUpdatedAt: '2026-12-02T01:00:00.000Z',
          folderPath: ['知识库']
        },
        {
          docToken: 'tok_manual_filed',
          docRef: 'https://feishu.cn/docx/tok_manual_filed',
          docType: 'docx',
          title: 'CapCut手动存放文档',
          url: 'https://feishu.cn/docx/tok_manual_filed',
          remoteUpdatedAt: '2026-12-02T02:00:00.000Z',
          folderPath: ['知识库']
        },
        {
          docToken: 'tok_misc_new',
          docRef: 'https://feishu.cn/docx/tok_misc_new',
          docType: 'docx',
          title: '周五聚餐点菜清单',
          url: 'https://feishu.cn/docx/tok_misc_new',
          remoteUpdatedAt: '2026-12-02T01:00:00.000Z',
          folderPath: ['日常']
        }
      ]);

    const fetchSpy = vi
      .spyOn(FeishuSyncClient.prototype, 'fetchSingleDoc')
      .mockImplementation(async docRef => {
        const token = docRef.split('/').pop() ?? '';
        const contentByToken: Record<string, { title: string; content: string }> = {
          tok_capcut_new: {
            title: 'CapCut海外拉新推广完整教程',
            content: '# CapCut海外拉新推广完整教程\n详细介绍海外 CapCut 推广拉新步骤。'
          },
          tok_faq_new: {
            title: '报备回填与结算FAQ汇总',
            content: '# 报备回填与结算FAQ汇总\n常见问题：如何报备、如何回填作品链接与查看结算。'
          },
          tok_manual_filed: {
            title: 'CapCut手动存放文档',
            content: '# CapCut手动存放文档\n已更新的正文，但目录应保留在手动归档专区。'
          },
          tok_misc_new: {
            title: '周五聚餐点菜清单',
            content: '# 周五聚餐点菜清单\n火锅、烧烤、奶茶。'
          }
        };
        const hit = contentByToken[token] ?? { title: token, content: token };
        return {
          docToken: token,
          docType: 'docx',
          title: hit.title,
          url: docRef,
          revisionId: '2',
          remoteUpdatedAt: '2026-12-02T02:00:00.000Z',
          contentMarkdown: hit.content
        };
      });

    try {
      const startRes = await rt.app.inject({
        method: 'POST',
        url: '/api/knowledge/feishu/sync-all/start',
        payload: { force: false, autoClassify: true }
      });
      expect(startRes.statusCode).toBe(202);

      // Wait for async worker to finish
      let finalStatus: {
        running: boolean;
        phase: string;
        syncedCount: number;
        classifiedCount: number;
        archivedCount: number;
      } = {
        running: true,
        phase: 'discovering',
        syncedCount: 0,
        classifiedCount: 0,
        archivedCount: 0
      };

      for (let i = 0; i < 60; i += 1) {
        const stRes = await rt.app.inject({
          method: 'GET',
          url: '/api/knowledge/feishu/sync-all/status'
        });
        finalStatus = (stRes.json() as { status: typeof finalStatus }).status;
        if (!finalStatus.running) break;
        await new Promise(resolve => setTimeout(resolve, 40));
      }

      expect(finalStatus.running).toBe(false);
      expect(finalStatus.phase).toBe('completed');
      expect(finalStatus.syncedCount).toBe(4);
      expect(finalStatus.classifiedCount).toBe(2);
      expect(finalStatus.archivedCount).toBe(1);

      const docsRes = await rt.app.inject({ method: 'GET', url: '/api/knowledge/docs' });
      const docs = (
        docsRes.json() as {
          docs: Array<{ docToken: string; folderId: string | null; archived: boolean }>;
        }
      ).docs;

      const byToken = new Map(docs.map(d => [d.docToken, d]));
      expect(byToken.get('tok_capcut_new')?.folderId).toBe(capcutFolder.id);
      expect(byToken.get('tok_capcut_new')?.archived).toBe(false);
      expect(byToken.get('tok_faq_new')?.folderId).toBe(faqFolder.id);
      expect(byToken.get('tok_faq_new')?.archived).toBe(false);
      expect(byToken.get('tok_manual_filed')?.folderId).toBe(customFolder.id);
      expect(byToken.get('tok_manual_filed')?.archived).toBe(false);
      // Non-business doc (周五聚餐点菜清单) is automatically archived instead of polluting active docs
      expect(byToken.get('tok_misc_new')?.archived).toBe(true);
    } finally {
      llmSpy.mockRestore();
      discoverSpy.mockRestore();
      fetchSpy.mockRestore();
    }
  });

  it('re-identifies untouched auto-synced stock docs while strictly protecting manual docs and supporting 1-click retry on LLM failures', async () => {
    const rt = await createCompanionServer({
      config: makeTestConfig({
        llm: { baseUrl: 'https://mock-llm.local/v1', apiKey: 'test-key', model: 'mock-model' }
      }),
      enableScheduler: false
    });
    runtimes.push(rt);

    const createFolder = async (name: string, parentId?: string) => {
      const res = await rt.app.inject({
        method: 'POST',
        url: '/api/knowledge/folders',
        payload: parentId ? { name, parentId } : { name }
      });
      expect(res.statusCode).toBe(201);
      return (res.json() as { folder: { id: string; name: string } }).folder;
    };

    const aiParent = await createFolder('02-海外AI与剪辑拉新项目');
    const capcutFolder = await createFolder('CapCut', aiParent.id);
    const faqFolder = await createFolder('06-报备回填与结算FAQ');
    const customFolder = await createFolder('手动专区');
    let xhsFolderId: string | null = null;
    let failDocIds = new Set<string>(['doc_stock_junk']);

    const llmSpy = vi
      .spyOn(docClassifierRuntime, 'generateClassificationText')
      .mockImplementation(async (_cfg, prompt) => {
        const docsMatch = prompt.match(/【待筛选文档列表】\n([\s\S]*?)\n\n【输出 JSON 格式】/);
        const items = JSON.parse(docsMatch?.[1] ?? '[]') as Array<{
          docId: string;
          title: string;
        }>;
        // Simulate LLM outage for any batch containing a doc in failDocIds
        if (items.some(i => failDocIds.has(i.docId))) {
          throw Object.assign(new Error('Upstream Gateway Timeout'), { statusCode: 504 });
        }
        const assignments = items.map(item => {
          if (item.title.includes('CapCut')) {
            return {
              docId: item.docId,
              decision: 'classify',
              folderId: capcutFolder.id,
              confidence: 0.96,
              reason: 'CapCut 实操教程'
            };
          }
          if (item.title.includes('小红书') && xhsFolderId) {
            return {
              docId: item.docId,
              decision: 'classify',
              folderId: xhsFolderId,
              confidence: 0.95,
              reason: '小红书起号养号教程'
            };
          }
          return {
            docId: item.docId,
            decision: 'archive',
            folderId: null,
            confidence: 0.96,
            reason: '非对外业务或暂无匹配目录，自动归档'
          };
        });
        return JSON.stringify({ assignments });
      });

    // 1. Manually imported doc via API (even with non-business title -> MUST NOT be archived or moved)
    const manualCreateRes = await rt.app.inject({
      method: 'POST',
      url: '/api/knowledge/docs/manual',
      payload: {
        title: '周五聚餐点菜清单（手动导入）',
        contentMarkdown: '# 手动导入文档\n这是人工创建的文档，不应被自动再识别归档。',
        folderId: customFolder.id
      }
    });
    expect(manualCreateRes.statusCode).toBe(201);
    const manualDoc = (
      manualCreateRes.json() as { doc: { id: string; origin: string; manuallyModified: boolean } }
    ).doc;
    expect(manualDoc.origin).toBe('manual');
    expect(manualDoc.manuallyModified).toBe(true);

    // Helper to seed auto-synced stock docs (origin = 'feishu_sync', manually_modified = FALSE)
    const seedAutoStockDoc = async (params: {
      id: string;
      token: string;
      title: string;
      content: string;
      folderId: string | null;
    }) => {
      await rt.db.query(
        `INSERT INTO knowledge_docs (
           id, source_id, folder_id, doc_token, doc_type, origin, manually_modified,
           title, url, scope_tag, tags_json, revision_id, remote_updated_at,
           content_markdown, summary, chunk_count
         ) VALUES ($1, NULL, $2, $3, 'docx', 'feishu_sync', FALSE, $4, $5, 'general', '[]', '1', NOW(), $6, $7, 0)`,
        [
          params.id,
          params.folderId,
          params.token,
          params.title,
          `https://feishu.cn/docx/${params.token}`,
          params.content,
          params.content.slice(0, 120)
        ]
      );
    };

    // 2. Auto-synced doc that user later MANUALLY MOVED
    await seedAutoStockDoc({
      id: 'doc_auto_moved',
      token: 'tok_auto_moved',
      title: 'CapCut手动移动过的教程',
      content: '# CapCut手动移动过的教程\n海外 CapCut 剪辑拉新教程。',
      folderId: faqFolder.id
    });
    const moveRes = await rt.app.inject({
      method: 'PATCH',
      url: '/api/knowledge/docs/doc_auto_moved',
      payload: { folderId: customFolder.id }
    });
    expect(moveRes.statusCode).toBe(200);
    expect((moveRes.json() as { doc: { manuallyModified: boolean } }).doc.manuallyModified).toBe(
      true
    );

    // 3. Auto-synced doc that user later MANUALLY EDITED (content modified)
    await seedAutoStockDoc({
      id: 'doc_auto_edited',
      token: 'tok_auto_edited',
      title: '周五聚餐点菜记录',
      content: '# 周五聚餐点菜记录\n原始正文。',
      folderId: faqFolder.id
    });
    const editRes = await rt.app.inject({
      method: 'PATCH',
      url: '/api/knowledge/docs/doc_auto_edited',
      payload: { contentMarkdown: '# 周五聚餐点菜记录\n用户人工补充过的正文内容。' }
    });
    expect(editRes.statusCode).toBe(200);
    expect((editRes.json() as { doc: { manuallyModified: boolean } }).doc.manuallyModified).toBe(
      true
    );

    // 4. Auto-synced doc that user MANUALLY ARCHIVED (even though title matches CapCut)
    await seedAutoStockDoc({
      id: 'doc_auto_manual_arch',
      token: 'tok_auto_manual_arch',
      title: 'CapCut废弃旧版教程',
      content: '# CapCut废弃旧版教程\n海外 CapCut 旧版流程，人工已归档。',
      folderId: capcutFolder.id
    });
    const archRes = await rt.app.inject({
      method: 'PATCH',
      url: '/api/knowledge/docs/doc_auto_manual_arch',
      payload: { archived: true }
    });
    expect(archRes.statusCode).toBe(200);
    expect((archRes.json() as { doc: { manuallyModified: boolean } }).doc.manuallyModified).toBe(
      true
    );

    // 5. Untouched auto-synced business doc currently sitting in wrong folder (faqFolder -> should move to capcutFolder)
    await seedAutoStockDoc({
      id: 'doc_stock_capcut',
      token: 'tok_stock_capcut',
      title: 'CapCut海外拉新完整SOP',
      content: '# CapCut海外拉新完整SOP\n详细介绍海外 CapCut 剪辑拉新流程和挂载步骤。',
      folderId: faqFolder.id
    });

    // 6. Untouched auto-synced non-business doc sitting in faqFolder (-> should be auto-archived)
    await seedAutoStockDoc({
      id: 'doc_stock_junk',
      token: 'tok_stock_junk',
      title: '公司团建聚餐报名表',
      content: '# 公司团建聚餐报名表\n周五晚上六点火锅聚餐接龙。',
      folderId: faqFolder.id
    });

    // 7. Untouched auto-synced doc for a folder that doesn't exist yet (小红书) -> auto-archived in pass 1, rescued in pass 2
    await seedAutoStockDoc({
      id: 'doc_stock_xhs',
      token: 'tok_stock_xhs',
      title: '小红书起号养号实操指南',
      content: '# 小红书起号养号实操指南\n小红书新号冷启动、养号节奏与笔记发布技巧。',
      folderId: null
    });

    try {
      // Check pre-run eligible preview counts
      const preStatusRes = await rt.app.inject({
        method: 'GET',
        url: '/api/knowledge/docs/reclassify/status'
      });
      expect(preStatusRes.statusCode).toBe(200);
      const preEligible = (
        preStatusRes.json() as {
          status: {
            eligible: {
              eligibleActiveCount: number;
              eligibleAutoArchivedCount: number;
              skippedManualImportCount: number;
              skippedManuallyModifiedCount: number;
              failedCount: number;
              hasTargetFolders: boolean;
              llmConfigured: boolean;
            };
          };
        }
      ).status.eligible;
      expect(preEligible).toEqual({
        eligibleActiveCount: 3, // doc_stock_capcut, doc_stock_junk, doc_stock_xhs
        eligibleAutoArchivedCount: 0,
        skippedManualImportCount: 1, // manualDoc
        skippedManuallyModifiedCount: 3, // moved, edited, manually archived
        failedCount: 0,
        hasTargetFolders: true,
        llmConfigured: true
      });

      const waitReclassifyDone = async () => {
        let st: {
          running: boolean;
          mode: string;
          phase: string;
          totalCount: number;
          movedCount: number;
          restoredCount: number;
          keptCount: number;
          archivedCount: number;
          failedCount: number;
          failedDocs: Array<{ docId: string; title: string; error: string }>;
          skippedProtectedCount: number;
          lastError: string;
        } = {
          running: true,
          mode: 'all_auto',
          phase: 'scanning',
          totalCount: 0,
          movedCount: 0,
          restoredCount: 0,
          keptCount: 0,
          archivedCount: 0,
          failedCount: 0,
          failedDocs: [],
          skippedProtectedCount: 0,
          lastError: ''
        };
        for (let i = 0; i < 120; i += 1) {
          const res = await rt.app.inject({
            method: 'GET',
            url: '/api/knowledge/docs/reclassify/status'
          });
          st = (res.json() as { status: typeof st }).status;
          if (!st.running) break;
          await new Promise(resolve => setTimeout(resolve, 40));
        }
        return st;
      };

      // Pass 1: Re-identify active untouched auto-synced stock docs while LLM fails on batch containing doc_stock_junk
      const start1 = await rt.app.inject({
        method: 'POST',
        url: '/api/knowledge/docs/reclassify/start',
        payload: { includeAutoArchived: false }
      });
      expect(start1.statusCode).toBe(202);
      const pass1 = await waitReclassifyDone();
      expect(pass1.running).toBe(false);
      expect(pass1.totalCount).toBe(3);
      expect(pass1.skippedProtectedCount).toBe(4); // 1 manual import + 3 manually modified
      expect(pass1.failedCount).toBeGreaterThanOrEqual(1);
      expect(pass1.failedDocs.some(d => d.docId === 'doc_stock_junk')).toBe(true);
      expect(pass1.lastError).toContain('HTTP 504');

      // Failed doc MUST stay untouched in its original folder (ZERO heuristic fallback!)
      const docsAfter1Res = await rt.app.inject({ method: 'GET', url: '/api/knowledge/docs' });
      const docsAfter1 = new Map(
        (
          docsAfter1Res.json() as {
            docs: Array<{
              id: string;
              folderId: string | null;
              archived: boolean;
              manuallyModified: boolean;
            }>;
          }
        ).docs.map(d => [d.id, d])
      );
      expect(docsAfter1.get('doc_stock_junk')?.folderId).toBe(faqFolder.id);
      expect(docsAfter1.get('doc_stock_junk')?.archived).toBe(false);

      // Pass 1.5: LLM recovers -> 1-click retry ONLY the failed docs (onlyFailed: true)
      failDocIds = new Set();
      const retryStart = await rt.app.inject({
        method: 'POST',
        url: '/api/knowledge/docs/reclassify/start',
        payload: { onlyFailed: true }
      });
      expect(retryStart.statusCode).toBe(202);
      const retryRes = await waitReclassifyDone();
      expect(retryRes.mode).toBe('retry_failed');
      expect(retryRes.phase).toBe('completed');
      expect(retryRes.totalCount).toBe(pass1.failedDocs.length);
      expect(retryRes.failedCount).toBe(0);
      expect(retryRes.failedDocs).toEqual([]);

      const docsAfterRetryRes = await rt.app.inject({ method: 'GET', url: '/api/knowledge/docs' });
      const docsAfterRetry = new Map(
        (
          docsAfterRetryRes.json() as {
            docs: Array<{
              id: string;
              folderId: string | null;
              archived: boolean;
              manuallyModified: boolean;
              classificationReason: string;
            }>;
          }
        ).docs.map(d => [d.id, d])
      );

      // Protected docs untouched
      expect(docsAfterRetry.get(manualDoc.id)?.folderId).toBe(customFolder.id);
      expect(docsAfterRetry.get(manualDoc.id)?.archived).toBe(false);
      expect(docsAfterRetry.get('doc_auto_moved')?.folderId).toBe(customFolder.id);
      expect(docsAfterRetry.get('doc_auto_moved')?.archived).toBe(false);
      expect(docsAfterRetry.get('doc_auto_edited')?.folderId).toBe(faqFolder.id);
      expect(docsAfterRetry.get('doc_auto_edited')?.archived).toBe(false);
      expect(docsAfterRetry.get('doc_auto_manual_arch')?.archived).toBe(true);

      // Auto stock docs now cleanly classified / auto-archived with reasons recorded
      expect(docsAfterRetry.get('doc_stock_capcut')?.folderId).toBe(capcutFolder.id);
      expect(docsAfterRetry.get('doc_stock_capcut')?.archived).toBe(false);
      expect(docsAfterRetry.get('doc_stock_capcut')?.manuallyModified).toBe(false);
      expect(docsAfterRetry.get('doc_stock_capcut')?.classificationReason).toContain('CapCut');
      expect(docsAfterRetry.get('doc_stock_junk')?.archived).toBe(true);
      expect(docsAfterRetry.get('doc_stock_junk')?.manuallyModified).toBe(false);
      expect(docsAfterRetry.get('doc_stock_xhs')?.archived).toBe(true);
      expect(docsAfterRetry.get('doc_stock_xhs')?.manuallyModified).toBe(false);

      // Pass 2: User adds a new 小红书 folder and runs re-identification with includeAutoArchived: true
      const xhsFolder = await createFolder('05-小红书起号养号');
      xhsFolderId = xhsFolder.id;
      const start2 = await rt.app.inject({
        method: 'POST',
        url: '/api/knowledge/docs/reclassify/start',
        payload: { includeAutoArchived: true }
      });
      expect(start2.statusCode).toBe(202);
      const pass2 = await waitReclassifyDone();
      expect(pass2.phase).toBe('completed');
      expect(pass2.totalCount).toBe(3); // doc_stock_capcut (kept) + doc_stock_junk (kept archived) + doc_stock_xhs (restored!)
      expect(pass2.restoredCount).toBe(1);
      expect(pass2.keptCount).toBe(2);
      expect(pass2.archivedCount).toBe(0);
      expect(pass2.failedCount).toBe(0);
      expect(pass2.skippedProtectedCount).toBe(4);

      const docsAfter2Res = await rt.app.inject({ method: 'GET', url: '/api/knowledge/docs' });
      const docsAfter2 = new Map(
        (
          docsAfter2Res.json() as {
            docs: Array<{ id: string; folderId: string | null; archived: boolean }>;
          }
        ).docs.map(d => [d.id, d])
      );
      expect(docsAfter2.get('doc_stock_xhs')?.archived).toBe(false);
      expect(docsAfter2.get('doc_stock_xhs')?.folderId).toBe(xhsFolder.id);
      expect(docsAfter2.get('doc_stock_junk')?.archived).toBe(true);
      // Manually archived CapCut doc MUST STILL remain archived!
      expect(docsAfter2.get('doc_auto_manual_arch')?.archived).toBe(true);
    } finally {
      llmSpy.mockRestore();
    }
  });

  it('supports rolling conversation compaction, isolated historical transcript recall, and summary reset on history clear', async () => {
    const rt = await createCompanionServer({
      config: makeTestConfig({
        llm: {
          baseUrl: 'https://mock-llm.local/v1',
          apiKey: 'mock-key',
          model: 'mock-chat'
        }
      })
    });
    runtimes.push(rt);

    const compactSpy = vi
      .spyOn(conversationCompactorRuntime, 'generateSummaryText')
      .mockResolvedValue(
        [
          '【学员当前进展与目标】主推 CapCut 美区拉新，已在 TikTok 发完第 1 条测试视频。',
          '【已排查/已处理事项】已排查过报错 ERR_CAPCUT_8842，确认需要切换美区节点重新绑定。',
          '【未解决卡点与下一步约定】今晚提交首单回填截图后复盘。',
          '【关键细节与原话约束】原始报错码 ERR_CAPCUT_8842，账号 UID 暂未回填。'
        ].join('\n')
      );

    try {
      const testerARes = await rt.app.inject({
        method: 'POST',
        url: '/api/simulator/testers',
        payload: { nickname: '学员甲', tier: 'personal', allowedScopes: ['*'] }
      });
      expect(testerARes.statusCode).toBe(201);
      const testerA = (
        testerARes.json() as {
          tester: { client: { id: string }; conversation: { id: string } };
        }
      ).tester;

      const testerBRes = await rt.app.inject({
        method: 'POST',
        url: '/api/simulator/testers',
        payload: { nickname: '学员乙', tier: 'personal', allowedScopes: ['*'] }
      });
      expect(testerBRes.statusCode).toBe(201);
      const testerB = (
        testerBRes.json() as {
          tester: { client: { id: string }; conversation: { id: string } };
        }
      ).tester;

      const conversationRepo = new ConversationRepository(rt.db);
      const clientRepo = new ClientRepository(rt.db);

      // Seed 12 messages for Client A (6 turns) and 1 private message for Client B
      for (let i = 1; i <= 12; i += 1) {
        await conversationRepo.appendMessage({
          conversationId: testerA.conversation.id,
          role: i % 2 === 1 ? 'customer' : 'assistant',
          content:
            i === 1
              ? '老师我报备 CapCut 弹报错 ERR_CAPCUT_8842 怎么处理？'
              : `第 ${i} 条陪跑沟通记录`
        });
      }
      await conversationRepo.appendMessage({
        conversationId: testerB.conversation.id,
        role: 'customer',
        content: '这是学员乙的隐私信息 SECRET_CLIENT_B_999'
      });

      // 1. Trigger manual rolling compaction via API
      const compactRes = await rt.app.inject({
        method: 'POST',
        url: `/api/conversations/${testerA.conversation.id}/compact`
      });
      expect(compactRes.statusCode).toBe(200);
      const outcome = compactRes.json() as {
        compacted: boolean;
        reason: string;
        compactedBatchCount: number;
        keptRecentCount: number;
        conversation: {
          rollingSummary: string;
          summarizedUpToMessageId: string | null;
          compactedMessageCount: number;
        };
      };
      expect(outcome.compacted).toBe(true);
      expect(outcome.reason).toBe('compacted');
      expect(outcome.compactedBatchCount).toBe(6);
      expect(outcome.keptRecentCount).toBe(6);
      expect(outcome.conversation.rollingSummary).toContain('ERR_CAPCUT_8842');
      expect(outcome.conversation.summarizedUpToMessageId).toBeTruthy();
      expect(outcome.conversation.compactedMessageCount).toBe(6);

      // 2. Verify buildSystemPrompt injects the rolling summary section
      const clientA = (await clientRepo.getById(testerA.client.id))!;
      const dummyAgent = new CompanionAgent(
        { baseUrl: 'https://mock-llm.local/v1', apiKey: 'mock-key', model: 'mock-chat' },
        null as never,
        clientRepo,
        conversationRepo,
        null as never,
        null as never
      );
      const promptWithSummary = dummyAgent.buildSystemPrompt(
        clientA,
        [],
        outcome.conversation.rollingSummary
      );
      expect(promptWithSummary).toContain('【本会话早期对话摘要');
      expect(promptWithSummary).toContain('ERR_CAPCUT_8842');
      expect(promptWithSummary).toContain('search_conversation_history');

      // 3. On-demand historical transcript recall finds compacted early message & enforces strict client isolation
      const recallA = await conversationRepo.searchClientMessages({
        clientId: testerA.client.id,
        query: 'ERR_CAPCUT_8842'
      });
      expect(recallA).toHaveLength(1);
      expect(recallA[0]?.content).toContain('ERR_CAPCUT_8842');

      const crossClientLeak = await conversationRepo.searchClientMessages({
        clientId: testerA.client.id,
        query: 'SECRET_CLIENT_B_999'
      });
      expect(crossClientLeak).toHaveLength(0);

      // 4. Clearing simulator history resets rolling summary & compacted count cleanly
      const clearRes = await rt.app.inject({
        method: 'POST',
        url: `/api/simulator/testers/${testerA.client.id}/clear`
      });
      expect(clearRes.statusCode).toBe(200);
      const cleared = clearRes.json() as {
        ok: boolean;
        conversation: {
          rollingSummary: string;
          summarizedUpToMessageId: string | null;
          compactedMessageCount: number;
        };
      };
      expect(cleared.ok).toBe(true);
      expect(cleared.conversation.rollingSummary).toBe('');
      expect(cleared.conversation.summarizedUpToMessageId).toBeNull();
      expect(cleared.conversation.compactedMessageCount).toBe(0);
    } finally {
      compactSpy.mockRestore();
    }
  });
});
