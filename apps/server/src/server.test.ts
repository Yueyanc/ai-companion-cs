import { encrypt, getSignature } from '@wecom/crypto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  extractRerankItems,
  resolveDashScopeMultimodalEmbeddingEndpoint,
  resolveRerankEndpoint
} from './ai/embedding-rerank.js';
import { createCompanionServer, type CompanionRuntime } from './app.js';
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
      filename: 'baobei-error.png',
      mediaType: 'image/png',
      url: tinyPng
    });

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
      username: null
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
    expect(loginRes.json()).toEqual({ ok: true, authenticated: true, username: 'admin' });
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
      username: 'admin'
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
});
