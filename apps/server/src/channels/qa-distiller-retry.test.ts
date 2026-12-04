import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  formatLlmUpstreamError,
  isNonSplittableUpstreamOutage,
  isTransientLlmGatewayError,
  QaDistiller,
  qaDistillerRuntime,
  type SourceChatMessage
} from './qa-distiller.js';

function makeMessages(count: number): SourceChatMessage[] {
  return Array.from({ length: count }, (_, idx) => ({
    messageId: `om_${idx + 1}`,
    senderName: idx % 2 === 0 ? '达人' : '运营',
    sentAt: new Date(Date.UTC(2026, 11, 2, 10, idx, 0)).toISOString(),
    content: `第 ${idx + 1} 条群消息：Macaron 拉新最新单价与回填注意事项`
  }));
}

describe('QaDistiller transient gateway retry & split-batch resilience', () => {
  const originalDelays = qaDistillerRuntime.retryDelaysMs;

  afterEach(() => {
    qaDistillerRuntime.retryDelaysMs = originalDelays;
    vi.restoreAllMocks();
  });

  it('recognizes NATIVE_STREAM_RESET wrapped in HTTP 400 and 5xx errors as transient, but not 401/404', () => {
    const streamReset400 = Object.assign(
      new Error(
        'Generation ended without output. Gateway recovery is exhausted; this turn has failed (NATIVE_STREAM_RESET: phase=read, rst=2, frames=0, received=0B).'
      ),
      { statusCode: 400 }
    );
    expect(isTransientLlmGatewayError(streamReset400)).toBe(true);
    expect(isTransientLlmGatewayError(Object.assign(new Error('Bad Gateway'), { statusCode: 502 }))).toBe(true);
    expect(isTransientLlmGatewayError(Object.assign(new Error('Too Many Requests'), { statusCode: 429 }))).toBe(true);
    expect(
      isTransientLlmGatewayError(
        new Error('Cannot connect to API: Client network socket disconnected before secure TLS connection was established')
      )
    ).toBe(true);
    expect(isTransientLlmGatewayError(new Error('Cannot connect to API: other side closed'))).toBe(true);
    expect(isTransientLlmGatewayError(Object.assign(new Error('Invalid API Key'), { statusCode: 401 }))).toBe(false);
    expect(isTransientLlmGatewayError(Object.assign(new Error('Model not found'), { statusCode: 404 }))).toBe(false);
  });

  it('retries transient gateway reset errors automatically and succeeds without failing the backfill', async () => {
    qaDistillerRuntime.retryDelaysMs = [0, 0];
    const distiller = new QaDistiller({
      baseUrl: 'https://mock-gateway.local/v1',
      apiKey: 'test-key',
      model: 'mock-model'
    });

    let calls = 0;
    vi.spyOn(qaDistillerRuntime, 'generateText').mockImplementation(async () => {
      calls += 1;
      if (calls === 1) {
        throw Object.assign(
          new Error(
            'Generation ended without output. Gateway recovery is exhausted; this turn has failed (NATIVE_STREAM_RESET: phase=read, rst=2, frames=0, received=0B).'
          ),
          { statusCode: 400 }
        );
      }
      return JSON.stringify([
        {
          question: 'Macaron 推广单价是多少？',
          altQuestions: ['Macaron 拉新一单多少钱'],
          answer: '当前美区有效新客单价 12 元，需按要求提交回填。',
          scopeTag: 'Macaron',
          riskLevel: 'high',
          confidence: 0.94,
          validUntil: null,
          ttlHours: null,
          evidenceIds: ['M1', 'M2'],
          sanitizationNotes: '已脱敏',
          reason: '群内明确公告了 Macaron 拉新单价'
        }
      ]);
    });

    const out = await distiller.extractCandidatesFromTranscript({
      messages: makeMessages(6),
      defaultScopeTag: 'Macaron',
      sourceLabel: '飞书群 · Macaron'
    });

    expect(calls).toBe(2);
    expect(out).toHaveLength(1);
    expect(out[0]?.question).toContain('Macaron');
  });

  it('automatically splits oversized failing batches into overlapping halves after retries exhaust', async () => {
    qaDistillerRuntime.retryDelaysMs = [0, 0];
    const distiller = new QaDistiller({
      baseUrl: 'https://mock-gateway.local/v1',
      apiKey: 'test-key',
      model: 'mock-model'
    });

    const promptMessageCounts: number[] = [];
    vi.spyOn(qaDistillerRuntime, 'generateText').mockImplementation(async ({ prompt }) => {
      const msgMatches = prompt.match(/^\[M\d+\]/gm) ?? [];
      promptMessageCounts.push(msgMatches.length);
      // Fail any request with >= 16 messages with NATIVE_STREAM_RESET, succeed on smaller split halves!
      if (msgMatches.length >= 16) {
        throw Object.assign(
          new Error('Gateway recovery is exhausted (NATIVE_STREAM_RESET)'),
          { statusCode: 400 }
        );
      }
      const firstHalf = prompt.includes('第 1 条群消息');
      return JSON.stringify([
        {
          question: firstHalf ? '前半批提炼的问题' : '后半批提炼的问题',
          altQuestions: [],
          answer: firstHalf ? '前半批的详细纯文本回答内容。' : '后半批的详细纯文本回答内容。',
          scopeTag: 'Macaron',
          riskLevel: 'low',
          confidence: 0.9,
          validUntil: null,
          ttlHours: null,
          evidenceIds: ['M1'],
          sanitizationNotes: '',
          reason: '分批提炼成功'
        }
      ]);
    });

    const out = await distiller.extractCandidatesFromTranscript({
      messages: makeMessages(20),
      defaultScopeTag: 'Macaron',
      sourceLabel: '飞书群 · Macaron'
    });

    // 3 attempts on full 20-msg batch, then 1 call for 10-msg left half + 1 call for 12-msg right half (2 overlap)
    expect(promptMessageCounts).toEqual([20, 20, 20, 10, 12]);
    expect(out.map(c => c.question)).toEqual(['前半批提炼的问题', '后半批提炼的问题']);
  });

  it('fails immediately on permanent 401 auth errors without wasting retries or splitting', async () => {
    qaDistillerRuntime.retryDelaysMs = [0, 0];
    const distiller = new QaDistiller({
      baseUrl: 'https://mock-gateway.local/v1',
      apiKey: 'bad-key',
      model: 'mock-model'
    });

    let calls = 0;
    vi.spyOn(qaDistillerRuntime, 'generateText').mockImplementation(async () => {
      calls += 1;
      throw Object.assign(new Error('Invalid API key'), { statusCode: 401 });
    });

    await expect(
      distiller.extractCandidatesFromTranscript({
        messages: makeMessages(20),
        defaultScopeTag: 'Macaron'
      })
    ).rejects.toThrow('Invalid API key');
    expect(calls).toBe(1);
  });

  it('does not recursively split on 503 No available accounts and formats clean Chinese error without leaking prompt', async () => {
    qaDistillerRuntime.retryDelaysMs = [0, 0];
    const distiller = new QaDistiller({
      baseUrl: 'https://mock-gateway.local/v1',
      apiKey: 'test-key',
      model: 'mock-model'
    });

    const outageErr = Object.assign(
      new Error('No available accounts: no available accounts'),
      {
        statusCode: 503,
        responseBody: JSON.stringify({
          error: { message: 'No available accounts: no available accounts', type: 'api_error' }
        })
      }
    );
    expect(isNonSplittableUpstreamOutage(outageErr)).toBe(true);
    const formatted = formatLlmUpstreamError(outageErr);
    expect(formatted).toContain('HTTP 503');
    expect(formatted).toContain('No available accounts');

    let calls = 0;
    vi.spyOn(qaDistillerRuntime, 'generateText').mockImplementation(async () => {
      calls += 1;
      throw outageErr;
    });

    await expect(
      distiller.extractCandidatesFromTranscript({
        messages: makeMessages(30),
        defaultScopeTag: 'Dreamina'
      })
    ).rejects.toThrow(/No available accounts/);
    // At most 1 retry (2 total calls), never 21 recursive split retries!
    expect(calls).toBe(2);
  });

  it('processes full long Word/PDF FAQ documents sequentially across all sections when processAllMessages is enabled', async () => {
    qaDistillerRuntime.retryDelaysMs = [0];
    const distiller = new QaDistiller({
      baseUrl: 'https://mock-gateway.local/v1',
      apiKey: 'test-key',
      model: 'mock-model'
    });

    const msgs: SourceChatMessage[] = [
      { messageId: 'm1', senderName: '', sentAt: null, content: '## 一、新手开白问题' },
      { messageId: 'm2', senderName: '', sentAt: null, content: 'Q：第一章开白怎么做？' },
      { messageId: 'm3', senderName: '', sentAt: null, content: 'A：在后台提交第一章开白表单即可。' },
      ...makeMessages(125),
      { messageId: 'm130', senderName: '', sentAt: null, content: '## 六、网盘项目专项FAQ' },
      { messageId: 'm131', senderName: '', sentAt: null, content: 'Q：网盘项目需要回填吗？' },
      { messageId: 'm132', senderName: '', sentAt: null, content: 'A：不需要回填，直接发关键词即可。' }
    ];

    let batchCalls = 0;
    vi.spyOn(qaDistillerRuntime, 'generateText').mockImplementation(async ({ prompt }) => {
      batchCalls += 1;
      if (prompt.includes('第一章开白怎么做')) {
        return JSON.stringify([
          {
            question: '第一章开白怎么做？',
            altQuestions: [],
            answer: '在后台提交第一章开白表单即可。',
            scopeTag: '通用',
            riskLevel: 'low',
            confidence: 0.92,
            validUntil: null,
            ttlHours: null,
            evidenceIds: ['M2', 'M3'],
            sanitizationNotes: '',
            reason: '第一章FAQ'
          }
        ]);
      }
      if (prompt.includes('网盘项目需要回填吗')) {
        return JSON.stringify([
          {
            question: '网盘项目需要回填吗？',
            altQuestions: [],
            answer: '不需要回填，直接发关键词即可。',
            scopeTag: '网盘拉新',
            riskLevel: 'low',
            confidence: 0.92,
            validUntil: null,
            ttlHours: null,
            evidenceIds: ['M1'],
            sanitizationNotes: '',
            reason: '第六章FAQ'
          }
        ]);
      }
      return '[]';
    });

    const out = await distiller.extractCandidatesFromTranscript({
      messages: msgs,
      defaultScopeTag: '通用',
      processAllMessages: true
    });

    expect(batchCalls).toBeGreaterThanOrEqual(3);
    expect(out.map(c => c.question)).toContain('第一章开白怎么做？');
    expect(out.map(c => c.question)).toContain('网盘项目需要回填吗？');
  });
});
