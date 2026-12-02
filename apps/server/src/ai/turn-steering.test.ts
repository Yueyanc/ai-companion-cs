import { generateText, stepCountIs, tool } from 'ai';
import { MockLanguageModelV3 } from 'ai/test';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ActiveTurnRegistry } from './turn-steering.js';

const ZERO_USAGE = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 10, text: 10, reasoning: 0 }
};

describe('ActiveTurnRegistry & real-time mid-turn steering', () => {
  it('injects a follow-up user message into an in-flight tool-use turn and resolves delivered=true', async () => {
    const registry = new ActiveTurnRegistry();
    const session = registry.begin({
      conversationId: 'conv_1',
      openKfId: 'wk_1',
      externalUserId: 'wx_user_1'
    });

    expect(registry.getByConversationId('conv_1')).toBe(session);
    expect(registry.getByWeComKey('wk_1', 'wx_user_1')).toBe(session);

    let callCount = 0;
    const seenUserTextsPerStep: string[][] = [];
    let releaseTool!: () => void;
    const toolStarted = new Promise<void>(resolve => {
      releaseTool = resolve;
    });

    let finishTool!: () => void;
    const toolGate = new Promise<void>(resolve => {
      finishTool = resolve;
    });

    const mockModel = new MockLanguageModelV3({
      doGenerate: async options => {
        callCount += 1;
        const userTexts = options.prompt
          .filter(m => m.role === 'user')
          .map(m =>
            m.content
              .filter(p => p.type === 'text')
              .map(p => p.text)
              .join('')
          );
        seenUserTextsPerStep.push(userTexts);

        if (callCount === 1) {
          return {
            content: [
              {
                type: 'tool-call',
                toolCallId: 'tc_1',
                toolName: 'search_docs',
                input: JSON.stringify({ query: 'CapCut 报备' })
              }
            ],
            finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
            usage: ZERO_USAGE,
            warnings: []
          };
        }

        return {
          content: [
            {
              type: 'text',
              text: `收到你的补充，已结合 TikTok 美区规则一起回复（共收到 ${userTexts.length} 条用户消息）`
            }
          ],
          finishReason: { unified: 'stop', raw: 'stop' },
          usage: ZERO_USAGE,
          warnings: []
        };
      }
    });

    session.markLlmStarted();
    const genPromise = generateText({
      model: mockModel,
      messages: [{ role: 'user', content: 'CapCut 怎么报备？' }],
      tools: {
        search_docs: tool({
          description: 'search docs',
          inputSchema: z.object({ query: z.string() }),
          execute: async () => {
            releaseTool();
            await toolGate;
            return { hits: [{ title: 'CapCut 教程' }] };
          }
        })
      },
      stopWhen: stepCountIs(10),
      experimental_steering: session.steering
    }).finally(() => {
      session.close();
    });

    // Wait until the tool is actively running mid-turn, then steer immediately!
    await toolStarted;
    const steerPromise = session.steerAndWaitDelivery({
      id: 'msg_steer_1',
      content: '补充一下，我做的是 TikTok 美区'
    });
    finishTool();

    const [delivered, result] = await Promise.all([steerPromise, genPromise]);

    expect(delivered).toBe(true);
    expect(callCount).toBe(2);
    expect(seenUserTextsPerStep[0]).toEqual(['CapCut 怎么报备？']);
    expect(seenUserTextsPerStep[1]).toEqual([
      'CapCut 怎么报备？',
      '补充一下，我做的是 TikTok 美区'
    ]);
    expect(result.text).toContain('TikTok 美区');
    expect(registry.getByConversationId('conv_1')).toBeUndefined();
    expect(registry.getByWeComKey('wk_1', 'wx_user_1')).toBeUndefined();
  });

  it('resolves steerAndWaitDelivery(false) without hanging when session closes before LLM starts', async () => {
    const registry = new ActiveTurnRegistry();
    const session = registry.begin({
      conversationId: 'conv_offline',
      openKfId: 'wk_1',
      externalUserId: 'wx_user_2'
    });

    const steerPromise = session.steerAndWaitDelivery({
      content: '我还有个问题'
    });
    session.close();

    await expect(steerPromise).resolves.toBe(false);
    await expect(session.steerImmediate({ content: '晚了一步' })).resolves.toBe('idle');
  });

  it('does not evict a newer session when an older session closes', () => {
    const registry = new ActiveTurnRegistry();
    const first = registry.begin({
      conversationId: 'conv_dup',
      openKfId: 'wk_1',
      externalUserId: 'wx_user_3'
    });
    const second = registry.begin({
      conversationId: 'conv_dup',
      openKfId: 'wk_1',
      externalUserId: 'wx_user_3'
    });

    first.close();
    expect(registry.getByConversationId('conv_dup')).toBe(second);
    second.close();
    expect(registry.getByConversationId('conv_dup')).toBeUndefined();
  });
});
