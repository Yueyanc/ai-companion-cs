import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { generateText } from 'ai';
import type { Conversation, ConversationMessage } from '@companion/protocol';
import type { ConversationRepository } from '@companion/db';
import type { LlmConfig } from './companion-agent.js';
import { selectCompactionBatch } from './conversation-context.js';

export interface CompactionOutcome {
  compacted: boolean;
  reason:
    | 'compacted'
    | 'not_found'
    | 'in_flight'
    | 'llm_unconfigured'
    | 'not_needed'
    | 'empty_output';
  compactedBatchCount: number;
  keptRecentCount: number;
  conversation: Conversation | null;
  message?: string;
}

const MAX_TRANSCRIPT_CHARS = 20_000;
const MAX_SUMMARY_CHARS = 1_800;

function formatRoleLabel(role: ConversationMessage['role']): string {
  switch (role) {
    case 'customer':
      return '学员';
    case 'human_agent':
      return '人工运营';
    case 'assistant':
      return '陪跑老师';
    default:
      return '系统';
  }
}

function formatMessageForCompaction(m: ConversationMessage): string {
  const ts = m.createdAt.slice(0, 16).replace('T', ' ');
  const mediaHint =
    m.attachments.length > 0
      ? m.attachments
          .map(a => `[${a.kind === 'video' ? '视频' : '图片'}:${a.filename}]`)
          .join(' ')
      : '';
  const body = m.content.trim().slice(0, 1000);
  const text = [mediaHint, body].filter(Boolean).join(' ');
  return `[${ts}] ${formatRoleLabel(m.role)}：${text || '（空消息）'}`;
}

