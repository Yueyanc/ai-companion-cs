import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConversationRepository } from '@companion/db';
import { CreateQaInputSchema } from '@companion/protocol';
import { createCompanionServer, type CompanionRuntime } from '../app.js';
import type { ServerConfig } from '../config.js';

function makeTestConfig(): ServerConfig {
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
      kfSecret: 'kf_test_secret',
      token: '',
      encodingAesKey: '',
      defaultOpenKfId: 'wk_test_kf',
      defaultServicerUserId: 'op_1',
      debounceMs: 50
    },
    langfuse: { publicKey: '', secretKey: '', baseUrl: '' },
    agent: { brandName: '绘唐 / 漫像工坊', customSystemPrompt: '', extraHandoffKeywords: '' },
    build: {
      version: 'v1.8.7',
      commitSha: 'testsha',
      buildDate: '2026-12-04T00:00:00Z',
      buildType: 'source',
      githubRepo: 'Yueyanc/ai-companion-cs',
      opsDataDir: null
    }
  };
}

describe('WeCom KF msg_send_fail receipt & fail_type=13 one-shot safe retry', () => {
  let rt: CompanionRuntime | null = null;

  afterEach(async () => {
    vi.restoreAllMocks();
    if (rt) {
      await rt.close();
      rt = null;
    }
  });

  it('tracks wecomMsgIds, marks blocked AI replies as recovered, auto-resends a URL-free safe text once, and never loops', async () => {
    const sentPayloads: Array<{ content: string; msgid: string }> = [];
    let sendSeq = 0;
    let nextSyncEvents: Array<Record<string, unknown>> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/gettoken')) {
        return new Response(
          JSON.stringify({ errcode: 0, errmsg: 'ok', access_token: 'tok_mock', expires_in: 7200 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/kf/send_msg')) {
        sendSeq += 1;
        const body = JSON.parse(String(init?.body ?? '{}')) as { text?: { content?: string } };
        const msgid = `wecom_out_${sendSeq}`;
        sentPayloads.push({ content: body.text?.content ?? '', msgid });
        return new Response(JSON.stringify({ errcode: 0, errmsg: 'ok', msgid }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (url.includes('/kf/sync_msg')) {
        const events = nextSyncEvents;
        nextSyncEvents = [];
        return new Response(
          JSON.stringify({
            errcode: 0,
            errmsg: 'ok',
            next_cursor: `cur_${Date.now()}`,
            has_more: 0,
            msg_list: events
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });

    rt = await createCompanionServer({ config: makeTestConfig(), logger: false });
    const convRepo = new ConversationRepository(rt.db);

    // Seed an approved QA containing risky links/terms (offline retrieval preview returns it directly)
    await rt.orchestrator.createQa(
      CreateQaInputSchema.parse({
        question: '海外项目怎么准备网络和剪辑',
        answer:
          '第一步准备电脑魔法：https://bdoos.com/ ，苹果 ID 购买：https://www.zhanghaoya.com/?from=10794 ，剪映 5.9 破解版：https://pan.baidu.com/s/1ya_iW0?pwd=f745 提取码 f745',
        scopeTag: 'general',
        sourceLabel: 'test_qa',
        status: 'approved'
      })
    );

    // 1. Customer sends a question -> AI replies via WeCom
    const turn = await rt.orchestrator.processCustomerMessageBatch({
      openKfId: 'wk_test_kf',
      externalUserId: 'wm_user_01',
      messages: [{ externalMsgId: 'in_1', content: '海外项目怎么准备网络和剪辑' }],
      combinedContent: '海外项目怎么准备网络和剪辑',
      deliverViaWeCom: true
    });

    expect(sentPayloads).toHaveLength(1);
    expect(turn.assistantMessage?.delivery?.state).toBe('sent');
    expect(turn.assistantMessage?.delivery?.wecomMsgIds).toEqual(['wecom_out_1']);

    // 2. WeCom asynchronously pushes msg_send_fail with fail_type=13 for wecom_out_1
    nextSyncEvents = [
      {
        msgid: 'evt_fail_1',
        send_time: Math.floor(Date.now() / 1000),
        origin: 4,
        msgtype: 'event',
        event: {
          event_type: 'msg_send_fail',
          fail_type: 13,
          fail_msgid: 'wecom_out_1',
          open_kfid: 'wk_test_kf',
          external_userid: 'wm_user_01'
        }
      }
    ];
    await rt.orchestrator.handleWeComCallbackEvent({ token: 'cb_tok_1', openKfId: 'wk_test_kf' });

    // Auto-retry should have fired exactly once with sanitized URL-free text!
    expect(sentPayloads).toHaveLength(2);
    const retryPayload = sentPayloads[1]!;
    expect(retryPayload.msgid).toBe('wecom_out_2');
    expect(retryPayload.content).not.toMatch(/https?:\/\//i);
    expect(retryPayload.content).not.toMatch(/bdoos|zhanghaoya|baidu/i);
    expect(retryPayload.content).not.toMatch(/魔法|破解版|苹果 ID 购买|提取码/);
    expect(retryPayload.content).toContain('5.9');

    const msgsAfterRetry = await convRepo.listMessages(turn.conversation.id, 20);
    const origAfter = msgsAfterRetry.find(m => m.id === turn.assistantMessage!.id)!;
    expect(origAfter.delivery?.state).toBe('recovered');
    expect(origAfter.delivery?.failType).toBe(13);
    expect(origAfter.delivery?.autoRetried).toBe(true);
    expect(origAfter.delivery?.retryMessageId).toBeTruthy();

    const retryMsg = msgsAfterRetry.find(m => m.id === origAfter.delivery?.retryMessageId)!;
    expect(retryMsg.modelUsed).toBe('wecom-safe-retry');
    expect(retryMsg.delivery?.state).toBe('sent');
    expect(retryMsg.delivery?.wecomMsgIds).toEqual(['wecom_out_2']);

    // 3. Loop-proof guard: even if wecom_out_2 also fails with fail_type=13, NO 3rd message is sent
    nextSyncEvents = [
      {
        msgid: 'evt_fail_2',
        send_time: Math.floor(Date.now() / 1000),
        origin: 4,
        msgtype: 'event',
        event: {
          event_type: 'msg_send_fail',
          fail_type: 13,
          fail_msgid: 'wecom_out_2',
          open_kfid: 'wk_test_kf',
          external_userid: 'wm_user_01'
        }
      }
    ];
    await rt.orchestrator.handleWeComCallbackEvent({ token: 'cb_tok_2', openKfId: 'wk_test_kf' });

    expect(sentPayloads).toHaveLength(2);
    const retryAfterFail = await convRepo.getMessageById(retryMsg.id);
    expect(retryAfterFail?.delivery?.state).toBe('failed');
    expect(retryAfterFail?.delivery?.failType).toBe(13);

    // 4. Human reply blocked with fail_type=13 is marked failed, NEVER silently rewritten
    const humanMsg = await rt.orchestrator.sendHumanReply(
      turn.conversation.id,
      '看这里 https://bdoos.com/',
      'WangYiHua'
    );
    expect(sentPayloads).toHaveLength(3);
    expect(humanMsg.delivery?.wecomMsgIds).toEqual(['wecom_out_3']);

    nextSyncEvents = [
      {
        msgid: 'evt_fail_3',
        send_time: Math.floor(Date.now() / 1000),
        origin: 4,
        msgtype: 'event',
        event: {
          event_type: 'msg_send_fail',
          fail_type: 13,
          fail_msgid: 'wecom_out_3',
          open_kfid: 'wk_test_kf',
          external_userid: 'wm_user_01'
        }
      }
    ];
    await rt.orchestrator.handleWeComCallbackEvent({ token: 'cb_tok_3', openKfId: 'wk_test_kf' });

    expect(sentPayloads).toHaveLength(3);
    const humanAfterFail = await convRepo.getMessageById(humanMsg.id);
    expect(humanAfterFail?.delivery?.state).toBe('failed');
    expect(humanAfterFail?.delivery?.failType).toBe(13);
    expect(humanAfterFail?.delivery?.autoRetried).toBe(false);
  });

  it('delivers AI handoff farewell reply BEFORE transitioning WeCom service_state to 3 (avoiding errcode 95018) and falls back to state 4 on release', async () => {
    const callOrder: string[] = [];
    let sessionState = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/gettoken')) {
        return new Response(
          JSON.stringify({ errcode: 0, errmsg: 'ok', access_token: 'tok_mock', expires_in: 7200 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/kf/send_msg')) {
        callOrder.push(`send_msg@state=${sessionState}`);
        // Enforce real WeCom rule: once service_state becomes 3, kf/send_msg fails with 95018!
        if (sessionState !== 0 && sessionState !== 1) {
          return new Response(
            JSON.stringify({ errcode: 95018, errmsg: 'send msg session status invalid' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({ errcode: 0, errmsg: 'ok', msgid: 'wecom_handoff_farewell_1' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/kf/service_state/trans')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { service_state: number };
        callOrder.push(`trans:${sessionState}->${body.service_state}`);
        if (sessionState === 3 && body.service_state === 1) {
          return new Response(
            JSON.stringify({ errcode: 95018, errmsg: 'invalid state transition 3->1' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        sessionState = body.service_state;
        return new Response(JSON.stringify({ errcode: 0, errmsg: 'ok' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });

    rt = await createCompanionServer({ config: makeTestConfig(), logger: false });

    // Trigger immediate handoff via explicit keyword ("转人工")
    const turn = await rt.orchestrator.processCustomerMessageBatch({
      openKfId: 'wk_test_kf',
      externalUserId: 'wm_handoff_user',
      messages: [{ externalMsgId: 'in_handoff_1', content: '我要找人工处理退款' }],
      combinedContent: '我要找人工处理退款',
      deliverViaWeCom: true
    });

    expect(turn.agentOutput.handedOff).toBe(true);
    expect(turn.assistantMessage?.delivery?.state).toBe('sent');
    expect(turn.assistantMessage?.delivery?.wecomMsgIds).toEqual(['wecom_handoff_farewell_1']);
    expect(callOrder).toEqual(['send_msg@state=0', 'trans:0->3']);
    expect(sessionState).toBe(3);

    // Releasing conversation back to AI should gracefully fall back from 3->1 to 3->4
    const released = await rt.orchestrator.releaseConversationToAi(turn.conversation.id);
    expect(released?.mode).toBe('ai_active');
    expect(callOrder).toEqual(['send_msg@state=0', 'trans:0->3', 'trans:3->1', 'trans:3->4']);
    expect(sessionState).toBe(4);
  });
});
