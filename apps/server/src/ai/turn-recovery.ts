import type { ModelMessage } from 'ai';

export interface UnexecutedToolCallInfo {
  toolCallId: string;
  toolName: string;
  invalid: boolean;
  error?: string;
}

export interface TurnCompletionDiagnostics {
  stepCount: number;
  finishReason: string;
  rawFinishReason?: string;
  unexecutedToolCalls: UnexecutedToolCallInfo[];
  hasInvalidToolCalls: boolean;
  abnormal: boolean;
}

interface StepLike {
  finishReason?: string;
  rawFinishReason?: string;
  content?: ReadonlyArray<unknown>;
  toolCalls?: ReadonlyArray<unknown>;
  toolResults?: ReadonlyArray<unknown>;
  response?: {
    messages?: ReadonlyArray<ModelMessage>;
  };
}

const MAX_RECOVERY_DIGEST_CHARS = 16_000;

function extractErrorText(err: unknown): string {
  if (!err) return '';
  if (typeof err === 'string') return err;
  if (err instanceof Error) return err.message;
  if (typeof err === 'object' && 'message' in err && typeof (err as { message?: unknown }).message === 'string') {
    return (err as { message: string }).message;
  }
  try {
    return JSON.stringify(err).slice(0, 240);
  } catch {
    return String(err).slice(0, 240);
  }
}

/**
 * Inspects completed multi-step AI SDK results to detect silent early termination:
 * - invalid / malformed tool calls skipped by `executeToolsFromStream`
 * - tool calls never paired with a `tool-result` or `tool-error`
 * - non-standard finish reasons (`other`, `length`, `content-filter`, `error`, etc.)
 */
export function inspectTurnCompletion(params: {
  steps: ReadonlyArray<StepLike>;
  finishReason?: string;
  rawFinishReason?: string;
}): TurnCompletionDiagnostics {
  const { steps, finishReason = 'unknown', rawFinishReason } = params;
  const answeredIds = new Set<string>();

  for (const step of steps) {
    if (Array.isArray(step.content)) {
      for (const rawPart of step.content) {
        if (!rawPart || typeof rawPart !== 'object') continue;
        const part = rawPart as Record<string, unknown>;
        if (
          (part.type === 'tool-result' || part.type === 'tool-error') &&
          typeof part.toolCallId === 'string'
        ) {
          answeredIds.add(part.toolCallId);
        }
      }
    }
    if (Array.isArray(step.toolResults)) {
      for (const rawRes of step.toolResults) {
        if (!rawRes || typeof rawRes !== 'object') continue;
        const res = rawRes as Record<string, unknown>;
        if (typeof res.toolCallId === 'string') {
          answeredIds.add(res.toolCallId);
        }
      }
    }
  }

  const unexecutedMap = new Map<string, UnexecutedToolCallInfo>();
  const collectToolCall = (rawCall: unknown) => {
    if (!rawCall || typeof rawCall !== 'object') return;
    const call = rawCall as Record<string, unknown>;
    if (call.type && call.type !== 'tool-call') return;
    const toolCallId = typeof call.toolCallId === 'string' ? call.toolCallId : '';
    const toolName = typeof call.toolName === 'string' ? call.toolName : 'unknown_tool';
    if (!toolCallId) return;
    const invalid = call.invalid === true;
    if (invalid || !answeredIds.has(toolCallId)) {
      const error = invalid ? extractErrorText(call.error) : undefined;
      unexecutedMap.set(toolCallId, {
        toolCallId,
        toolName,
        invalid,
        ...(error ? { error } : {})
      });
    }
  };

  for (const step of steps) {
    if (Array.isArray(step.content)) {
      for (const part of step.content) {
        if (part && typeof part === 'object' && (part as { type?: unknown }).type === 'tool-call') {
          collectToolCall(part);
        }
      }
    }
    if (Array.isArray(step.toolCalls)) {
      for (const call of step.toolCalls) {
        collectToolCall(call);
      }
    }
  }

  const unexecutedToolCalls = Array.from(unexecutedMap.values());
  const hasInvalidToolCalls = unexecutedToolCalls.some(tc => tc.invalid);
  const abnormalFinish = finishReason !== 'stop' && finishReason !== 'tool-calls';

  return {
    stepCount: steps.length,
    finishReason,
    ...(rawFinishReason !== undefined ? { rawFinishReason } : {}),
    unexecutedToolCalls,
    hasInvalidToolCalls,
    abnormal: unexecutedToolCalls.length > 0 || abnormalFinish
  };
}

