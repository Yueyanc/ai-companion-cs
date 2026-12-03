import {
  KnowledgeRepository,
  openCompanionDatabase,
  type CompanionDatabase
} from '@companion/db';
import { afterEach, describe, expect, it } from 'vitest';
import { createCompanionServer, type CompanionRuntime } from '../app.js';
import type { ServerConfig } from '../config.js';

function fakeVec(dims = 32, seed = 1): number[] {
  const arr = new Array<number>(dims).fill(0);
  arr[seed % dims] = 1;
  return arr;
}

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
    rerank: {
      baseUrl: 'https://api.siliconflow.cn/v1',
      apiKey: '',
      model: 'BAAI/bge-reranker-v2-m3'
    },
    feishu: {
      mode: 'disabled',
      larkCliProfile: 'brain',
      appId: '',
      appSecret: '',
      alertChatId: ''
    },
    wecom: {
      corpId: 'ww_test_corp',
      kfSecret: '',
      token: '',
      encodingAesKey: '',
      defaultOpenKfId: 'wk_main',
      defaultServicerUserId: 'op_1',
      debounceMs: 50
    },
    langfuse: { publicKey: '', secretKey: '', baseUrl: '' },
    agent: { brandName: '绘唐 / 漫像工坊', customSystemPrompt: '', extraHandoffKeywords: '' },
    build: {
      version: 'v1.8.3',
      commitSha: 'testsha',
      buildDate: '2026-12-03T00:00:00Z',
      buildType: 'source',
      githubRepo: 'Yueyanc/ai-companion-cs',
      opsDataDir: null
    },
    ...overrides
  };
}

const HUB_CATALOG_MD = `
> 📌 ## **热门项目收益一览**

> 💡 ### **Macaron 小说拉新**｜当前推荐
>
> **赚钱方式：**用户下载 App，并搜索口令阅读小说。

> 💡 ### **Dreamina 出境项目**｜当前暂停
>
> **赚钱方式：**用户通过指定锚点完成拉新。

> 💡 ### **Dola 拉新**｜当前速推
>
> **赚钱方式：**用户浏览视频后，在 24 小时内下载并使用 App。

> 💡 ### **PineDrama 短剧拉新**｜当前速推
>
> **赚钱方式：**美国 40 元/人，墨西哥 6 元/人，巴西 4.5 元/人。
`.trim();

