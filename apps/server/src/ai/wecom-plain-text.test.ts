import type { Client } from '@companion/protocol';
import type { UIMessageChunk } from 'ai';
import { describe, expect, it } from 'vitest';
import { CompanionAgent } from './companion-agent.js';
import {
  createPlainTextUIMessageTransform,
  stripMarkdownToPlainText
} from './wecom-plain-text.js';

async function runStreamThroughTransform(
  chunks: UIMessageChunk[]
): Promise<{ text: string; passthroughTypes: string[] }> {
  const input = new ReadableStream<UIMessageChunk>({
    start(controller) {
      for (const c of chunks) controller.enqueue(c);
      controller.close();
    }
  });
  const transformed = input.pipeThrough(createPlainTextUIMessageTransform());
  const reader = transformed.getReader();
  let text = '';
  const passthroughTypes: string[] = [];

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value.type === 'text-delta') {
      text += value.delta;
    } else {
      passthroughTypes.push(value.type);
    }
  }
  return { text, passthroughTypes };
}

describe('wecom-plain-text markdown sanitizer', () => {
  it('strips common Markdown formatting cleanly into Enterprise WeChat plain text', () => {
    const raw = [
      '### 操作步骤',
      '',
      '- **第一步**：打开 [绘唐平台](https://example.com/a_b) 提交 `报备`',
      '- *第二步*：发视频并带 ~~旧标签~~ 新话题',
      '> 注意：开白通过后再发',
      '---',
      '| 地区 | 单价 |',
      '| --- | --- |',
      '| 美区 | 15元 |',
      '```text',
      '回填格式：账号ID + 视频链接',
      '```'
    ].join('\n');

    expect(stripMarkdownToPlainText(raw)).toBe(
      [
        '操作步骤',
        '',
        '第一步：打开 绘唐平台 https://example.com/a_b 提交 报备',
        '第二步：发视频并带 旧标签 新话题',
        '注意：开白通过后再发',
        '地区，单价',
        '美区，15元',
        '回填格式：账号ID + 视频链接'
      ].join('\n')
    );
  });

  it('preserves hashtags, dimensions/math, masked phones, URLs, and normal numbered steps', () => {
    const raw = [
      '#CapCut 美区视频分辨率用 1080*1920，单价 15*2=30 元。',
      '话题带 #小说推文 和 #漫剧 就行，链接 https://example.com/foo_bar__baz#sec',
      '手机号 138****1234 绑定后按下面走：',
      '1、先报备开白',
      '2、发视频后回填链接，差价 -5元'
    ].join('\n');

    expect(stripMarkdownToPlainText(raw)).toBe(raw);
  });

  it('sanitizes fragmented streaming text-delta chunks identically while passing reasoning/tool chunks through', async () => {
    const raw =
      '### 流程\n- **先报备**：去 [后台](https://a.com/x_y) 提交\n#CapCut 分辨率 1080*1920\n---\n```text\n回填ID\n```\n| 地区 | 价格 |\n| --- | --- |\n| 美区 | 15元 |\n1. **再回填**就行';

    for (const step of [1, 2, 5]) {
      const deltas: UIMessageChunk[] = [
        { type: 'start' },
        { type: 'reasoning-start', id: 'r1' },
        { type: 'reasoning-delta', id: 'r1', delta: '**内部思考**保留原文' },
        { type: 'reasoning-end', id: 'r1' },
        { type: 'text-start', id: 't1' }
      ];
      for (let i = 0; i < raw.length; i += step) {
        deltas.push({ type: 'text-delta', id: 't1', delta: raw.slice(i, i + step) });
      }
      deltas.push({ type: 'text-end', id: 't1' }, { type: 'finish', finishReason: 'stop' });

      const { text, passthroughTypes } = await runStreamThroughTransform(deltas);
      expect(text).toBe(stripMarkdownToPlainText(raw));
      expect(passthroughTypes).toContain('reasoning-delta');
      expect(passthroughTypes).toContain('finish');
    }
  });
});

describe('CompanionAgent human-like WeCom system prompt', () => {
  it('enforces real-human persona and plain-text zero-Markdown WeCom rules without overly strict length caps', () => {
    const agent = new CompanionAgent(
      { baseUrl: 'https://api.deepseek.com/v1', apiKey: '', model: 'deepseek-chat' },
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      undefined,
      {
        brandName: '绘唐 / 漫像工坊',
        customSystemPrompt: '本周主推 CapCut 海外拉新。',
        extraHandoffKeywords: '团长返点, 对公结算'
      }
    );

    const mockClient: Client = {
      id: 'cli_1',
      openKfId: 'wk_1',
      externalUserId: 'ext_1',
      nickname: '阿强',
      tier: 'personal',
      stage: '新手刚起步',
      industry: 'CapCut',
      allowedScopes: ['general', 'CapCut'],
      planExpiresAt: null,
      dailyQuota: 50,
      dailyUsedCount: 0,
      dailyUsedDate: null,
      windowExpiresAt: null,
      windowQuotaLeft: 5,
      assignedServicerId: null,
      notes: '',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    const prompt = agent.buildSystemPrompt(mockClient, []);
    expect(prompt).not.toContain('AI 拉新陪跑教练');
    expect(prompt).not.toContain('25～100 字');
    expect(prompt).toContain('一线真人运营陪跑老师');
    expect(prompt).toContain('严禁 Markdown');
    expect(prompt).toContain('普通纯文本');
    expect(prompt).toContain('本周主推 CapCut 海外拉新。');
    expect(prompt).toContain('团长返点 / 对公结算');
  });
});