function unwrapToolOutputValue(output: unknown): { isError: boolean; value: unknown } {
  if (!output || typeof output !== 'object') {
    return { isError: false, value: output };
  }
  const obj = output as Record<string, unknown>;
  if (obj.type === 'json' && 'value' in obj) {
    return { isError: false, value: obj.value };
  }
  if (obj.type === 'text' && 'value' in obj) {
    return { isError: false, value: obj.value };
  }
  if (obj.type === 'error-text' && 'value' in obj) {
    return { isError: true, value: obj.value };
  }
  if (obj.type === 'error-json' && 'value' in obj) {
    return { isError: true, value: obj.value };
  }
  return { isError: false, value: output };
}

function formatSingleToolDigest(toolName: string, rawOutput: unknown, forceError = false): string {
  const { isError, value } = unwrapToolOutputValue(rawOutput);
  if (forceError || isError) {
    return `[工具 ${toolName} 失败] ${extractErrorText(value).slice(0, 400)}`;
  }

  if (typeof value === 'string') {
    return `[工具 ${toolName}]\n${value.slice(0, 2400)}`;
  }

  if (!value || typeof value !== 'object') {
    return `[工具 ${toolName}] ${String(value ?? '')}`;
  }

  const obj = value as Record<string, unknown>;
  if (typeof obj.error === 'string' && obj.error.trim()) {
    return `[工具 ${toolName} 返回提示] ${obj.error.trim().slice(0, 400)}`;
  }

  if (toolName === 'inspect_doc_media') {
    const visualContent =
      typeof obj.visualContent === 'string' ? obj.visualContent.trim().slice(0, 4000) : '';
    const items = Array.isArray(obj.items)
      ? obj.items
          .map(item => {
            const rec = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
            return String(rec.filename ?? rec.url ?? '').trim();
          })
          .filter(Boolean)
          .join('、')
      : '';
    return `[工具 inspect_doc_media 文档图片/视频识别结果${items ? `（${items}）` : ''}]\n${visualContent || '无可读画面文字'}`;
  }

  if (toolName === 'read_full_doc') {
    const title = typeof obj.title === 'string' ? obj.title : '';
    const content =
      typeof obj.contentMarkdown === 'string' ? obj.contentMarkdown.trim().slice(0, 5000) : '';
    return `[工具 read_full_doc 完整文档《${title}》]\n${content}`;
  }

  if (toolName === 'search_docs' && Array.isArray(obj.hits)) {
    const hits = obj.hits as Array<Record<string, unknown>>;
    if (hits.length === 0) return '[工具 search_docs] 未命中相关文档';
    const blocks = hits.slice(0, 5).map((h, i) => {
      const title = String(h.docTitle ?? '').trim();
      const heading = String(h.headingPath ?? '').trim();
      const content = String(h.content ?? '').trim().slice(0, 1400);
      return `${i + 1}. 《${title}》${heading ? `（${heading}）` : ''}\n${content}`;
    });
    return `[工具 search_docs 命中 ${hits.length} 个片段]\n${blocks.join('\n\n')}`;
  }

  if (toolName === 'search_qa' && Array.isArray(obj.hits)) {
    const hits = obj.hits as Array<Record<string, unknown>>;
    if (hits.length === 0) return '[工具 search_qa] 未命中标准 Q&A';
    const blocks = hits.slice(0, 4).map((h, i) => {
      const q = String(h.question ?? '').trim();
      const a = String(h.answer ?? '').trim().slice(0, 900);
      return `${i + 1}. 问：${q}\n答：${a}`;
    });
    return `[工具 search_qa 命中 ${hits.length} 条精选 Q&A]\n${blocks.join('\n\n')}`;
  }

  if (toolName === 'search_conversation_history' && Array.isArray(obj.hits)) {
    const hits = obj.hits as Array<Record<string, unknown>>;
    if (hits.length === 0) return '[工具 search_conversation_history] 未检索到匹配历史记录';
    const blocks = hits.slice(0, 8).map((h, i) => {
      const role = String(h.role ?? '').trim();
      const at = String(h.createdAt ?? '').trim();
      const content = String(h.content ?? '').trim().slice(0, 500);
      return `${i + 1}. [${role}${at ? ` ${at}` : ''}] ${content}`;
    });
    return `[工具 search_conversation_history 命中 ${hits.length} 条历史记录]\n${blocks.join('\n')}`;
  }

  if (toolName === 'send_doc_media') {
    const sent = Array.isArray(obj.sent) ? obj.sent : [];
    const summary = typeof obj.summary === 'string' ? obj.summary : `已发送 ${sent.length} 个媒体素材`;
    return `[工具 send_doc_media] ${summary}`;
  }

  if (toolName === 'update_client_memory') {
    return `[工具 update_client_memory] 已新增 ${Number(obj.addedCount ?? 0)} 条记忆，归档 ${Number(obj.supersededCount ?? 0)} 条`;
  }

  if (toolName === 'schedule_followup') {
    return `[工具 schedule_followup] 已预约跟进任务`;
  }

  try {
    return `[工具 ${toolName}]\n${JSON.stringify(obj).slice(0, 1200)}`;
  } catch {
    return `[工具 ${toolName}] 执行完成`;
  }
}

