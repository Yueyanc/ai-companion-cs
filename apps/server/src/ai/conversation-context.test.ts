import type { ModelMessage } from 'ai';
import type { ConversationMessage } from '@companion/protocol';
import { describe, expect, it } from 'vitest';
import {
  pruneHistoricalText,
  pruneStepMessages,
  selectCompactionBatch,
  selectHotWindowMessages
} from './conversation-context.js';

function makeMsg(
  idx: number,
  overrides: Partial<ConversationMessage> = {}
): ConversationMessage {
  return {
    id: `msg_${String(idx).padStart(3, '0')}`,
    conversationId: 'conv_test',
    externalMsgId: null,
    role: idx % 2 === 1 ? 'customer' : 'assistant',
    content: `第 ${idx} 条测试消息内容`,
    reasoningText: '',
    attachments: [],
    toolTraces: [],
    citations: [],
    modelUsed: null,
    createdAt: new Date(Date.UTC(2026, 11, 1, 10, 0, idx)).toISOString(),
    ...overrides
  };
}

describe('conversation-context (T3-style layered memory & heavy-payload pruning)', () => {
  it('selects up to 30 messages within token budget, skips system messages, and respects compaction cursor', () => {
    const msgs: ConversationMessage[] = [];
    for (let i = 1; i <= 34; i += 1) {
      msgs.push(makeMsg(i));
    }
    msgs.splice(10, 0, makeMsg(999, { role: 'system', content: '系统提示' }));

    // Without cursor: caps at 30 non-system messages
    const uncapped = selectHotWindowMessages(msgs);
    expect(uncapped.messages).toHaveLength(30);
    expect(uncapped.messages[0]?.id).toBe('msg_005');
    expect(uncapped.messages.some(m => m.role === 'system')).toBe(false);
    expect(uncapped.truncatedByBudget).toBe(true);

    // With cursor at msg_020: returns msg_021..msg_034 (14 messages, zero duplication)
    const afterCursor = selectHotWindowMessages(msgs, {
      summarizedUpToMessageId: 'msg_020'
    });
    expect(afterCursor.messages).toHaveLength(14);
    expect(afterCursor.messages[0]?.id).toBe('msg_021');
    expect(afterCursor.messages[afterCursor.messages.length - 1]?.id).toBe('msg_034');

    // Continuity floor: if cursor is at msg_032 (only 2 newer), keeps latest 6 messages for smooth phrasing
    const floor = selectHotWindowMessages(msgs, {
      summarizedUpToMessageId: 'msg_032'
    });
    expect(floor.messages).toHaveLength(6);
    expect(floor.messages[0]?.id).toBe('msg_029');
  });

  it('enforces token budget while preserving minMessages floor and prunes older multimodal attachments', () => {
    const msgs: ConversationMessage[] = [];
    for (let i = 1; i <= 20; i += 1) {
      const hasImg = i === 3 || i === 13 || i === 17 || i === 19;
      msgs.push(
        makeMsg(i, {
          role: i % 2 === 1 ? 'customer' : 'assistant',
          content: `消息${i}：` + '详细操作步骤和排查记录'.repeat(30),
          attachments: hasImg
            ? [
                {
                  kind: 'image',
                  url: `/api/media/img_${i}`,
                  mediaType: 'image/png',
                  filename: `shot_${i}.png`
                }
              ]
            : []
        })
      );
    }

    const tight = selectHotWindowMessages(msgs, {
      maxTokens: 2000,
      minMessages: 8
    });
    expect(tight.truncatedByBudget).toBe(true);
    expect(tight.messages.length).toBeGreaterThanOrEqual(8);
    expect(tight.messages.length).toBeLessThan(20);

    // Media pruning: only latest 2 customer media messages inside recency window keep full payloads
    const full = selectHotWindowMessages(msgs, { maxTokens: 50_000 });
    const keptMediaIds = Array.from(full.keepFullMediaIndices).map(
      idx => full.messages[idx]?.id
    );
    expect(keptMediaIds).toEqual(['msg_017', 'msg_019']);
  });

  it('keeps recent 6 messages verbatim and head+tail prunes oversized older historical texts', () => {
    const longText = `开头重要前提：${'A'.repeat(1200)}结尾最终结论`;

    expect(pruneHistoricalText(longText, 0)).toBe(longText);
    expect(pruneHistoricalText(longText, 5)).toBe(longText);

    const pruned = pruneHistoricalText(longText, 6);
    expect(pruned.length).toBeLessThan(longText.length);
    expect(pruned).toContain('开头重要前提');
    expect(pruned).toContain('结尾最终结论');
    expect(pruned).toContain('search_conversation_history');
  });

  it('prunes older reasoning, heavy tool outputs, and earlier-turn inline media during multi-step prepareStep', () => {
    const hugeDoc = '这里是超长飞书 SOP 正文步骤。'.repeat(400);
    const messages: ModelMessage[] = [
      {
        role: 'user',
        content: [
          { type: 'text', text: '上轮发的旧截图' },
          { type: 'image', image: 'data:image/png;base64,OLD_IMAGE_DATA', mediaType: 'image/png' },
          { type: 'text', text: '__COMPANION_VIDEO_PART__:old_vid_1__' }
        ]
      },
      { role: 'assistant', content: '好的，上轮截图我看了。' },
      {
        role: 'user',
        content: [
          { type: 'text', text: '这是当前这一轮的新报错截图' },
          { type: 'image', image: 'data:image/png;base64,CURRENT_IMAGE_DATA', mediaType: 'image/png' }
        ]
      },
      {
        role: 'assistant',
        content: [
          { type: 'reasoning', text: '很长的第一步思考过程...' },
          {
            type: 'tool-call',
            toolCallId: 'call_1',
            toolName: 'read_full_doc',
            input: { docId: 'doc_capcut' }
          }
        ]
      },
      {
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolCallId: 'call_1',
            toolName: 'read_full_doc',
            output: {
              type: 'json',
              value: {
                docId: 'doc_capcut',
                title: 'CapCut 报备教程',
                scopeTag: 'capcut',
                tags: ['CapCut'],
                contentMarkdown: hugeDoc,
                mediaRefs: [{ url: '/api/media/feishu/doc/img1', kind: 'image', label: '图1' }]
              }
            }
          }
        ]
      },
      {
        role: 'assistant',
        content: [
          { type: 'reasoning', text: '第二步思考过程...' },
          {
            type: 'tool-call',
            toolCallId: 'call_2',
            toolName: 'search_qa',
            input: { query: 'CapCut 报错' }
          }
        ]
      },
      {
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolCallId: 'call_2',
            toolName: 'search_qa',
            output: {
              type: 'json',
              value: { hits: [{ id: 'qa_1', question: 'Q', answer: 'A'.repeat(2000) }] }
            }
          }
        ]
      },
      {
        role: 'assistant',
        content: [
          {
            type: 'tool-call',
            toolCallId: 'call_3',
            toolName: 'inspect_doc_media',
            input: { mediaUrls: ['/api/media/feishu/doc/img1'], question: '按钮在哪' }
          }
        ]
      },
      {
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolCallId: 'call_3',
            toolName: 'inspect_doc_media',
            output: {
              type: 'json',
              value: { inspectedCount: 1, visualContent: '图中按钮说明'.repeat(400) }
            }
          }
        ]
      }
    ];

    const pruned = pruneStepMessages(messages, { stepNumber: 3 });

    // 1. Earlier-turn user message had its inline image & video sentinel folded
    const earlierUser = pruned[0]!;
    expect(Array.isArray(earlierUser.content)).toBe(true);
    const earlierParts = earlierUser.content as Array<{ type: string; text?: string }>;
    expect(earlierParts.some(p => p.type === 'image')).toBe(false);
    expect(earlierParts.some(p => p.text?.includes('__COMPANION_VIDEO_PART__'))).toBe(false);

    // 2. Current-turn (last) user message keeps its image 100% intact!
    const currentUser = pruned[2]!;
    const currentParts = currentUser.content as Array<{ type: string; image?: string }>;
    expect(currentParts.some(p => p.type === 'image' && p.image === 'data:image/png;base64,CURRENT_IMAGE_DATA')).toBe(true);

    // 3. Earlier assistant reasoning parts were stripped while keeping tool-call intact
    const step1Assistant = pruned[3]!;
    const step1Parts = step1Assistant.content as Array<{ type: string }>;
    expect(step1Parts.some(p => p.type === 'reasoning')).toBe(false);
    expect(step1Parts.some(p => p.type === 'tool-call')).toBe(true);

    // 4. Older heavy tool-result (call_1 read_full_doc) was folded in-place with pairing & doc metadata intact
    const oldToolMsg = pruned[4]!;
    const oldToolPart = (oldToolMsg.content as Array<{
      toolCallId: string;
      toolName: string;
      output: { type: string; value: Record<string, unknown> };
    }>)[0]!;
    expect(oldToolPart.toolCallId).toBe('call_1');
    expect(oldToolPart.toolName).toBe('read_full_doc');
    expect(oldToolPart.output.value.pruned).toBe(true);
    expect(oldToolPart.output.value.docId).toBe('doc_capcut');
    expect(oldToolPart.output.value.title).toBe('CapCut 报备教程');
    expect(JSON.stringify(oldToolPart.output.value).length).toBeLessThan(900);

    // 5. Latest 2 tool messages (call_2 and call_3) remain completely untouched!
    const recentTool2 = pruned[6]!;
    const recentTool2Part = (recentTool2.content as Array<{
      output: { value: { hits: Array<{ answer: string }> } };
    }>)[0]!;
    expect(recentTool2Part.output.value.hits[0]?.answer.length).toBe(2000);

    const recentTool3 = pruned[8]!;
    const recentTool3Part = (recentTool3.content as Array<{
      output: { value: { visualContent: string } };
    }>)[0]!;
    expect(recentTool3Part.output.value.visualContent.length).toBe('图中按钮说明'.length * 400);
  });

  it('triggers rolling compaction accurately on message threshold, token threshold, and manual force', () => {
    const shortMsgs = Array.from({ length: 10 }, (_, i) => makeMsg(i + 1));

    // Auto mode: 10 short msgs -> not needed
    const autoShort = selectCompactionBatch(shortMsgs, null);
    expect(autoShort.shouldCompact).toBe(false);

    // Manual force mode: 10 msgs -> compacts 4 oldest, keeps 6 newest
    const manualShort = selectCompactionBatch(shortMsgs, null, { force: true });
    expect(manualShort.shouldCompact).toBe(true);
    expect(manualShort.reason).toBe('manual_force');
    expect(manualShort.toCompact).toHaveLength(4);
    expect(manualShort.keptRecentCount).toBe(6);
    expect(manualShort.nextCursorMessageId).toBe('msg_004');

    // Auto mode: 26 short msgs -> compacts 14 oldest, keeps 12 newest
    const longMsgs = Array.from({ length: 26 }, (_, i) => makeMsg(i + 1));
    const autoLong = selectCompactionBatch(longMsgs, null);
    expect(autoLong.shouldCompact).toBe(true);
    expect(autoLong.reason).toBe('auto_message_threshold');
    expect(autoLong.toCompact).toHaveLength(14);
    expect(autoLong.keptRecentCount).toBe(12);
    expect(autoLong.nextCursorMessageId).toBe('msg_014');

    // Incremental: after compacting up to msg_014, msg_015..msg_026 (12 msgs) doesn't re-trigger
    const afterFirst = selectCompactionBatch(longMsgs, 'msg_014');
    expect(afterFirst.shouldCompact).toBe(false);

    // Auto token threshold: 16 very verbose messages (> 8000 tokens) triggers early compaction
    const verboseMsgs = Array.from({ length: 16 }, (_, i) =>
      makeMsg(i + 1, { content: '这是一段很长的学员实操问题与排查记录说明。'.repeat(45) })
    );
    const autoTokens = selectCompactionBatch(verboseMsgs, null);
    expect(autoTokens.shouldCompact).toBe(true);
    expect(autoTokens.reason).toBe('auto_token_threshold');
    expect(autoTokens.toCompact).toHaveLength(4);
    expect(autoTokens.keptRecentCount).toBe(12);
  });
});
