import type { ModelMessage } from 'ai';
import { describe, expect, it } from 'vitest';
import {
  buildRecoverySynthesisMessages,
  inspectTurnCompletion
} from './turn-recovery.js';

describe('inspectTurnCompletion', () => {
  it('marks normal completed multi-step turns as healthy', () => {
    const diag = inspectTurnCompletion({
      finishReason: 'stop',
      rawFinishReason: 'stop',
      steps: [
        {
          finishReason: 'tool-calls',
          content: [
            { type: 'tool-call', toolCallId: 'call_1', toolName: 'search_docs' },
            { type: 'tool-result', toolCallId: 'call_1', toolName: 'search_docs' }
          ]
        },
        {
          finishReason: 'stop',
          content: [{ type: 'text', text: '移动端在起点读书 App 复制链接即可。' }]
        }
      ]
    });

    expect(diag.abnormal).toBe(false);
    expect(diag.unexecutedToolCalls).toEqual([]);
    expect(diag.hasInvalidToolCalls).toBe(false);
    expect(diag.stepCount).toBe(2);
  });

  it('detects an unexecuted dangling tool call when upstream ends with abnormal finishReason', () => {
    const diag = inspectTurnCompletion({
      finishReason: 'other',
      rawFinishReason: 'MALFORMED_FUNCTION_CALL',
      steps: [
        {
          finishReason: 'tool-calls',
          content: [
            { type: 'tool-call', toolCallId: 'call_1', toolName: 'search_docs' },
            { type: 'tool-result', toolCallId: 'call_1', toolName: 'search_docs' },
            { type: 'tool-call', toolCallId: 'call_2', toolName: 'inspect_doc_media' },
            { type: 'tool-result', toolCallId: 'call_2', toolName: 'inspect_doc_media' }
          ]
        },
        {
          finishReason: 'other',
          content: [{ type: 'tool-call', toolCallId: 'call_3', toolName: 'read_full_doc' }]
        }
      ]
    });

    expect(diag.abnormal).toBe(true);
    expect(diag.hasInvalidToolCalls).toBe(false);
    expect(diag.unexecutedToolCalls).toEqual([
      { toolCallId: 'call_3', toolName: 'read_full_doc', invalid: false }
    ]);
  });

  it('detects invalid tool calls with schema/parse errors', () => {
    const diag = inspectTurnCompletion({
      finishReason: 'tool-calls',
      steps: [
        {
          finishReason: 'tool-calls',
          content: [
            {
              type: 'tool-call',
              toolCallId: 'call_bad',
              toolName: 'read_full_doc',
              invalid: true,
              error: new Error('Invalid input for tool read_full_doc: missing docId')
            }
          ]
        }
      ]
    });

    expect(diag.abnormal).toBe(true);
    expect(diag.hasInvalidToolCalls).toBe(true);
    expect(diag.unexecutedToolCalls).toEqual([
      {
        toolCallId: 'call_bad',
        toolName: 'read_full_doc',
        invalid: true,
        error: 'Invalid input for tool read_full_doc: missing docId'
      }
    ]);
  });
});