/**
 * Builds a clean, tool-free `ModelMessage[]` for a recovery synthesis pass whenever the main
 * multi-step tool loop terminates with empty text (e.g., due to a malformed/unexecuted tool call
 * or premature upstream finish reason).
 *
 * Intentionally flattens executed tool results into a plain user context note instead of replaying
 * raw `tool_calls` / `role: "tool"` messages so the follow-up call works reliably across all
 * OpenAI-compatible gateways (Gemini, DeepSeek, Claude, Qwen, GPT) with zero `tools` attached.
 */
export function buildRecoverySynthesisMessages(params: {
  history: ReadonlyArray<ModelMessage>;
  steps?: ReadonlyArray<StepLike>;
  responseMessages?: ReadonlyArray<ModelMessage>;
  outboundAttachmentsCount?: number;
  maxDigestChars?: number;
}): {
  messages: ModelMessage[];
  extractedToolCount: number;
} {
  const maxDigestChars = params.maxDigestChars ?? MAX_RECOVERY_DIGEST_CHARS;
  const sections: string[] = [];
  const seenToolCallIds = new Set<string>();

  const pushToolPart = (rawPart: unknown) => {
    if (!rawPart || typeof rawPart !== 'object') return;
    const part = rawPart as Record<string, unknown>;
    if (part.type !== 'tool-result' && part.type !== 'tool-error') return;
    const toolCallId = typeof part.toolCallId === 'string' ? part.toolCallId : '';
    if (toolCallId) {
      if (seenToolCallIds.has(toolCallId)) return;
      seenToolCallIds.add(toolCallId);
    }
    const toolName = typeof part.toolName === 'string' ? part.toolName : 'tool';
    if (part.type === 'tool-result') {
      sections.push(formatSingleToolDigest(toolName, part.output ?? part.result, false));
    } else {
      sections.push(formatSingleToolDigest(toolName, part.error ?? part.output, true));
    }
  };

  const scanMessages = (msgs?: ReadonlyArray<ModelMessage>) => {
    if (!msgs) return;
    for (const msg of msgs) {
      if (msg.role !== 'tool' || !Array.isArray(msg.content)) continue;
      for (const rawPart of msg.content) {
        pushToolPart(rawPart);
      }
    }
  };

  // In AI SDK v7, `result.response.messages` only holds the LAST step's messages.
  // Always walk EVERY step first so earlier steps' search_docs / search_qa / inspect_doc_media
  // results are preserved even when the final step was interrupted (e.g. content_filter).
  if (Array.isArray(params.steps)) {
    for (const step of params.steps) {
      scanMessages(step.response?.messages);
      if (Array.isArray(step.content)) {
        for (const rawPart of step.content) pushToolPart(rawPart);
      }
      if (Array.isArray(step.toolResults)) {
        for (const rawRes of step.toolResults) pushToolPart(rawRes);
      }
    }
  }
  scanMessages(params.responseMessages);

  const outboundNote =
    (params.outboundAttachmentsCount ?? 0) > 0
      ? '\n注意：相关配图/教学视频素材已经随本条消息自动发给学员，正文顺手结合素材把操作步骤讲清楚即可。'
      : '';

  if (sections.length === 0) {
    return {
      extractedToolCount: 0,
      messages: [
        ...params.history,
        {
          role: 'user',
          content:
            `（系统内部提示：上一轮回复输出意外中断且未产出正文。请不要再调用任何工具，直接基于上方对话上下文用自然口语化的企业微信纯文本回复学员刚才的问题；若确实缺少内部规则或具体资料，坦诚说明会去核实，严禁使用任何 Markdown 符号。）${outboundNote}`
        }
      ]
    };
  }

  let digest = '';
  for (const section of sections) {
    const next = digest ? `${digest}\n\n${section}` : section;
    if (next.length > maxDigestChars) {
      const remaining = Math.max(0, maxDigestChars - digest.length - 40);
      if (remaining > 120) {
        digest = `${digest ? `${digest}\n\n` : ''}${section.slice(0, remaining)}\n…（后续工具输出已截断）`;
      }
      break;
    }
    digest = next;
  }

  return {
    extractedToolCount: sections.length,
    messages: [
      ...params.history,
      {
        role: 'user',
        content: [
          '（系统内部提示：你刚才已经完成了以下工具检索与看图识别，请不要再调用任何工具。请直接基于下面已经获取到的完整资料与上方对话上下文，用自然口语化的企业微信纯文本把学员刚才的问题讲透讲清楚，严禁出现任何 Markdown 符号，也不要提“根据资料/工具/文档”。）',
          outboundNote.trim(),
          '',
          digest
        ]
          .filter((line, idx) => line !== '' || idx === 2)
          .join('\n')
      }
    ]
  };
}