function stripThinkingBlocks(raw: string): string {
  return raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

export const conversationCompactorRuntime = {
  async generateSummaryText(params: {
    llmCfg: LlmConfig;
    system: string;
    prompt: string;
  }): Promise<string> {
    const provider = createOpenAICompatible({
      name: 'companion-compactor',
      baseURL: params.llmCfg.baseUrl,
      apiKey: params.llmCfg.apiKey
    });
    const res = await generateText({
      model: provider(params.llmCfg.model),
      system: params.system,
      prompt: params.prompt,
      temperature: 0.15
    });
    return res.text;
  }
};

export class ConversationCompactor {
  private readonly inFlight = new Set<string>();

  constructor(
    private readonly conversationRepo: ConversationRepository,
    private readonly getLlmConfig: () => LlmConfig
  ) {}

  /**
   * Fires background rolling compaction without delaying the customer reply.
   */
  scheduleAutoCompaction(conversationId: string): void {
    void this.compactConversation(conversationId, { force: false }).catch(err => {
      console.warn(
        `[ConversationCompactor] auto compaction failed for ${conversationId}:`,
        err instanceof Error ? err.message : String(err)
      );
    });
  }

  async compactConversation(
    conversationId: string,
    options?: { force?: boolean }
  ): Promise<CompactionOutcome> {
    const force = Boolean(options?.force);

    if (this.inFlight.has(conversationId)) {
      const current = await this.conversationRepo.getConversationById(conversationId);
      return {
        compacted: false,
        reason: 'in_flight',
        compactedBatchCount: 0,
        keptRecentCount: 0,
        conversation: current,
        message: '该会话正在压缩上下文中，请稍候'
      };
    }

    const conversation = await this.conversationRepo.getConversationById(conversationId);
    if (!conversation) {
      return {
        compacted: false,
        reason: 'not_found',
        compactedBatchCount: 0,
        keptRecentCount: 0,
        conversation: null,
        message: '会话不存在'
      };
    }

    const llmCfg = this.getLlmConfig();
    if (!llmCfg.apiKey.trim() || !llmCfg.baseUrl.trim()) {
      return {
        compacted: false,
        reason: 'llm_unconfigured',
        compactedBatchCount: 0,
        keptRecentCount: 0,
        conversation,
        message: '尚未配置大模型 API Key，无法压缩上下文'
      };
    }

    const chronological = await this.conversationRepo.listRecentMessagesChronological(
      conversationId,
      200
    );
    const plan = selectCompactionBatch(chronological, conversation.summarizedUpToMessageId, {
      force
    });

    if (!plan.shouldCompact || plan.toCompact.length === 0) {
      return {
        compacted: false,
        reason: 'not_needed',
        compactedBatchCount: 0,
        keptRecentCount: plan.keptRecentCount,
        conversation,
        message: force
          ? `当前未压缩的新消息仅 ${plan.uncompactedCount} 条，暂无需压缩`
          : undefined
      };
    }

    this.inFlight.add(conversationId);
    try {
      const transcriptLines = plan.toCompact.map(formatMessageForCompaction);
      let transcript = transcriptLines.join('\n');
      if (transcript.length > MAX_TRANSCRIPT_CHARS) {
        transcript = transcript.slice(-MAX_TRANSCRIPT_CHARS);
      }

      const systemPrompt = [
        '你是企业微信陪跑会话的「上下文滚动压缩器」。',
        '你的任务是将「已有早期摘要」与「即将滑出短期热窗口的新一批历史对话」合并提炼为一份精炼、高信息密度的结构化交接摘要，让后续陪跑老师无缝接续对话、不丢失任何关键记忆。',
        '',
        '严格要求：',
        '1. 必须按以下 4 个固定分节输出（纯文本，严禁使用 ** 或 # 等 Markdown 符号），没有内容的分节写“暂无”：',
        '【学员当前进展与目标】记录主推项目、发布平台、账号/报备/开白/出单阶段与核心数据',
        '【已排查/已处理事项】记录学员问过什么问题、尝试过哪些操作或方案、结果如何（避免重复建议）',
        '【未解决卡点与下一步约定】记录尚未解决的问题、卡在哪一步、约定好的交作业/复盘/核查事项',
        '【关键细节与原话约束】记录具体报错文案、截图/视频诊断结论、明确纠正过的规则、单价/账号状态等关键细节',
        '2. 冲突覆盖原则：若新对话推翻或更新了旧摘要中的事实（例如换了项目、已通过审核、卡点已解决），必须以新对话为准，删掉过时描述。',
        '3. 严禁编造任何对话里未出现的数据、价格或承诺；略过纯寒暄（“在吗”“好的”“谢谢”）。',
        '4. 控制在 400～1000 字以内，紧凑易读。'
      ].join('\n');

      const userPrompt = [
        `学员称呼：${conversation.clientNickname || '学员'}`,
        conversation.rollingSummary.trim()
          ? `【已有早期摘要】\n${conversation.rollingSummary.trim()}`
          : '【已有早期摘要】\n（无，这是本会话首次压缩）',
        '',
        `【本次待压缩的 ${plan.toCompact.length} 条历史对话（按时间顺序）】`,
        transcript
      ].join('\n');

      const rawSummary = await conversationCompactorRuntime.generateSummaryText({
        llmCfg,
        system: systemPrompt,
        prompt: userPrompt
      });

      const nextSummary = stripThinkingBlocks(rawSummary).slice(0, MAX_SUMMARY_CHARS);
      if (!nextSummary) {
        return {
          compacted: false,
          reason: 'empty_output',
          compactedBatchCount: 0,
          keptRecentCount: plan.keptRecentCount,
          conversation,
          message: '模型返回空摘要，已保留原有上下文'
        };
      }

      const nextCompactedCount =
        (conversation.compactedMessageCount ?? 0) + plan.toCompact.length;
      const updated = await this.conversationRepo.updateRollingSummary(conversationId, {
        rollingSummary: nextSummary,
        summarizedUpToMessageId: plan.nextCursorMessageId,
        compactedMessageCount: nextCompactedCount
      });

      return {
        compacted: true,
        reason: 'compacted',
        compactedBatchCount: plan.toCompact.length,
        keptRecentCount: plan.keptRecentCount,
        conversation: updated
      };
    } finally {
      this.inFlight.delete(conversationId);
    }
  }
}
