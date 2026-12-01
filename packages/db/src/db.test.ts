import { afterEach, describe, expect, it } from 'vitest';
import {
  chunkMarkdownWithBreadcrumbs,
  ClientRepository,
  ConversationRepository,
  FollowupRepository,
  KnowledgeRepository,
  openCompanionDatabase,
  type CompanionDatabase
} from './index.js';

function fakeUnitVector(dims: number, seedIdx: number): number[] {
  const vec = new Array<number>(dims).fill(0);
  vec[seedIdx % dims] = 1;
  return vec;
}

describe('@companion/db (PGlite + pgvector)', () => {
  const openDbs: CompanionDatabase[] = [];

  async function createTestDb(): Promise<CompanionDatabase> {
    const db = await openCompanionDatabase({ databaseUrl: ':memory:', embeddingDimensions: 16 });
    openDbs.push(db);
    return db;
  }

  afterEach(async () => {
    while (openDbs.length > 0) {
      await openDbs.pop()?.close();
    }
  });

  it('enforces scope isolation and draft gating on hybrid pgvector + keyword search', async () => {
    const db = await createTestDb();
    const kb = new KnowledgeRepository(db);

    const chunks = chunkMarkdownWithBreadcrumbs(
      '小红书起号 SOP',
      '# 封面点击率优化\n标题要包含精准搜索关键词，封面主体占比不低于 60%。\n\n## 客户专属机密\n某品牌大客户内部返点 15%。'
    );
    expect(chunks).toHaveLength(2);
    expect(chunks[0]?.headingPath).toBe('小红书起号 SOP > 封面点击率优化');

    await kb.upsertDocWithChunks({
      docToken: 'docx_public_1',
      title: '小红书起号 SOP',
      scopeTag: 'xiaohongshu',
      contentMarkdown: '# 封面点击率优化\n标题要包含精准搜索关键词。',
      chunks: [{ ...chunks[0]!, embedding: fakeUnitVector(16, 1) }]
    });

    await kb.upsertDocWithChunks({
      docToken: 'docx_private_1',
      title: '某品牌专属报价',
      scopeTag: 'client:acme',
      contentMarkdown: '内部底价 3000 元。',
      chunks: [{ headingPath: '某品牌专属报价', content: '内部底价 3000 元。', embedding: fakeUnitVector(16, 1) }]
    });

    // Draft QA MUST NOT be visible; approved QA within scope MUST be visible
    await kb.createQa(
      {
        question: '内部底价是多少',
        altQuestions: [],
        answer: '3000',
        scopeTag: 'general',
        status: 'draft',
        sourceLabel: '飞书群提炼',
        sanitizationNotes: '待审核'
      },
      fakeUnitVector(16, 1)
    );
    await kb.createQa(
      {
        question: '小红书曝光卡 200 怎么办',
        altQuestions: ['小眼睛只有200'],
        answer: '先查敏感词和封面点击率。',
        scopeTag: 'xiaohongshu',
        status: 'approved',
        sourceLabel: '运营审核通过',
        sanitizationNotes: ''
      },
      fakeUnitVector(16, 1)
    );

    const docHits = await kb.searchDocChunksHybrid({
      query: '封面点击率',
      queryEmbedding: fakeUnitVector(16, 1),
      allowedScopes: ['general', 'xiaohongshu']
    });
    expect(docHits.map(h => h.scopeTag)).toEqual(['xiaohongshu']);
    expect(docHits.some(h => h.scopeTag === 'client:acme')).toBe(false);

    const qaHits = await kb.searchApprovedQaHybrid({
      query: '曝光卡 200',
      queryEmbedding: fakeUnitVector(16, 1),
      allowedScopes: ['general', 'xiaohongshu']
    });
    expect(qaHits).toHaveLength(1);
    expect(qaHits[0]?.question).toContain('200');
  });

  it('tracks client isolation, 48h/5-msg WeCom KF window, activation codes, and message idempotency', async () => {
    const db = await createTestDb();
    const clients = new ClientRepository(db);
    const convs = new ConversationRepository(db);
    const followups = new FollowupRepository(db);

    const c1 = await clients.upsertClient({
      openKfId: 'wk_main',
      externalUserId: 'wm_user_a',
      nickname: '王老板',
      tier: 'personal'
    });
    const c2 = await clients.upsertClient({
      openKfId: 'wk_main',
      externalUserId: 'wm_user_b',
      nickname: '李女士',
      tier: 'agency'
    });

    // Mem0 fact isolation + superseding
    const m1 = await clients.addMemory({ clientId: c1.id, category: 'stage', fact: '正在做图文起号' });
    await clients.addMemory({ clientId: c2.id, category: 'stage', fact: '大客户年度直播代运营' });
    await clients.supersedeMemory(m1.id, c1.id);
    await clients.addMemory({ clientId: c1.id, category: 'stage', fact: '已切换短视频赛道' });

    const c1Mems = await clients.listActiveMemories(c1.id);
    expect(c1Mems.map(m => m.fact)).toEqual(['已切换短视频赛道']);

    // WeCom 48h / 5-msg window
    await clients.recordCustomerInbound(c1.id);
    expect(await clients.consumeWeComWindowQuota(c1.id)).toBe(true);
    const afterQuota = await clients.getById(c1.id);
    expect(afterQuota?.windowQuotaLeft).toBe(4);

    // Personal activation code redemption (atomic max_uses=1)
    const code = await clients.createActivationCode({
      tier: 'personal',
      durationDays: 30,
      dailyQuota: 100,
      allowedScopes: ['general', 'xiaohongshu'],
      maxUses: 1,
      note: '测试体验码'
    });
    const okRedeem = await clients.redeemActivationCode(c1.id, code.code);
    expect(okRedeem.ok).toBe(true);
    expect(okRedeem.client?.allowedScopes).toContain('xiaohongshu');
    const secondRedeem = await clients.redeemActivationCode(c2.id, code.code);
    expect(secondRedeem.ok).toBe(false);

    // Conversation message dedup + follow-up scheduling
    const conv = await convs.getOrCreateActiveConversation({
      clientId: c1.id,
      openKfId: c1.openKfId,
      externalUserId: c1.externalUserId
    });
    const first = await convs.appendMessage({
      conversationId: conv.id,
      externalMsgId: 'wx_msg_001',
      role: 'customer',
      content: '你好'
    });
    const dup = await convs.appendMessage({
      conversationId: conv.id,
      externalMsgId: 'wx_msg_001',
      role: 'customer',
      content: '你好'
    });
    expect(first.inserted).toBe(true);
    expect(dup.inserted).toBe(false);

    const job = await followups.createJob({
      clientId: c1.id,
      topic: '检查第一条笔记数据',
      promptHint: '询问曝光和点击率',
      scheduledAt: new Date(Date.now() - 1000).toISOString()
    });
    const due = await followups.listDueJobs();
    expect(due.map(j => j.id)).toContain(job.id);
  });
});