describe('buildRecoverySynthesisMessages', () => {
  const baseHistory: ModelMessage[] = [
    { role: 'user', content: '起点小说 Id 我在移动端怎么获取呢？' }
  ];

  it('flattens executed tool results into a clean tool-free synthesis prompt without dangling tool_calls', () => {
    const responseMessages: ModelMessage[] = [
      {
        role: 'assistant',
        content: [
          {
            type: 'tool-call',
            toolCallId: 'c1',
            toolName: 'search_docs',
            input: { query: '起点小说 Id 移动端' }
          }
        ]
      },
      {
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolCallId: 'c1',
            toolName: 'search_docs',
            output: {
              type: 'json',
              value: {
                hits: [
                  {
                    docTitle: '起点小说推广教程',
                    headingPath: '一、获取推广权限',
                    content: '移动端：起点读书App内，复制推广的书籍链接，链接内第一串数字为书籍ID'
                  }
                ]
              }
            }
          }
        ]
      },
      {
        role: 'assistant',
        content: [
          {
            type: 'tool-call',
            toolCallId: 'c2',
            toolName: 'inspect_doc_media',
            input: { mediaUrls: ['/api/media/feishu/doc/GvcsbuLSeofawQxeweTcQvPznVh#video'] }
          }
        ]
      },
      {
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolCallId: 'c2',
            toolName: 'inspect_doc_media',
            output: {
              type: 'json',
              value: {
                inspectedCount: 1,
                items: [{ filename: '移动端起点小说开白教程.mp4' }],
                visualContent: '打开起点读书 App，点开目标书籍右上角分享按钮，点复制链接，粘贴后第一串数字就是书籍ID。'
              }
            }
          }
        ]
      },
      // Dangling unexecuted read_full_doc tool call (no matching tool message)
      {
        role: 'assistant',
        content: [
          {
            type: 'tool-call',
            toolCallId: 'c3',
            toolName: 'read_full_doc',
            input: {}
          }
        ]
      }
    ];

    const { messages, extractedToolCount } = buildRecoverySynthesisMessages({
      history: baseHistory,
      responseMessages
    });

    expect(extractedToolCount).toBe(2);
    expect(messages).toHaveLength(2);
    // Must contain NO role:'tool' or dangling tool_calls
    expect(messages.every(m => m.role === 'user' || m.role === 'assistant')).toBe(true);
    const synthesisPrompt = String(messages[1]?.content ?? '');
    expect(synthesisPrompt).toContain('起点小说推广教程');
    expect(synthesisPrompt).toContain('链接内第一串数字为书籍ID');
    expect(synthesisPrompt).toContain('打开起点读书 App，点开目标书籍右上角分享按钮');
    expect(synthesisPrompt).toContain('不要再调用任何工具');
  });

  it('handles zero executed tools and outbound attachments gracefully', () => {
    const { messages, extractedToolCount } = buildRecoverySynthesisMessages({
      history: baseHistory,
      responseMessages: [],
      outboundAttachmentsCount: 1
    });

    expect(extractedToolCount).toBe(0);
    expect(messages).toHaveLength(2);
    const prompt = String(messages[1]?.content ?? '');
    expect(prompt).toContain('不要再调用任何工具');
    expect(prompt).toContain('相关配图/教学视频素材已经随本条消息自动发给学员');
  });

  it('respects maxDigestChars cap when tool payloads are very large', () => {
    const hugeMarkdown = '这是一段很长的SOP正文。'.repeat(500);
    const responseMessages: ModelMessage[] = [
      {
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolCallId: 'c_big',
            toolName: 'read_full_doc',
            output: {
              type: 'json',
              value: {
                title: '超长文档',
                contentMarkdown: hugeMarkdown
              }
            }
          }
        ]
      }
    ];

    const { messages, extractedToolCount } = buildRecoverySynthesisMessages({
      history: baseHistory,
      responseMessages,
      maxDigestChars: 500
    });

    expect(extractedToolCount).toBe(1);
    const prompt = String(messages[1]?.content ?? '');
    expect(prompt.length).toBeLessThan(1200);
    expect(prompt).toContain('后续工具输出已截断');
  });

  it('extracts earlier steps tool results even when the final step responseMessages has zero tool results (content_filter)', () => {
    const steps = [
      {
        finishReason: 'tool-calls',
        response: {
          messages: [
            {
              role: 'tool' as const,
              content: [
                {
                  type: 'tool-result' as const,
                  toolCallId: 'step1_doc',
                  toolName: 'search_docs',
                  output: {
                    type: 'json' as const,
                    value: {
                      hits: [
                        {
                          docTitle: '起点小说推广教程',
                          headingPath: '一、获取推广权限',
                          content: '移动端：起点读书App内，复制推广的书籍链接，链接内第一串数字为书籍ID'
                        }
                      ]
                    }
                  }
                }
              ]
            }
          ]
        }
      },
      {
        finishReason: 'content-filter',
        content: [
          { type: 'tool-call', toolCallId: 'step2_read', toolName: 'read_full_doc' },
          { type: 'tool-call', toolCallId: 'step2_vid', toolName: 'inspect_doc_media' }
        ],
        response: {
          messages: [
            {
              role: 'assistant' as const,
              content: [
                {
                  type: 'tool-call' as const,
                  toolCallId: 'step2_read',
                  toolName: 'read_full_doc',
                  input: { docId: 'doc_1' }
                }
              ]
            }
          ]
        }
      }
    ];

    const { messages, extractedToolCount } = buildRecoverySynthesisMessages({
      history: baseHistory,
      steps,
      responseMessages: steps[1]!.response.messages
    });

    expect(extractedToolCount).toBe(1);
    const prompt = String(messages[1]?.content ?? '');
    expect(prompt).toContain('起点小说推广教程');
    expect(prompt).toContain('链接内第一串数字为书籍ID');
  });
});
