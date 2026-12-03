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

  it('splits flat and Q/A FAQ sections into paired items without splitting normal SOP numbered steps', () => {
    const miniAppFaq = [
      '1.邀请码是多少？',
      '优先使用团长邀请码，绘唐官方邀请码：HT0000',
      '',
      '4.开白显示失败',
      '',
      '账号问题，有些账号加不了白，只能换号',
      '',
      '5.关键词审核失败怎么办?',
      '',
      '请查看驳回原因，修改高风险、违规或重复词后重新提交。',
      '',
      '项目收益什么时候结算?',
      '',
      '6.不同的项目结算周期不同，请以项目详情页和收益台展示为准。',
      '',
      '例:PineDrama项目-订单更新-T+3',
      '',
      '7.为什么要回填链接?',
      '',
      '回填用于项目方验证内容发布和数据归因。',
      '',
      '17能不能保证有收益?',
      '',
      '不能保证。项目结果取决于项目规则和执行质量。'
    ].join('\n');

    const faqChunks = chunkMarkdownWithBreadcrumbs('小程序FAQ', miniAppFaq);
    expect(faqChunks).toHaveLength(6);

    const settlementChunk = faqChunks.find(c => c.headingPath.includes('项目收益什么时候结算'));
    expect(settlementChunk).toBeDefined();
    expect(settlementChunk?.headingPath).toBe('小程序FAQ > 项目收益什么时候结算?');
    expect(settlementChunk?.content).toContain('6.不同的项目结算周期不同');
    expect(settlementChunk?.content).toContain('PineDrama项目-订单更新-T+3');
    expect(settlementChunk?.content).not.toContain('7.为什么要回填链接');

    const guaranteeChunk = faqChunks.find(c => c.headingPath.includes('能不能保证有收益'));
    expect(guaranteeChunk).toBeDefined();
    expect(guaranteeChunk?.content).toContain('不能保证。项目结果取决于项目规则和执行质量。');

    // Explicit Q1/Q2 FAQ must NOT split numbered sub-steps inside an A: answer
    const qaFaq = [
      '## 一、设备与环境类问题',
      '',
      'Q1：必须用全新的手机养号吗？',
      '',
      'A：按下面三步操作：',
      '1. 卸载旧版应用',
      '2. 清理本地缓存',
      '3. 用流量重新登录',
      '',
      '**Q2：家里的 WiFi 可以用吗？**',
      '',
      '**A：优先使用手机 4G/5G 流量。**'
    ].join('\n');
    const qaChunks = chunkMarkdownWithBreadcrumbs('常见问题答疑（FAQ）', qaFaq);
    expect(qaChunks).toHaveLength(2);
    expect(qaChunks[0]?.headingPath).toContain('Q1：必须用全新的手机养号吗？');
    expect(qaChunks[0]?.content).toContain('3. 用流量重新登录');
    expect(qaChunks[1]?.headingPath).toContain('Q2：家里的 WiFi 可以用吗？');
    expect(qaChunks[1]?.content).toContain('4G/5G 流量');

    // Normal numbered SOP step lists MUST stay together in one chunk
    const sopSteps = [
      '# 报备开白流程',
      '1. 打开绘唐小程序',
      '2. 点击目标项目立即推广',
      '3. 提交账号主页链接等待审核',
      '4. 开白通过后发布视频并回填'
    ].join('\n');
    const sopChunks = chunkMarkdownWithBreadcrumbs('推广教程', sopSteps);
    expect(sopChunks).toHaveLength(1);
    expect(sopChunks[0]?.content).toContain('1. 打开绘唐小程序');
    expect(sopChunks[0]?.content).toContain('4. 开白通过后发布视频并回填');
  });

  it('surfaces exact lexical/BM25 matches in top-5 even when vector top-10 is crowded by other docs', async () => {
    const db = await createTestDb();
    const kb = new KnowledgeRepository(db);

    const queryVec = fakeUnitVector(16, 0);
    const orthogonalVec = fakeUnitVector(16, 7);

    // Populate 10 competitor chunks with PERFECT cosine=1.0 vector similarity + generic "项目"/"结算" words
    for (let i = 0; i < 10; i += 1) {
      await kb.upsertDocWithChunks({
        docToken: `docx_competitor_${i}`,
        title: `竞品项目${i}结算说明`,
        scopeTag: 'general',
        contentMarkdown: `项目结算规则说明 ${i}`,
        chunks: [
          {
            headingPath: `竞品项目${i} > 结算方式`,
            content: `[竞品项目${i} > 结算方式]\n本项目按周结算收益，详见单价表 ${i}。`,
            embedding: queryVec
          }
        ]
      });
    }

    // Target FAQ chunk has orthogonal vector (cosine=0.0) so it is completely absent from vector top-10,
    // but contains the exact literal query phrase "项目收益什么时候结算?"
    await kb.upsertDocWithChunks({
      docToken: 'docx_miniapp_faq',
      title: '小程序FAQ',
      scopeTag: 'general',
      contentMarkdown: '项目收益什么时候结算?\n6.不同的项目结算周期不同，请以项目详情页和收益台展示为准。',
      chunks: [
        {
          headingPath: '小程序FAQ > 项目收益什么时候结算?',
          content: '[小程序FAQ > 项目收益什么时候结算?]\n项目收益什么时候结算?\n6.不同的项目结算周期不同，请以项目详情页和收益台展示为准。',
          embedding: orthogonalVec
        }
      ]
    });

    const docHits = await kb.searchDocChunksHybrid({
      query: '项目收益什么时候结算?',
      queryEmbedding: queryVec,
      allowedScopes: ['*'],
      limit: 5
    });
    expect(docHits[0]?.docTitle).toBe('小程序FAQ');

    // Same invariant for approved Q&A hybrid search
    for (let i = 0; i < 8; i += 1) {
      await kb.createQa(
        {
          question: `项目${i}收益怎么算`,
          altQuestions: [],
          answer: `按有效拉新结算 ${i}`,
          scopeTag: 'general',
          status: 'approved',
          sourceLabel: '测试',
          sanitizationNotes: ''
        },
        queryVec
      );
    }
    await kb.createQa(
      {
        question: '项目收益什么时候结算？',
        altQuestions: [],
        answer: '不同项目周期不同，以收益台展示为准。',
        scopeTag: 'general',
        status: 'approved',
        sourceLabel: '测试',
        sanitizationNotes: ''
      },
      orthogonalVec
    );

    const qaHits = await kb.searchApprovedQaHybrid({
      query: '项目收益什么时候结算?',
      queryEmbedding: queryVec,
      allowedScopes: ['*'],
      limit: 5
    });
    expect(qaHits[0]?.question).toBe('项目收益什么时候结算？');
  });
});