describe('verify_project_status secondary verification', () => {
  const openDbs: CompanionDatabase[] = [];
  const runtimes: CompanionRuntime[] = [];

  afterEach(async () => {
    while (openDbs.length > 0) {
      await openDbs.pop()?.close();
    }
    while (runtimes.length > 0) {
      await runtimes.pop()?.close();
    }
  });

  it('accurately distinguishes active, paused-in-catalog, conflicting-QA-vs-catalog, archived-only, and resumed projects without cross-project bleed', async () => {
    const db = await openCompanionDatabase({ databaseUrl: ':memory:', embeddingDimensions: 32 });
    openDbs.push(db);
    const kb = new KnowledgeRepository(db);

    // 1. Seed hub catalog doc + individual SOP docs
    await kb.upsertDocWithChunks({
      docToken: 'hub_catalog',
      title: '【绘唐】达人推广中心',
      scopeTag: 'general',
      contentMarkdown: HUB_CATALOG_MD,
      chunks: [{ headingPath: '热门项目收益一览', content: HUB_CATALOG_MD, embedding: fakeVec(32, 1) }]
    });

    await kb.upsertDocWithChunks({
      docToken: 'sop_dreamina',
      title: 'Dreamina 出镜项目推广',
      scopeTag: 'general',
      contentMarkdown: '# Dreamina 教程\n这是旧教程步骤。',
      chunks: [{ headingPath: 'Dreamina 教程', content: '这是旧教程步骤。', embedding: fakeVec(32, 2) }]
    });

    await kb.upsertDocWithChunks({
      docToken: 'sop_hongguo',
      title: '红果漫剧推广教程',
      scopeTag: 'general',
      contentMarkdown: '# 红果漫剧\n国内漫剧拉新操作步骤。',
      chunks: [{ headingPath: '红果漫剧', content: '国内漫剧拉新操作步骤。', embedding: fakeVec(32, 3) }]
    });

    const archivedDoc = await kb.upsertDocWithChunks({
      docToken: 'sop_old_project',
      title: '星海短剧拉新教程',
      scopeTag: 'general',
      contentMarkdown: '# 星海短剧\n老项目教程。',
      chunks: [{ headingPath: '星海短剧', content: '老项目教程。', embedding: fakeVec(32, 4) }]
    });
    await db.query('UPDATE knowledge_docs SET archived = TRUE WHERE id = $1', [archivedDoc.id]);

    // 2. Seed Macaron pause Q&A (which also mentions 红果漫剧 as a recommended alternative!)
    await kb.createQa(
      {
        question: '马卡龙（Macaron / ReadForever）小说推广项目现在还能做吗？',
        altQuestions: ['Macaron 还能推广吗'],
        answer:
          '马卡龙（即Macaron，与ReadForever为同一小说推广项目）已于2026年10月8日起正式暂停推广，具体恢复时间需等待后续正式通知。新手建议先改做红果漫剧。',
        scopeTag: '小说推文',
        status: 'approved',
        sourceLabel: '飞书运营群公告',
        sanitizationNotes: '',
        sourceOccurredAt: '2026-10-08T08:00:00Z'
      },
      fakeVec(32, 5)
    );

    // 3. Seed a project that paused earlier and resumed later
    await kb.createQa(
      {
        question: '猫箱项目暂停了吗？',
        altQuestions: [],
        answer: '猫箱拉新项目于2026年10月1日临时暂停推广维护。',
        scopeTag: 'general',
        status: 'approved',
        sourceLabel: '飞书运营群公告',
        sanitizationNotes: '',
        sourceOccurredAt: '2026-10-01T08:00:00Z'
      },
      fakeVec(32, 6)
    );
    await kb.createQa(
      {
        question: '猫箱拉新项目恢复了吗？',
        altQuestions: [],
        answer: '猫箱拉新项目现已恢复正常推广，达人可以正常开白和回填。',
        scopeTag: 'general',
        status: 'approved',
        sourceLabel: '飞书运营群公告',
        sanitizationNotes: '',
        sourceOccurredAt: '2026-11-25T08:00:00Z'
      },
      fakeVec(32, 7)
    );

    const reports = await kb.inspectProjectStatusSignals({
      projectNames: ['Dreamina', 'Dola', 'Macaron', '红果漫剧', '星海短剧'],
      allowedScopes: ['*']
    });
    const byName = new Map(reports.map(r => [r.projectName, r]));

    // Dreamina: marked 当前暂停 in catalog even though its SOP doc is active
    expect(byName.get('Dreamina')?.statusHint).toBe('likely_paused_or_delisted');
    expect(byName.get('Dreamina')?.docSignals.some(d => d.hasPauseOrDelistSignal)).toBe(true);

    // Dola: adjacent below Dreamina｜当前暂停 in the same catalog, must stay clean 'active'!
    expect(byName.get('Dola')?.statusHint).toBe('active');
    expect(byName.get('Dola')?.docSignals.some(d => d.hasPauseOrDelistSignal)).toBe(false);

    // Macaron: catalog still says 当前推荐, but Q&A says 正式暂停推广 -> conflicting_check_dates!
    expect(byName.get('Macaron')?.statusHint).toBe('conflicting_check_dates');
    expect(byName.get('Macaron')?.qaNotices.some(q => q.hasPauseOrDelistSignal)).toBe(true);

    // 红果漫剧: only mentioned as alternative in Macaron's pause Q&A -> MUST NOT inherit Macaron's pause signal!
    expect(byName.get('红果漫剧')?.statusHint).toBe('active_no_pause_notice');
    expect(byName.get('红果漫剧')?.qaNotices).toHaveLength(0);

    // 星海短剧: only archived doc exists -> likely_paused_or_delisted
    expect(byName.get('星海短剧')?.statusHint).toBe('likely_paused_or_delisted');
    expect(byName.get('星海短剧')?.archivedDocTitles).toContain('星海短剧拉新教程');

    // Separate check for 猫箱 (paused Oct 1, resumed Nov 25 -> active!)
    const maoxiangRes = await kb.inspectProjectStatusSignals({
      projectNames: ['猫箱', '完全不存在的项目XYZ'],
      allowedScopes: ['*']
    });
    expect(maoxiangRes[0]?.statusHint).toBe('active');
    expect(maoxiangRes[1]?.statusHint).toBe('unverified');
  });

  it('wires verify_project_status tool and system prompt rule into CompanionAgent cleanly', async () => {
    const rt = await createCompanionServer({ config: makeTestConfig() });
    runtimes.push(rt);

    const kb = new KnowledgeRepository(rt.db);
    await kb.upsertDocWithChunks({
      docToken: 'hub_catalog_agent',
      title: '【绘唐】达人推广中心',
      scopeTag: 'general',
      contentMarkdown: HUB_CATALOG_MD,
      chunks: [{ headingPath: '热门项目收益一览', content: HUB_CATALOG_MD, embedding: fakeVec(32, 1) }]
    });

    const agent = (
      rt.orchestrator as unknown as {
        getAgent: () => {
          buildSystemPrompt: (client: unknown, memories: unknown[]) => string;
          buildAgentTools: (ctx: unknown) => {
            verify_project_status: {
              execute: (args: { projectNames: string[] }) => Promise<{
                checkedAtBeijing: string;
                results: Array<{ projectName: string; statusHint: string }>;
                guidance: string;
              }>;
            };
          };
        };
      }
    ).getAgent();

    const fakeClient = {
      id: 'cli_verify',
      openKfId: 'wk_main',
      externalUserId: 'wm_verify',
      nickname: '新手小王',
      tier: 'personal',
      allowedScopes: ['*']
    };

    const prompt = agent.buildSystemPrompt(fakeClient, []);
    expect(prompt).toContain('verify_project_status');
    expect(prompt).toContain('当前北京时间日期');
    // Ensure old hardcoded paused project examples were removed from generic system prompt intro
    expect(prompt).not.toContain('选推广项目（CapCut、Dreamina、Dola、Macaron');

    const toolTraces: Array<{ toolName: string; resultPreview: string }> = [];
    const citations: Array<{ kind: string; id: string; title: string }> = [];
    const tools = agent.buildAgentTools({
      client: fakeClient,
      conversation: { id: 'conv_verify' },
      toolTraces,
      citations,
      outboundAttachments: [],
      handoffState: { handedOff: false, handoffReason: null }
    });

    const out = await tools.verify_project_status.execute({
      projectNames: ['PineDrama', 'Dreamina']
    });
    expect(out.results.find(r => r.projectName === 'PineDrama')?.statusHint).toBe('active');
    expect(out.results.find(r => r.projectName === 'Dreamina')?.statusHint).toBe(
      'likely_paused_or_delisted'
    );
    expect(toolTraces).toHaveLength(1);
    expect(toolTraces[0]?.toolName).toBe('verify_project_status');
    expect(toolTraces[0]?.resultPreview).toContain('PineDrama(在推)');
    expect(toolTraces[0]?.resultPreview).toContain('Dreamina(已暂停/下架)');
    expect(citations.length).toBeGreaterThan(0);
  });
});
