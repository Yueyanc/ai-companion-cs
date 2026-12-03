import { describe, expect, it } from 'vitest';
import {
  CreateActivationCodeInputSchema,
  CreateKnowledgeSourceInputSchema,
  CreateQaInputSchema,
  MAX_CUSTOM_SYSTEM_PROMPT_CHARS,
  SimulatorSendInputSchema,
  UpdateRuntimeSettingsInputSchema
} from './index.js';

describe('@companion/protocol schemas', () => {
  it('validates knowledge source, QA entry, activation code, and simulator input', () => {
    const src = CreateKnowledgeSourceInputSchema.parse({
      name: '小红书陪跑 SOP 知识库',
      sourceType: 'feishu_wiki',
      externalRef: 'https://example.feishu.cn/wiki/wikcn123',
      scopeTag: 'xiaohongshu'
    });
    expect(src.enabled).toBe(true);

    const qa = CreateQaInputSchema.parse({
      question: '小红书笔记曝光卡在 200 怎么办？',
      altQuestions: ['笔记没流量怎么破', '小眼睛只有两百'],
      answer: '先检查标题关键词、封面点击率和是否触发限流词。',
      scopeTag: 'xiaohongshu'
    });
    expect(qa.status).toBe('approved');
    expect(qa.altQuestions).toHaveLength(2);

    const code = CreateActivationCodeInputSchema.parse({
      durationDays: 30,
      dailyQuota: 80,
      allowedScopes: ['general', 'xiaohongshu']
    });
    expect(code.tier).toBe('personal');

    const sim = SimulatorSendInputSchema.parse({
      content: '我今天发了第一条图文，曝光只有 180 怎么办？'
    });
    expect(sim.allowedScopes).toEqual(['*']);

    const longPrompt = '详细陪跑规则说明。'.repeat(2000); // 18,000 chars (> old 6,000 cap)
    const parsedSettings = UpdateRuntimeSettingsInputSchema.parse({
      agent: { customSystemPrompt: longPrompt }
    });
    expect(parsedSettings.agent?.customSystemPrompt?.length).toBe(longPrompt.length);

    const tooLong = UpdateRuntimeSettingsInputSchema.safeParse({
      agent: { customSystemPrompt: 'a'.repeat(MAX_CUSTOM_SYSTEM_PROMPT_CHARS + 1) }
    });
    expect(tooLong.success).toBe(false);
  });
});
