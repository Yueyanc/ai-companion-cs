import {
  createUIMessageStream,
  extractReasoningMiddleware,
  generateText,
  stepCountIs,
  streamText,
  tool,
  wrapLanguageModel,
  type ModelMessage,
  type UIMessageChunk,
  type UIMessageStreamWriter
} from 'ai';
import type {
  CitationRef,
  Client,
  ClientMemoryCategory,
  Conversation,
  ConversationMessage,
  MessageAttachment,
  ToolTraceEntry
} from '@companion/protocol';
import type {
  ClientRepository,
  ConversationRepository,
  FollowupRepository,
  KnowledgeRepository
} from '@companion/db';
import { z } from 'zod';
import type { FeishuSyncClient } from '../channels/feishu-sync-client.js';
import { sanitizeForWeComSafety } from '../channels/wecom-kf-client.js';
import {
  isSafePublicHttpUrl,
  MAX_IMAGE_BYTES,
  MAX_VIDEO_BYTES,
  type MediaStore,
  type StoredMediaEntry
} from '../services/media-store.js';
import {
  pruneHistoricalText,
  pruneStepMessages,
  selectHotWindowMessages
} from './conversation-context.js';
import { extractChunkMediaRefs } from './doc-multimodal-embedder.js';
import type { EmbeddingAndRerankClient } from './embedding-rerank.js';
import {
  createMultimodalOpenAICompatible,
  describeMediaWithMultimodalLlm,
  type MultimodalVideoPayload
} from './multimodal-provider.js';
import {
  buildRecoverySynthesisMessages,
  inspectTurnCompletion
} from './turn-recovery.js';
import {
  buildMultimodalUserMessage,
  type TurnSteeringSession
} from './turn-steering.js';
import {
  createPlainTextUIMessageTransform,
  stripMarkdownToPlainText
} from './wecom-plain-text.js';

export interface LlmConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface AgentPersonaConfig {
  brandName: string;
  customSystemPrompt: string;
  extraHandoffKeywords: string;
}

export interface HandoffNotifier {
  onHumanHandoff(params: {
    client: Client;
    conversation: Conversation;
    reason: string;
    urgency: 'normal' | 'high';
    summary: string;
    draftReply?: string;
  }): Promise<void>;
}

export interface AgentTurnOutput {
  replyText: string;
  reasoningText?: string;
  attachments: MessageAttachment[];
  handedOff: boolean;
  handoffReason: string | null;
  toolTraces: ToolTraceEntry[];
  citations: CitationRef[];
  modelUsed: string;
}

const SENSITIVE_HANDOFF_RE =
  /(?:退款|退钱|投诉|工商|12315|骗子|漏单|没统计|没结算|提现失败|提现不了|驳回申诉|报价多少|多少钱一个月|签合同|开发票|转人工|找人工|人工客服)/;

function formatLlmStreamError(err: unknown): string {
  if (err && typeof err === 'object') {
    const rec = err as {
      message?: unknown;
      statusCode?: unknown;
      responseBody?: unknown;
      cause?: unknown;
    };
    const status = typeof rec.statusCode === 'number' ? `HTTP ${rec.statusCode} · ` : '';
    if (typeof rec.responseBody === 'string' && rec.responseBody.trim()) {
      try {
        const parsed = JSON.parse(rec.responseBody) as {
          error?: { message?: string } | string;
          message?: string;
        };
        const bodyMsg =
          (typeof parsed.error === 'string' ? parsed.error : parsed.error?.message) ||
          parsed.message;
        if (bodyMsg?.trim()) {
          return `大模型接口异常（${status}${bodyMsg.trim()}）`;
        }
      } catch {
        // Not JSON; fall through to err.message
      }
    }
    if (typeof rec.message === 'string' && rec.message.trim()) {
      return `大模型接口异常（${status}${rec.message.trim()}）`;
    }
  }
  return '大模型流式生成发生异常，请检查模型接口状态或稍后重试';
}

function summarizeSteeringParts(parts: unknown): string {
  if (!Array.isArray(parts)) return '已补充新消息';
  const texts: string[] = [];
  let imageCount = 0;
  let videoCount = 0;
  for (const raw of parts) {
    if (!raw || typeof raw !== 'object') continue;
    const part = raw as Record<string, unknown>;
    if (part.type === 'text' && typeof part.text === 'string') {
      const t = part.text.trim();
      if (t.startsWith('__COMPANION_VIDEO_PART__:')) {
        videoCount += 1;
      } else if (t) {
        texts.push(t);
      }
    } else if (part.type === 'file') {
      const mime = typeof part.mediaType === 'string' ? part.mediaType : '';
      if (mime.startsWith('video/')) videoCount += 1;
      else imageCount += 1;
    }
  }
  const mediaHints: string[] = [];
  if (imageCount > 0) mediaHints.push(`${imageCount} 张图片`);
  if (videoCount > 0) mediaHints.push(`${videoCount} 段视频`);
  const textBody = texts.join(' ').trim();
  if (textBody && mediaHints.length > 0) return `${textBody}（附 ${mediaHints.join('、')}）`;
  if (textBody) return textBody;
  if (mediaHints.length > 0) return `发送了 ${mediaHints.join('、')}`;
  return '已补充新消息';
}

export class CompanionAgent {
  constructor(
    private readonly llmCfg: LlmConfig,
    private readonly knowledgeRepo: KnowledgeRepository,
    private readonly clientRepo: ClientRepository,
    private readonly conversationRepo: ConversationRepository,
    private readonly followupRepo: FollowupRepository,
    private readonly embedder: EmbeddingAndRerankClient,
    private readonly handoffNotifier?: HandoffNotifier,
    private readonly agentCfg: AgentPersonaConfig = {
      brandName: '绘唐 / 漫像工坊',
      customSystemPrompt: '',
      extraHandoffKeywords: ''
    },
    private readonly mediaStore?: MediaStore,
    private readonly feishuClient?: Pick<FeishuSyncClient, 'downloadDocMedia'>
  ) {}

  private parseExtraHandoffKeywords(): string[] {
    return this.agentCfg.extraHandoffKeywords
      .split(/[,，;；\n]+/)
      .map(s => s.trim())
      .filter(Boolean);
  }

  isLlmConfigured(): boolean {
    return Boolean(this.llmCfg.apiKey && this.llmCfg.baseUrl);
  }

  /**
   * Executes one full Agentic RAG reasoning turn using Vercel AI SDK (`generateText` + `stepCountIs`).
   * Zero hardcoded workflow nodes: the LLM freely chooses which tools to invoke and in what order.
   */
  async handleCustomerTurn(params: {
    client: Client;
    conversation: Conversation;
    recentMessages: ConversationMessage[];
    userMessage: string;
    attachments?: MessageAttachment[];
    steeringSession?: TurnSteeringSession;
  }): Promise<AgentTurnOutput> {
    const { client, conversation, userMessage, attachments = [], steeringSession } = params;

    // 0. Check activation code redemption command (works even if quota expired!)
    const codeMatch = userMessage.trim().match(/^(?:激活码|兑换码|激活|\/activate)\s*[:：]?\s*([A-Za-z0-9_-]{4,32})$/i);
    if (codeMatch?.[1]) {
      const redeem = await this.clientRepo.redeemActivationCode(client.id, codeMatch[1]);
      return {
        replyText: redeem.message,
        attachments: [],
        handedOff: false,
        handoffReason: null,
        toolTraces: [
          {
            toolName: 'redeem_activation_code',
            args: { code: codeMatch[1] },
            resultPreview: redeem.ok ? '激活成功' : redeem.message,
            durationMs: 1
          }
        ],
        citations: [],
        modelUsed: 'system:activation'
      };
    }

    // 1. Check plan expiry & daily quota
    const quota = await this.clientRepo.checkAndConsumeDailyQuota(client.id);
    if (!quota.allowed) {
      return {
        replyText: quota.reason ?? '今天的咨询次数到上限了，有急事直接说一声，我让同事先帮你看。',
        attachments: [],
        handedOff: false,
        handoffReason: null,
        toolTraces: [],
        citations: [],
        modelUsed: 'system:quota'
      };
    }

    const toolTraces: ToolTraceEntry[] = [];
    const citations: CitationRef[] = [];
    const outboundAttachments: MessageAttachment[] = [];
    const handoffState = { handedOff: false, handoffReason: null as string | null };

    // Offline / no-LLM-key local preview mode (still exercises real hybrid pgvector retrieval + handoff!)
    if (!this.isLlmConfigured()) {
      return this.runOfflineFallbackTurn({
        client,
        conversation,
        userMessage,
        attachments,
        toolTraces,
        citations
      });
    }

    const activeMemories = await this.clientRepo.listActiveMemories(client.id, 25);
    const { history, videoMap } = await this.buildHistoryMessages(
      params.recentMessages,
      userMessage,
      attachments,
      steeringSession?.videoMap,
      conversation.summarizedUpToMessageId
    );
    const provider = createMultimodalOpenAICompatible({
      name: 'companion-llm',
      baseURL: this.llmCfg.baseUrl,
      apiKey: this.llmCfg.apiKey,
      videoMap
    });
    const model = wrapLanguageModel({
      model: provider(this.llmCfg.model),
      middleware: extractReasoningMiddleware({ tagName: 'think' })
    });

    const systemPrompt = this.buildSystemPrompt(
      client,
      activeMemories,
      conversation.rollingSummary
    );
    const tools = this.buildAgentTools({
      client,
      conversation,
      toolTraces,
      citations,
      outboundAttachments,
      handoffState
    });

    steeringSession?.markLlmStarted();
    const result = await generateText({
      model,
      system: systemPrompt,
      messages: history,
      tools,
      stopWhen: stepCountIs(10),
      prepareStep: ({ stepNumber, messages }) => ({
        messages: pruneStepMessages(messages, { stepNumber })
      }),
      temperature: 0.4,
      ...(steeringSession ? { experimental_steering: steeringSession.steering } : {})
    });

    let cleanedText = stripMarkdownToPlainText(result.text);
    let reasoningText = result.reasoningText?.trim() ?? '';
    const diagnostics = inspectTurnCompletion({
      steps: result.steps,
      finishReason: result.finishReason,
      rawFinishReason: result.rawFinishReason
    });

    if (!cleanedText || diagnostics.abnormal) {
      console.warn('[CompanionAgent] handleCustomerTurn abnormal/empty completion:', {
        model: this.llmCfg.model,
        cleanedTextLen: cleanedText.length,
        executedTools: toolTraces.map(t => t.toolName),
        ...diagnostics
      });
    }

    if (!cleanedText && !handoffState.handedOff) {
      try {
        const { messages: recoveryMessages, extractedToolCount } = buildRecoverySynthesisMessages({
          history,
          steps: result.steps,
          responseMessages: result.response.messages,
          outboundAttachmentsCount: outboundAttachments.length
        });
        const recovery = await generateText({
          model,
          system: systemPrompt,
          messages: recoveryMessages,
          temperature: 0.4
        });
        const recoveredText = stripMarkdownToPlainText(recovery.text);
        if (recoveredText) {
          cleanedText = recoveredText;
          const extraReasoning = recovery.reasoningText?.trim() ?? '';
          if (extraReasoning) {
            reasoningText = reasoningText
              ? `${reasoningText}\n\n${extraReasoning}`
              : extraReasoning;
          }
          console.info(
            `[CompanionAgent] handleCustomerTurn recovered reply via synthesis (${recoveredText.length} chars, ${extractedToolCount} tool digests)`
          );
        }
      } catch (err) {
        console.error('[CompanionAgent] handleCustomerTurn recovery synthesis failed:', err);
      }
    }

    const finalReply =
      cleanedText ||
      (outboundAttachments.length > 0
        ? '图片/视频发你了，按里面步骤操作就行，有卡点随时发我。'
        : handoffState.handedOff
          ? '这块我让负责的同事直接来帮你核实处理，稍等会儿哈。'
          : '收到，我核实一下马上回你。');

    return {
      replyText: finalReply,
      reasoningText,
      attachments: outboundAttachments,
      handedOff: handoffState.handedOff,
      handoffReason: handoffState.handoffReason,
      toolTraces,
      citations,
      modelUsed: this.llmCfg.model
    };
  }

  /**
   * Streams one full Agentic RAG turn as an AI SDK v7 UIMessageStream (SSE) for real-time
   * `assistant-ui` rendering (live tool calls + smooth streaming Markdown + cancellation).
   */
  streamCustomerTurn(params: {
    client: Client;
    conversation: Conversation;
    recentMessages: ConversationMessage[];
    userMessage: string;
    attachments?: MessageAttachment[];
    abortSignal?: AbortSignal;
    steeringSession?: TurnSteeringSession;
    onComplete: (output: AgentTurnOutput) => Promise<void>;
  }): ReadableStream<UIMessageChunk> {
    const { client, conversation, userMessage, attachments = [], steeringSession } = params;

    const writeSyntheticTurn = (
      writer: UIMessageStreamWriter,
      text: string,
      traces: ToolTraceEntry[] = []
    ) => {
      writer.write({ type: 'start' });
      writer.write({ type: 'start-step' });
      traces.forEach((tr, idx) => {
        const callId = `syn_${Date.now()}_${idx}`;
        writer.write({
          type: 'tool-input-available',
          toolCallId: callId,
          toolName: tr.toolName,
          input: tr.args
        });
        writer.write({
          type: 'tool-output-available',
          toolCallId: callId,
          output: { summary: tr.resultPreview, durationMs: tr.durationMs }
        });
      });
      const textId = `txt_${Date.now()}`;
      writer.write({ type: 'text-start', id: textId });
      writer.write({ type: 'text-delta', id: textId, delta: text });
      writer.write({ type: 'text-end', id: textId });
      writer.write({ type: 'finish-step' });
      writer.write({ type: 'finish', finishReason: 'stop' });
    };

    return createUIMessageStream({
      onError: err => formatLlmStreamError(err),
      execute: async ({ writer }) => {
        try {
        // 0. Activation code redemption
        const codeMatch = userMessage
          .trim()
          .match(/^(?:激活码|兑换码|激活|\/activate)\s*[:：]?\s*([A-Za-z0-9_-]{4,32})$/i);
        if (codeMatch?.[1]) {
          const redeem = await this.clientRepo.redeemActivationCode(client.id, codeMatch[1]);
          const traces: ToolTraceEntry[] = [
            {
              toolName: 'redeem_activation_code',
              args: { code: codeMatch[1] },
              resultPreview: redeem.ok ? '激活成功' : redeem.message,
              durationMs: 1
            }
          ];
          writeSyntheticTurn(writer, redeem.message, traces);
          await params.onComplete({
            replyText: redeem.message,
            attachments: [],
            handedOff: false,
            handoffReason: null,
            toolTraces: traces,
            citations: [],
            modelUsed: 'system:activation'
          });
          return;
        }

        // 1. Quota check
        const quota = await this.clientRepo.checkAndConsumeDailyQuota(client.id);
        if (!quota.allowed) {
          const msg =
            quota.reason ?? '今天的咨询次数到上限了，有急事直接说一声，我让同事先帮你看。';
          writeSyntheticTurn(writer, msg);
          await params.onComplete({
            replyText: msg,
            attachments: [],
            handedOff: false,
            handoffReason: null,
            toolTraces: [],
            citations: [],
            modelUsed: 'system:quota'
          });
          return;
        }

        const toolTraces: ToolTraceEntry[] = [];
        const citations: CitationRef[] = [];
        const outboundAttachments: MessageAttachment[] = [];
        const handoffState = { handedOff: false, handoffReason: null as string | null };

        // 2. Offline fallback mode (still streams tool pills + retrieved snippets cleanly!)
        if (!this.isLlmConfigured()) {
          const output = await this.runOfflineFallbackTurn({
            client,
            conversation,
            userMessage,
            attachments,
            toolTraces,
            citations
          });
          writeSyntheticTurn(writer, output.replyText, output.toolTraces);
          await params.onComplete(output);
          return;
        }

        // 3. Real LLM multi-step SSE streaming (supports native reasoning_content + <think> tags + image/video multimodal + real-time steering + T3-style step pruning)
        const activeMemories = await this.clientRepo.listActiveMemories(client.id, 25);
        const { history, videoMap } = await this.buildHistoryMessages(
          params.recentMessages,
          userMessage,
          attachments,
          steeringSession?.videoMap,
          conversation.summarizedUpToMessageId
        );
        const provider = createMultimodalOpenAICompatible({
          name: 'companion-llm',
          baseURL: this.llmCfg.baseUrl,
          apiKey: this.llmCfg.apiKey,
          videoMap
        });
        const model = wrapLanguageModel({
          model: provider(this.llmCfg.model),
          middleware: extractReasoningMiddleware({ tagName: 'think' })
        });

        const systemPrompt = this.buildSystemPrompt(
          client,
          activeMemories,
          conversation.rollingSummary
        );
        const tools = this.buildAgentTools({
          client,
          conversation,
          toolTraces,
          citations,
          outboundAttachments,
          handoffState
        });

        let streamError: unknown = null;
        let emittedErrorChunk = false;

        steeringSession?.markLlmStarted();
        const result = streamText({
          model,
          system: systemPrompt,
          messages: history,
          tools,
          stopWhen: stepCountIs(10),
          prepareStep: ({ stepNumber, messages }) => ({
            messages: pruneStepMessages(messages, { stepNumber })
          }),
          temperature: 0.4,
          abortSignal: params.abortSignal,
          ...(steeringSession ? { experimental_steering: steeringSession.steering } : {}),
          onError: ({ error }) => {
            streamError = error;
            console.error('[CompanionAgent] streamText error:', error);
          }
        });

        const uiStream = result
          .toUIMessageStream({
            sendFinish: false,
            sendReasoning: true,
            onError: err => {
              streamError = err;
              emittedErrorChunk = true;
              return formatLlmStreamError(err);
            }
          })
          .pipeThrough(createPlainTextUIMessageTransform());

        const startedToolCalls = new Map<string, string>();
        const availableToolCalls = new Map<string, string>();
        const settledToolCalls = new Set<string>();

        try {
          const reader = uiStream.getReader();
          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              if (value.type === 'tool-input-start') {
                startedToolCalls.set(value.toolCallId, value.toolName);
              } else if (value.type === 'tool-input-available') {
                availableToolCalls.set(value.toolCallId, value.toolName);
              } else if (
                value.type === 'tool-output-available' ||
                value.type === 'tool-output-error' ||
                value.type === 'tool-output-denied' ||
                value.type === 'tool-input-error'
              ) {
                settledToolCalls.add(value.toolCallId);
              }
              if (value.type === 'steering-message') {
                const preview = summarizeSteeringParts(
                  (value as { parts?: unknown }).parts
                );
                const callId = `steer_${(value as { id?: string }).id ?? Date.now()}`;
                toolTraces.push({
                  toolName: 'user_steer',
                  args: { message: preview },
                  resultPreview: '已实时注入模型上下文',
                  durationMs: 0
                });
                writer.write({
                  type: 'tool-input-available',
                  toolCallId: callId,
                  toolName: 'user_steer',
                  input: { message: preview }
                });
                writer.write({
                  type: 'tool-output-available',
                  toolCallId: callId,
                  output: { summary: '已实时注入模型上下文', message: preview }
                });
                continue;
              }
              writer.write(value);
            }
          } finally {
            reader.releaseLock();
          }

          if (params.abortSignal?.aborted) {
            writer.write({ type: 'finish', finishReason: 'stop' });
            return;
          }

          if (streamError) {
            if (!emittedErrorChunk) {
              writer.write({ type: 'error', errorText: formatLlmStreamError(streamError) });
            }
            return;
          }

          // Mark any dangling/unexecuted tool calls explicitly so the UI never displays a fake green check
          for (const [toolCallId] of availableToolCalls) {
            if (!settledToolCalls.has(toolCallId)) {
              settledToolCalls.add(toolCallId);
              writer.write({
                type: 'tool-output-error',
                toolCallId,
                errorText: '该工具未执行完成（模型中断或参数异常），已基于已查资料自动继续整理回复'
              });
            }
          }
          for (const [toolCallId, toolName] of startedToolCalls) {
            if (!settledToolCalls.has(toolCallId)) {
              settledToolCalls.add(toolCallId);
              writer.write({
                type: 'tool-input-error',
                toolCallId,
                toolName,
                input: {},
                errorText: '该工具调用参数未传输完成（上游流提前中断），已自动继续整理回复'
              });
            }
          }

          const [
            rawTextRes,
            rawReasoningRes,
            stepsRes,
            responseRes,
            finishReasonRes,
            rawFinishReasonRes
          ] = await Promise.all([
            result.text,
            result.reasoningText,
            result.steps,
            result.response,
            result.finishReason,
            result.rawFinishReason
          ]);
          let cleanedText = stripMarkdownToPlainText(rawTextRes);
          let reasoningText = rawReasoningRes?.trim() ?? '';

          const diagnostics = inspectTurnCompletion({
            steps: stepsRes,
            finishReason: finishReasonRes,
            rawFinishReason: rawFinishReasonRes
          });
          if (!cleanedText || diagnostics.abnormal) {
            console.warn('[CompanionAgent] streamCustomerTurn abnormal/empty completion:', {
              model: this.llmCfg.model,
              cleanedTextLen: cleanedText.length,
              executedTools: toolTraces.map(t => t.toolName),
              ...diagnostics
            });
          }

          if (!cleanedText && !handoffState.handedOff && !params.abortSignal?.aborted) {
            try {
              const { messages: recoveryMessages, extractedToolCount } =
                buildRecoverySynthesisMessages({
                  history,
                  steps: stepsRes,
                  responseMessages: responseRes.messages,
                  outboundAttachmentsCount: outboundAttachments.length
                });
              let recoveryError: unknown = null;
              const recoveryResult = streamText({
                model,
                system: systemPrompt,
                messages: recoveryMessages,
                temperature: 0.4,
                abortSignal: params.abortSignal,
                onError: ({ error }) => {
                  recoveryError = error;
                  console.error('[CompanionAgent] recovery synthesis streamText error:', error);
                }
              });

              const recoveryUiStream = recoveryResult
                .toUIMessageStream({
                  sendStart: false,
                  sendFinish: false,
                  sendReasoning: true,
                  onError: err => {
                    recoveryError = err;
                    return formatLlmStreamError(err);
                  }
                })
                .pipeThrough(createPlainTextUIMessageTransform());

              const recoveryReader = recoveryUiStream.getReader();
              try {
                while (true) {
                  const { done, value } = await recoveryReader.read();
                  if (done) break;
                  if (value.type === 'error') continue;
                  writer.write(value);
                }
              } finally {
                recoveryReader.releaseLock();
              }

              if (!recoveryError && !params.abortSignal?.aborted) {
                const [recText, recReasoning] = await Promise.all([
                  recoveryResult.text,
                  recoveryResult.reasoningText
                ]);
                const recoveredCleaned = stripMarkdownToPlainText(recText);
                if (recoveredCleaned) {
                  cleanedText = recoveredCleaned;
                  const extraReasoning = recReasoning?.trim() ?? '';
                  if (extraReasoning) {
                    reasoningText = reasoningText
                      ? `${reasoningText}\n\n${extraReasoning}`
                      : extraReasoning;
                  }
                  console.info(
                    `[CompanionAgent] streamCustomerTurn recovered reply via synthesis (${recoveredCleaned.length} chars, ${extractedToolCount} tool digests)`
                  );
                }
              }
            } catch (recErr) {
              console.error('[CompanionAgent] streamCustomerTurn recovery synthesis failed:', recErr);
            }
          }

          if (params.abortSignal?.aborted) {
            writer.write({ type: 'finish', finishReason: 'stop' });
            return;
          }

          const finalReply =
            cleanedText ||
            (outboundAttachments.length > 0
              ? '图片/视频发你了，按里面步骤操作就行，有卡点随时发我。'
              : handoffState.handedOff
                ? '这块我让负责的同事直接来帮你核实处理，稍等会儿哈。'
                : '收到，我核实一下马上回你。');

          if (!cleanedText) {
            const fallbackId = `txt_fb_${Date.now()}`;
            writer.write({ type: 'text-start', id: fallbackId });
            writer.write({ type: 'text-delta', id: fallbackId, delta: finalReply });
            writer.write({ type: 'text-end', id: fallbackId });
          }

          for (const att of outboundAttachments) {
            writer.write({
              type: 'file',
              url: att.url,
              mediaType: att.mediaType
            });
          }

          writer.write({ type: 'finish', finishReason: 'stop' });

          await params.onComplete({
            replyText: finalReply,
            reasoningText,
            attachments: outboundAttachments,
            handedOff: handoffState.handedOff,
            handoffReason: handoffState.handoffReason,
            toolTraces,
            citations,
            modelUsed: this.llmCfg.model
          });
        } catch (err) {
          if (params.abortSignal?.aborted) {
            writer.write({ type: 'finish', finishReason: 'stop' });
            return;
          }
          if (emittedErrorChunk) {
            return;
          }
          throw err;
        }
        } finally {
          steeringSession?.close();
        }
      }
    });
  }

  private async buildHistoryMessages(
    recentMessages: ConversationMessage[],
    userMessage: string,
    currentAttachments: MessageAttachment[] = [],
    sharedVideoMap?: Map<string, MultimodalVideoPayload>,
    summarizedUpToMessageId?: string | null
  ): Promise<{ history: ModelMessage[]; videoMap: Map<string, MultimodalVideoPayload> }> {
    const selection = selectHotWindowMessages(recentMessages, {
      summarizedUpToMessageId: summarizedUpToMessageId ?? null
    });
    const filtered = selection.messages;
    const videoMap = sharedVideoMap ?? new Map<string, MultimodalVideoPayload>();

    const history: ModelMessage[] = [];
    for (let idx = 0; idx < filtered.length; idx += 1) {
      const m = filtered[idx]!;
      const idxFromEnd = filtered.length - 1 - idx;
      const prunedContent = pruneHistoricalText(m.content, idxFromEnd);
      if (m.role === 'customer') {
        history.push(
          await buildMultimodalUserMessage({
            text: prunedContent,
            attachments: m.attachments,
            includeFullMedia: selection.keepFullMediaIndices.has(idx),
            mediaStore: this.mediaStore,
            videoMap
          })
        );
      } else {
        const sentMediaNote =
          m.attachments.length > 0
            ? `\n[本轮已发送给学员的媒体：${m.attachments
                .map(a => `${a.kind === 'video' ? '视频' : '图片'}(${a.filename})`)
                .join('、')}]`
            : '';
        history.push({ role: 'assistant', content: `${prunedContent}${sentMediaNote}`.trim() });
      }
    }

    const lastRaw = filtered[filtered.length - 1];
    const alreadyMatchesLatest =
      lastRaw &&
      lastRaw.role === 'customer' &&
      lastRaw.content === userMessage &&
      lastRaw.attachments.length === currentAttachments.length;

    if (!alreadyMatchesLatest) {
      history.push(
        await buildMultimodalUserMessage({
          text: userMessage,
          attachments: currentAttachments,
          includeFullMedia: true,
          mediaStore: this.mediaStore,
          videoMap
        })
      );
    }
    return { history, videoMap };
  }

  private buildAgentTools(ctx: {
    client: Client;
    conversation: Conversation;
    toolTraces: ToolTraceEntry[];
    citations: CitationRef[];
    outboundAttachments: MessageAttachment[];
    handoffState: { handedOff: boolean; handoffReason: string | null };
  }) {
    const { client, conversation, toolTraces, citations, outboundAttachments, handoffState } = ctx;
    const recordTrace = async <R>(
      toolName: string,
      args: Record<string, unknown>,
      fn: () => Promise<R>,
      summarize: (res: R) => string
    ): Promise<R> => {
      const started = Date.now();
      const result = await fn();
      toolTraces.push({
        toolName,
        args,
        resultPreview: summarize(result).slice(0, 260),
        durationMs: Date.now() - started
      });
      return result;
    };

    const formatDocMediaRefs = (markdown: string) =>
      extractChunkMediaRefs(markdown)
        .slice(0, 20)
        .map(ref => {
          if (ref.source === 'feishu_doc') {
            return {
              url: `/api/media/feishu/doc/${encodeURIComponent(ref.token)}${ref.kindHint === 'video' ? '#video' : ''}`,
              kind: ref.kindHint,
              label: ref.alt || (ref.kindHint === 'video' ? '文档视频' : '文档图片')
            };
          }
          if (ref.source === 'feishu_whiteboard') {
            return {
              url: `/api/media/feishu/whiteboard/${encodeURIComponent(ref.token)}`,
              kind: 'image' as const,
              label: ref.alt || '飞书画板'
            };
          }
          if (ref.source === 'local_media') {
            return {
              url: `/api/media/${encodeURIComponent(ref.mediaId)}${ref.kindHint === 'video' ? '#video' : ''}`,
              kind: ref.kindHint,
              label: ref.alt || (ref.kindHint === 'video' ? '视频素材' : '图片素材')
            };
          }
          return {
            url: ref.url,
            kind: ref.kindHint,
            label: ref.alt || (ref.kindHint === 'video' ? '外链视频' : '外链图片')
          };
        });

    const resolveDocMediaAttachment = async (rawUrl: string): Promise<MessageAttachment | null> => {
      if (!this.mediaStore) return null;
      const clean = rawUrl.trim();
      if (!clean) return null;

      const withoutHash = clean.replace(/#.*$/, '');
      const hasVideoHash = /#video$/i.test(clean);

      const feishuDocMatch =
        withoutHash.match(/^\/api\/media\/feishu\/doc\/([a-zA-Z0-9_%-]+)$/i) ??
        withoutHash.match(
          /^https?:\/\/(?:[^/\s]+\.)?(?:feishu\.cn|larksuite\.com)\/file\/([a-zA-Z0-9_%-]+)(?:\?.*)?$/i
        );
      if (feishuDocMatch?.[1]) {
        let token = feishuDocMatch[1];
        try {
          token = decodeURIComponent(token);
        } catch {
          // keep raw token
        }
        const cacheId = `fs_doc_${token}`;
        let entry: StoredMediaEntry | null = await this.mediaStore.getById(cacheId);
        if (!entry && this.feishuClient) {
          try {
            const downloaded = await this.feishuClient.downloadDocMedia(token, 'media', {
              maxBytes: MAX_VIDEO_BYTES
            });
            entry = await this.mediaStore.saveBuffer({
              buffer: downloaded.buffer,
              mediaType: downloaded.contentType,
              filename: downloaded.filename,
              fixedId: cacheId
            });
          } catch {
            return null;
          }
        }
        return entry ? this.mediaStore.toAttachment(entry) : null;
      }

      const feishuWbMatch =
        withoutHash.match(/^\/api\/media\/feishu\/whiteboard\/([a-zA-Z0-9_%-]+)$/i) ??
        withoutHash.match(
          /^https?:\/\/(?:[^/\s]+\.)?(?:feishu\.cn|larksuite\.com)\/board\/([a-zA-Z0-9_%-]+)(?:\?.*)?$/i
        );
      if (feishuWbMatch?.[1]) {
        let token = feishuWbMatch[1];
        try {
          token = decodeURIComponent(token);
        } catch {
          // keep raw token
        }
        const cacheId = `fs_wb_${token}`;
        let entry: StoredMediaEntry | null = await this.mediaStore.getById(cacheId);
        if (!entry && this.feishuClient) {
          try {
            const downloaded = await this.feishuClient.downloadDocMedia(token, 'whiteboard', {
              maxBytes: MAX_IMAGE_BYTES
            });
            entry = await this.mediaStore.saveBuffer({
              buffer: downloaded.buffer,
              mediaType: downloaded.contentType,
              filename: downloaded.filename,
              fixedId: cacheId
            });
          } catch {
            return null;
          }
        }
        return entry ? this.mediaStore.toAttachment(entry) : null;
      }

      const localEntry = await this.mediaStore.resolveLocalUrl(withoutHash);
      if (localEntry) return this.mediaStore.toAttachment(localEntry);

      if (/^https?:\/\//i.test(withoutHash) && isSafePublicHttpUrl(withoutHash)) {
        const isVideo = hasVideoHash || /\.(mp4|mov|webm|m4v|mkv|avi)(?:$|\?)/i.test(withoutHash);
        return {
          kind: isVideo ? 'video' : 'image',
          url: withoutHash,
          mediaType: isVideo ? 'video/mp4' : 'image/jpeg',
          filename: isVideo ? 'remote_video.mp4' : 'remote_image.jpg',
          sizeBytes: 0
        };
      }
      return null;
    };

    return {
      search_qa: tool({
        description:
          '优先检索已审核上架的精选标准 Q&A 话术库（高精准度）。回答客户业务/运营问题前应先查此库。若命中的条目带有 mediaRefs（相关截图/教学视频），可调用 inspect_doc_media 看清细节，或直接用 send_media_to_user 发给学员。',
        inputSchema: z.object({
          query: z.string().min(1).describe('提炼后的客户核心问题关键词')
        }),
        execute: async ({ query }) =>
          recordTrace(
            'search_qa',
            { query },
            async () => {
              const emb = await this.embedder.embedOne(query);
              const rawHits = await this.knowledgeRepo.searchApprovedQaHybrid({
                query,
                queryEmbedding: emb,
                allowedScopes: client.allowedScopes,
                limit: 16
              });
              const rerankRes = await this.embedder.rerankWithMeta(
                query,
                rawHits,
                h => `${h.question}\n${h.answer}`,
                {
                  topN: 4,
                  minScore: 0.25
                }
              );
              const hits = await Promise.all(
                rerankRes.items.map(async r => {
                  const mediaRefs = formatDocMediaRefs(r.item.answer);
                  const seenUrls = new Set(mediaRefs.map(m => m.url));
                  const fullQa = await this.knowledgeRepo.getQaById(r.item.id).catch(() => null);
                  for (const ev of fullQa?.sourceEvidence ?? []) {
                    for (const att of ev.attachments ?? []) {
                      if (!att.url || seenUrls.has(att.url)) continue;
                      seenUrls.add(att.url);
                      mediaRefs.push({
                        url: att.url,
                        kind: att.kind === 'video' ? 'video' : 'image',
                        label: att.filename || (att.kind === 'video' ? '群教学视频' : '群原图截图')
                      });
                    }
                  }
                  return {
                    ...r.item,
                    score: rerankRes.usedRerankApi ? r.score : r.item.score,
                    ...(mediaRefs.length > 0 ? { mediaRefs: mediaRefs.slice(0, 8) } : {})
                  };
                })
              );
              for (const h of hits.slice(0, 3)) {
                if (!citations.some(c => c.kind === 'qa' && c.id === h.id)) {
                  citations.push({ kind: 'qa', id: h.id, title: h.question, score: h.score });
                }
              }
              return {
                hits,
                rerank: {
                  applied: rerankRes.usedRerankApi,
                  model: rerankRes.model,
                  filteredCount: rerankRes.filteredCount,
                  topScore: hits[0]?.score ?? 0
                }
              };
            },
            res => {
              if (res.hits.length === 0) {
                return res.rerank.applied && res.rerank.filteredCount > 0
                  ? `未命中高相关 Q&A（Rerank 已过滤 ${res.rerank.filteredCount} 条低分噪声）`
                  : '未命中标准 Q&A';
              }
              const rerankHint = res.rerank.applied
                ? ` · Rerank 精排 (最高 ${res.rerank.topScore.toFixed(2)}${res.rerank.filteredCount > 0 ? `，过滤 ${res.rerank.filteredCount} 条无关` : ''})`
                : `（最高分 ${res.hits[0]?.score ?? 0}）`;
              return `命中 ${res.hits.length} 条 Q&A${rerankHint}`;
            }
          )
      }),

      search_docs: tool({
        description:
          '混合检索飞书 SOP 文档与方法论知识库。若返回片段指向一篇很关键的 SOP，可进一步调用 read_full_doc 通读全文；若片段或全文包含图片/画板/视频（mediaRefs），务必调用 inspect_doc_media 识别图/视频里的具体内容。',
        inputSchema: z.object({
          query: z.string().min(1).describe('检索词或具体问题'),
          limit: z.number().int().min(1).max(10).optional().describe('返回条数，默认 5')
        }),
        execute: async ({ query, limit }) =>
          recordTrace(
            'search_docs',
            { query, limit: limit ?? 5 },
            async () => {
              const emb = await this.embedder.embedOne(query);
              const rawHits = await this.knowledgeRepo.searchDocChunksHybrid({
                query,
                queryEmbedding: emb,
                allowedScopes: client.allowedScopes,
                limit: Math.min(Math.max((limit ?? 5) * 4, 20), 40)
              });
              const rerankRes = await this.embedder.rerankWithMeta(
                query,
                rawHits,
                h => `${h.headingPath}\n${h.content}`,
                {
                  topN: limit ?? 5,
                  minScore: 0.15,
                  keepTop1Above: 0.1
                }
              );
              const hits = rerankRes.items.map(r => {
                const mediaRefs = formatDocMediaRefs(r.item.content);
                return {
                  ...r.item,
                  score: rerankRes.usedRerankApi ? r.score : r.item.score,
                  ...(mediaRefs.length > 0 ? { mediaRefs } : {})
                };
              });
              for (const h of hits.slice(0, 3)) {
                if (!citations.some(c => c.kind === 'doc' && c.id === h.docId)) {
                  citations.push({ kind: 'doc', id: h.docId, title: h.docTitle, score: h.score });
                }
              }
              return {
                hits,
                rerank: {
                  applied: rerankRes.usedRerankApi,
                  model: rerankRes.model,
                  filteredCount: rerankRes.filteredCount,
                  topScore: hits[0]?.score ?? 0
                }
              };
            },
            res => {
              if (res.hits.length === 0) {
                return res.rerank.applied && res.rerank.filteredCount > 0
                  ? `未命中高相关 SOP（Rerank 已过滤 ${res.rerank.filteredCount} 条低分噪声）`
                  : '未命中 SOP 文档';
              }
              const rerankHint = res.rerank.applied
                ? ` · Rerank 精排 (最高 ${res.rerank.topScore.toFixed(2)}${res.rerank.filteredCount > 0 ? `，过滤 ${res.rerank.filteredCount} 条无关` : ''})`
                : '';
              return `命中 ${res.hits.length} 个文档片段（来自《${res.hits[0]?.docTitle ?? ''}》${rerankHint}）`;
            }
          )
      }),

      read_full_doc: tool({
        description:
          '读取某篇飞书 SOP 文档的完整 Markdown 正文，避免只看切片导致遗漏关键步骤或前提条件。若返回结果含 mediaRefs（内嵌图片/画板/视频）且纯文字里未覆盖用户问题的细节，请继续调用 inspect_doc_media 查看图/视频内容。',
        inputSchema: z.object({
          docId: z.string().min(1).describe('search_docs 返回的 docId')
        }),
        execute: async ({ docId }) =>
          recordTrace(
            'read_full_doc',
            { docId },
            async () => {
              const doc = await this.knowledgeRepo.getDocById(docId);
              const hasAccess =
                doc &&
                !doc.archived &&
                (client.allowedScopes.includes('*') ||
                  client.allowedScopes.includes(doc.scopeTag) ||
                  doc.tags.some(t => client.allowedScopes.includes(t)));
              if (!doc || !hasAccess) {
                return { error: '文档不存在、已归档或当前学员无权访问该知识标签' };
              }
              const mediaRefs = formatDocMediaRefs(doc.contentMarkdown);
              return {
                docId: doc.id,
                title: doc.title,
                scopeTag: doc.scopeTag,
                tags: doc.tags,
                contentMarkdown: doc.contentMarkdown.slice(0, 12_000),
                ...(mediaRefs.length > 0 ? { mediaRefs } : {})
              };
            },
            res => {
              if (!('title' in res)) return String(res.error);
              const mediaCount = Array.isArray(res.mediaRefs) ? res.mediaRefs.length : 0;
              return mediaCount > 0
                ? `已通读《${res.title}》（含 ${mediaCount} 个图片/视频素材）`
                : `已通读《${res.title}》`;
            }
          )
      }),

      inspect_doc_media: tool({
        description:
          '查看并逐字识别飞书 SOP 文档中内嵌的图片、截图、飞书画板或教学视频内容（包括图里的流程图、高亮问答、红框标注、注意事项、操作按钮文字等）。当 search_docs 或 read_full_doc 返回的内容带有 /api/media/feishu/... 媒体链接，且文字部分未能完整回答学员具体问题时，务必调用此工具看图后再回答！',
        inputSchema: z.object({
          mediaUrls: z
            .array(z.string().min(1))
            .min(1)
            .max(4)
            .describe('从 search_docs 或 read_full_doc 的正文/mediaRefs 中提取的媒体路径（最多 4 个）'),
          question: z
            .string()
            .min(1)
            .max(300)
            .describe('学员当前关心的具体问题，帮助精准提取图/视频中的对应文字和步骤')
        }),
        execute: async ({ mediaUrls, question }) =>
          recordTrace(
            'inspect_doc_media',
            { mediaUrls, question },
            async () => {
              if (!this.mediaStore) {
                return { error: '当前服务未启用本地媒体存储，无法读取文档图片/视频' };
              }
              const uniqueUrls = Array.from(new Set(mediaUrls.map(u => u.trim()).filter(Boolean))).slice(
                0,
                4
              );
              const resolved: Array<{ url: string; attachment: MessageAttachment }> = [];
              for (const url of uniqueUrls) {
                const att = await resolveDocMediaAttachment(url);
                if (att) resolved.push({ url, attachment: att });
              }
              if (resolved.length === 0) {
                return {
                  inspectedCount: 0,
                  error: '未能加载对应的文档图片或视频素材（可能受飞书文档下载权限限制）'
                };
              }

              const instruction = [
                '你正在帮一线运营老师查阅一份业务 SOP 文档里的配图/截图/画板/教学视频。',
                `学员当前具体问题：${question}`,
                '请仔细查看下面所有图片/视频并严格按以下要求输出：',
                '1. 优先、完整、逐字还原与学员问题直接相关的文字、高亮问答、注意事项、数字规则和每一步界面按钮/操作流程；',
                '2. 把图中其他可见的标题、步骤标注、红框提示、条件限制也完整提取出来，绝不遗漏细节或自行编造；',
                '3. 使用清晰纯文本输出（不要 Markdown 符号）。'
              ].join('\n');

              try {
                const visualContent = await describeMediaWithMultimodalLlm({
                  llmCfg: this.llmCfg,
                  mediaStore: this.mediaStore,
                  attachments: resolved.map(r => r.attachment),
                  instruction,
                  maxOutputChars: 3500
                });

                return {
                  inspectedCount: resolved.length,
                  items: resolved.map(r => ({
                    url: r.url,
                    kind: r.attachment.kind,
                    filename: r.attachment.filename
                  })),
                  visualContent:
                    visualContent || '已查看媒体，但画面中未识别到与该问题相关的可读文字或操作信息。'
                };
              } catch (err) {
                return {
                  inspectedCount: 0,
                  error: `识别文档图片/视频失败：${err instanceof Error ? err.message : '模型暂不支持多模态视觉输入'}`
                };
              }
            },
            res => {
              if ('error' in res && res.error) return String(res.error);
              const count = Number(res.inspectedCount ?? 0);
              return count > 0 ? `已识别 ${count} 个文档图片/视频内容` : '未识别到有效画面信息';
            }
          )
      }),

      send_media_to_user: tool({
        description:
          '把知识库 SOP 文档或精选 Q&A 中匹配的图片、操作截图、流程图、飞书画板或教学视频直接发送给学员（随本轮文字回复一起送达企业微信和模拟器）。只允许传来自 search_docs / read_full_doc / search_qa 返回的真实 mediaRefs 路径，严禁编造 URL；单次最多发 3 个，优先精选最直观的 1～2 个（企业微信 48 小时窗口最多发 5 条消息，每张图/每段视频占 1 条额度）。',
        inputSchema: z.object({
          mediaUrls: z
            .array(z.string().min(1))
            .min(1)
            .max(3)
            .describe('从 search_docs / read_full_doc / search_qa 的 mediaRefs 或正文提取的媒体路径（最多 3 个）'),
          reason: z
            .string()
            .max(200)
            .optional()
            .describe('简述发送这些图片/视频的目的，例如：展示报备按钮位置或实操演示视频')
        }),
        execute: async ({ mediaUrls, reason }) =>
          recordTrace(
            'send_media_to_user',
            { mediaUrls, ...(reason ? { reason } : {}) },
            async () => {
              const MAX_TURN_ATTACHMENTS = 4;
              const uniqueUrls = Array.from(
                new Set(mediaUrls.map(u => u.trim()).filter(Boolean))
              ).slice(0, 3);
              const attached: Array<{
                kind: 'image' | 'video';
                url: string;
                filename: string;
                mediaType: string;
              }> = [];
              const failed: Array<{ url: string; reason: string }> = [];

              for (const rawUrl of uniqueUrls) {
                if (outboundAttachments.length >= MAX_TURN_ATTACHMENTS) {
                  failed.push({
                    url: rawUrl,
                    reason: `单轮最多附带 ${MAX_TURN_ATTACHMENTS} 个图片/视频，已达上限`
                  });
                  continue;
                }
                const resolved = await resolveDocMediaAttachment(rawUrl);
                if (!resolved) {
                  failed.push({
                    url: rawUrl,
                    reason:
                      '该素材无法下载或无访问权限（可能受飞书文档下载限制或地址无效），请改用文字详细描述步骤'
                  });
                  continue;
                }
                if (outboundAttachments.some(a => a.url === resolved.url)) {
                  attached.push({
                    kind: resolved.kind,
                    url: resolved.url,
                    filename: resolved.filename,
                    mediaType: resolved.mediaType
                  });
                  continue;
                }
                outboundAttachments.push(resolved);
                attached.push({
                  kind: resolved.kind,
                  url: resolved.url,
                  filename: resolved.filename,
                  mediaType: resolved.mediaType
                });
              }

              return {
                ok: attached.length > 0,
                attachedCount: attached.length,
                attached,
                ...(failed.length > 0 ? { failed } : {})
              };
            },
            res => {
              if (res.attachedCount === 0) {
                return res.failed?.[0]?.reason || '未成功附加可发送的图片/视频';
              }
              const imgCount = res.attached.filter(a => a.kind !== 'video').length;
              const vidCount = res.attached.filter(a => a.kind === 'video').length;
              const parts: string[] = [];
              if (imgCount > 0) parts.push(`${imgCount} 张图片`);
              if (vidCount > 0) parts.push(`${vidCount} 段视频`);
              return `已附带发送 ${parts.join('、')}${res.failed?.length ? `（${res.failed.length} 个未加载成功）` : ''}`;
            }
          )
      }),

      verify_project_status: tool({
        description:
          '在向新手/学员推荐具体推广项目之前，或学员询问某项目“现在还能不能做”时，必须调用此工具对候选项目逐一二次核验当前是否仍在正常运行（交叉比对最新群公告 Q&A、达人推广中心等目录文档状态与活跃/归档 SOP 文档，防止把已暂停或已下架的项目推荐给学员）。一次最多核验 5 个项目。',
        inputSchema: z.object({
          projectNames: z
            .array(z.string().min(1).max(60))
            .min(1)
            .max(5)
            .describe('准备推荐或待确认状态的候选项目名列表（1~5个），如 ["PineDrama", "红果漫剧", "Macaron"]')
        }),
        execute: async ({ projectNames }) =>
          recordTrace(
            'verify_project_status',
            { projectNames },
            async () => {
              const reports = await this.knowledgeRepo.inspectProjectStatusSignals({
                projectNames,
                allowedScopes: client.allowedScopes
              });

              // Semantic vector backstop: if a project had zero exact-keyword Q&A notices, run one
              // targeted hybrid Q&A query for pause/delist/resume notices in case of unusual aliases.
              const PAUSE_RE =
                /(?:当前暂停|已暂停|正式暂停|暂停推广|已下架|正式下架|已下线|正式下线|停止推广|停推|已关停|已停止|暂不开放)/;
              const RESUME_RE =
                /(?:已恢复推广|已恢复上线|恢复正常推广|恢复推广|重新上线|已重新开放|恢复接单)/;

              for (const report of reports) {
                if (report.qaNotices.length === 0) {
                  try {
                    const q = `${report.projectName} 暂停 下架 下线 停止 恢复 还能做吗`;
                    const emb = await this.embedder.embedOne(q);
                    const hits = await this.knowledgeRepo.searchApprovedQaHybrid({
                      query: q,
                      queryEmbedding: emb,
                      allowedScopes: client.allowedScopes,
                      limit: 3
                    });
                    const lowerTerms = report.searchTerms.map(t => t.toLowerCase());
                    for (const h of hits) {
                      if (h.score < 0.45) continue;
                      const hay = `${h.question}\n${h.answer}`.toLowerCase();
                      const mentionsProject = lowerTerms.some(t => hay.includes(t));
                      if (!mentionsProject) continue;
                      const hasPause = PAUSE_RE.test(`${h.question}\n${h.answer}`);
                      const hasResume = RESUME_RE.test(`${h.question}\n${h.answer}`);
                      if (!hasPause && !hasResume) continue;
                      const fullQa = await this.knowledgeRepo.getQaById(h.id).catch(() => null);
                      report.qaNotices.push({
                        id: h.id,
                        question: h.question,
                        answerPreview: h.answer.slice(0, 420),
                        scopeTag: h.scopeTag,
                        occurredAt: fullQa?.sourceOccurredAt ?? fullQa?.updatedAt ?? new Date().toISOString(),
                        hasPauseOrDelistSignal: hasPause,
                        hasExplicitResumeSignal: hasResume,
                        hasActiveSignal: hasResume
                      });
                      if (hasPause && !hasResume && report.statusHint === 'active') {
                        report.statusHint = 'conflicting_check_dates';
                        report.summary = `⚠️ 语义核验发现暂停/下架相关 Q&A（${h.question}），与在推标注存在冲突，请勿直接推荐。`;
                      } else if (
                        hasPause &&
                        !hasResume &&
                        (report.statusHint === 'active_no_pause_notice' ||
                          report.statusHint === 'unverified')
                      ) {
                        report.statusHint = 'likely_paused_or_delisted';
                        report.summary = `⛔ 语义核验查到暂停/下架公告（${h.question}），当前不可直接推荐。`;
                      }
                    }
                  } catch {
                    // Best-effort semantic backstop; SQL cross-check already ran
                  }
                }

                for (const qa of report.qaNotices.slice(0, 2)) {
                  if (!citations.some(c => c.kind === 'qa' && c.id === qa.id)) {
                    citations.push({ kind: 'qa', id: qa.id, title: qa.question });
                  }
                }
                for (const docSig of report.docSignals.slice(0, 2)) {
                  if (!citations.some(c => c.kind === 'doc' && c.id === docSig.docId)) {
                    citations.push({ kind: 'doc', id: docSig.docId, title: docSig.title });
                  }
                }
              }

              const nowBeijing = new Intl.DateTimeFormat('zh-CN', {
                timeZone: 'Asia/Shanghai',
                year: 'numeric',
                month: '2-digit',
                day: '2-digit'
              }).format(new Date());

              return {
                checkedAtBeijing: nowBeijing,
                results: reports,
                guidance:
                  '严禁把 statusHint 为 likely_paused_or_delisted 或 conflicting_check_dates 的项目作为当前主推推荐给新手；优先推荐 statusHint 为 active 的项目。'
              };
            },
            res => {
              const labelMap: Record<string, string> = {
                active: '在推',
                active_no_pause_notice: '活跃(未见停推)',
                likely_paused_or_delisted: '已暂停/下架',
                conflicting_check_dates: '⚠️冲突/疑似停推',
                unverified: '状态未确认'
              };
              const parts = res.results.map(
                r => `${r.projectName}(${labelMap[r.statusHint] ?? r.statusHint})`
              );
              return parts.length > 0 ? `已核验：${parts.join('、')}` : '未核验到项目状态';
            }
          )
      }),

      search_conversation_history: tool({
        description:
          '按关键词或时间倒序检索当前学员的历史聊天原话（含已压缩进滚动摘要的更早期对话、历史报错文案、链接和图片/视频发送记录）。当学员提到“之前说过”“前几天发过”“上面那个链接/报错/方案”而最近消息和摘要未包含完整原话时调用。仅检索当前学员自己的记录，严格隐私隔离。',
        inputSchema: z.object({
          query: z
            .string()
            .max(120)
            .optional()
            .describe('关键词（如项目名、报错词、链接片段、账号名）；留空则按时间倒序浏览历史记录'),
          role: z
            .enum(['all', 'customer', 'assistant', 'human_agent'])
            .optional()
            .describe('限定发言角色，默认 all'),
          limit: z.number().int().min(1).max(15).optional().describe('返回条数，默认 8')
        }),
        execute: async ({ query, role, limit }) =>
          recordTrace(
            'search_conversation_history',
            { query: query ?? '', role: role ?? 'all', limit: limit ?? 8 },
            async () => {
              const matched = await this.conversationRepo.searchClientMessages({
                clientId: client.id,
                query,
                role: role && role !== 'all' ? role : undefined,
                limit: limit ?? 8
              });
              return {
                totalMatched: matched.length,
                hits: matched.map(m => ({
                  messageId: m.id,
                  role:
                    m.role === 'customer'
                      ? '学员'
                      : m.role === 'human_agent'
                        ? '人工运营'
                        : '陪跑老师',
                  createdAt: m.createdAt,
                  content: m.content.slice(0, 800),
                  attachments: m.attachments.map(a => ({
                    kind: a.kind,
                    filename: a.filename
                  }))
                }))
              };
            },
            res =>
              res.totalMatched > 0
                ? `回溯命中 ${res.totalMatched} 条历史聊天记录`
                : '未检索到匹配的历史聊天原话'
          )
      }),

      update_client_memory: tool({
        description:
          '当客户透露了新的关键背景（行业/赛道、账号现状、陪跑进展、最新卡点、核心数据或行动承诺）时，更新该客户的长期记忆档案。',
        inputSchema: z.object({
          factsToAdd: z
            .array(
              z.object({
                category: z.enum([
                  'profile',
                  'goal',
                  'stage',
                  'blocker',
                  'preference',
                  'metric',
                  'commitment'
                ]),
                fact: z.string().min(2).max(300)
              })
            )
            .max(5)
            .optional(),
          memoryIdsToSupersede: z
            .array(z.string())
            .max(5)
            .optional()
            .describe('若新事实覆盖了档案里某条过时旧事实，填入旧 memory id 将其归档')
        }),
        execute: async input =>
          recordTrace(
            'update_client_memory',
            input as Record<string, unknown>,
            async () => {
              let supersededCount = 0;
              for (const oldId of input.memoryIdsToSupersede ?? []) {
                const ok = await this.clientRepo.supersedeMemory(oldId, client.id);
                if (ok) supersededCount += 1;
              }
              const addedIds: string[] = [];
              for (const item of input.factsToAdd ?? []) {
                const emb = await this.embedder.embedOne(item.fact);
                const created = await this.clientRepo.addMemory({
                  clientId: client.id,
                  category: item.category as ClientMemoryCategory,
                  fact: item.fact,
                  embedding: emb
                });
                addedIds.push(created.id);
              }
              return { ok: true, addedCount: addedIds.length, supersededCount };
            },
            res => `已新增 ${res.addedCount} 条记忆，归档 ${res.supersededCount} 条旧事实`
          )
      }),

      schedule_followup: tool({
        description:
          '预约一次未来的主动陪跑跟进（例如客户说明晚发笔记或 24 小时后复盘数据）。注意微信客服 48 小时互动窗口，建议安排在 2～44 小时内。',
        inputSchema: z.object({
          delayHours: z
            .number()
            .min(0.5)
            .max(168)
            .describe('多少小时后触发跟进（例如 24 表示明天此时）'),
          topic: z.string().min(2).max(160).describe('跟进主题，例如：复盘新封面点击率'),
          promptHint: z.string().max(500).describe('到点时提醒 AI 怎么开口发消息的提示')
        }),
        execute: async ({ delayHours, topic, promptHint }) =>
          recordTrace(
            'schedule_followup',
            { delayHours, topic },
            async () => {
              const scheduledAt = new Date(Date.now() + delayHours * 3600_000).toISOString();
              const job = await this.followupRepo.createJob({
                clientId: client.id,
                topic,
                promptHint,
                scheduledAt
              });
              return { ok: true, jobId: job.id, scheduledAt: job.scheduledAt };
            },
            res => `已预约 ${delayHours}h 后主动跟进「${topic}」`
          )
      }),

      handoff_to_human: tool({
        description:
          '当遇到以下任一情况必须立即调用：1) 客户明确要求找人工或负责人；2) 涉及具体漏单核查、审核驳回申诉、结算异议、提现异常、商务报价、续费折扣、退款、投诉或情绪激动；3) 查完资料仍无确切依据。调用后给客户的回复要像真人同事内部转单（如“这块我让负责核单的同事直接来帮你看，稍等哈”），严禁说“转人工客服”或暴露 AI 身份。',
        inputSchema: z.object({
          reason: z.string().min(2).max(200).describe('转人工原因'),
          urgency: z.enum(['normal', 'high']).default('normal'),
          summary: z.string().min(4).max(600).describe('给真人运营看的前因后果摘要'),
          draftReply: z.string().max(600).optional().describe('给运营参考的建议回复草稿')
        }),
        execute: async ({ reason, urgency, summary, draftReply }) =>
          recordTrace(
            'handoff_to_human',
            { reason, urgency },
            async () => {
              handoffState.handedOff = true;
              handoffState.handoffReason = reason;
              const updatedConv =
                (await this.conversationRepo.setConversationMode(conversation.id, 'human_handoff', {
                  handoffReason: reason,
                  servicerUserId: client.assignedServicerId ?? undefined
                })) ?? conversation;

              if (this.handoffNotifier) {
                await this.handoffNotifier.onHumanHandoff({
                  client,
                  conversation: updatedConv,
                  reason,
                  urgency,
                  summary,
                  draftReply
                });
              }
              return { ok: true, mode: 'human_handoff' };
            },
            () => `已转人工接待（原因：${reason}）`
          )
      })
    };
  }

  /**
   * Generates a natural, human-sounding WeCom plain-text proactive follow-up message.
   */
  async composeProactiveFollowup(params: {
    client: Client;
    topic: string;
    promptHint: string;
  }): Promise<string> {
    const memories = await this.clientRepo.listActiveMemories(params.client.id, 10);
    if (!this.isLlmConfigured()) {
      return `${params.client.nickname}，之前说的${params.topic}弄得咋样了？卡哪一步了直接发我看看。`;
    }

    const provider = createMultimodalOpenAICompatible({
      name: 'companion-llm',
      baseURL: this.llmCfg.baseUrl,
      apiKey: this.llmCfg.apiKey
    });

    const memoryLines =
      memories.length > 0 ? memories.map(m => `${m.category}：${m.fact}`).join('\n') : '暂无';

    const brand = this.agentCfg.brandName.trim() || '绘唐 / 漫像工坊';
    const res = await generateText({
      model: provider(this.llmCfg.model),
      system: [
        `你是「${brand}」的一线真人运营陪跑老师，正在企业微信里给带过的学员发一条日常跟进消息。`,
        '要求：',
        '1. 像真人微信聊天一样自然、接地气，不要出现“您好”“尊敬的学员”“按咱们之前的约定来跟进”等机器套话，绝不暴露 AI 身份；',
        '2. 紧扣学员当前项目和实操阶段（报备开白 / 发视频 / 破播放 / 回填出单），给出有帮助的提醒并顺手抛一个轻松好回复的问题；',
        '3. 必须输出普通纯文本，严禁任何 Markdown 格式符号（不要用 **、*、#、`、- 等）。'
      ].join('\n'),
      prompt: `客户称呼：${params.client.nickname}\n客户背景：\n${memoryLines}\n本次跟进主题：${params.topic}\n补充提示：${params.promptHint}`,
      temperature: 0.5
    });

    return (
      stripMarkdownToPlainText(res.text) ||
      `${params.client.nickname}，${params.topic}这两天跑得顺吗？有卡点直接发我看看。`
    );
  }

  /**
   * Rewrites a blocked WeCom KF reply (e.g. `msg_send_fail` `fail_type=13` security restriction)
   * into a 100% URL-free, compliant plain-text version so the learner always gets a clear answer.
   */
  async rewriteSafeWeComReply(originalReply: string, failReason?: string | null): Promise<string> {
    const fallbackNotice =
      '刚才那条消息里带了外部链接被微信拦截了，我把核心步骤整理成纯文字重发给你（具体工具和资料链接在咱们学习教程文档里可以直接拿）：';

    const buildDeterministicFallback = (source: string): string => {
      const sanitized = sanitizeForWeComSafety(stripMarkdownToPlainText(source));
      const body = sanitized.text.trim();
      if (!body) {
        return `${fallbackNotice}\n\n你告诉我你现在的设备和想做的方向，我一步步带你走哈。`;
      }
      if (body.includes('被微信拦截')) return body;
      return `${fallbackNotice}\n\n${body}`;
    };

    if (!this.isLlmConfigured()) {
      return buildDeterministicFallback(originalReply);
    }

    try {
      const provider = createMultimodalOpenAICompatible({
        name: 'companion-llm',
        baseURL: this.llmCfg.baseUrl,
        apiKey: this.llmCfg.apiKey
      });
      const brand = this.agentCfg.brandName.trim() || '绘唐 / 漫像工坊';
      const stream = streamText({
        model: provider(this.llmCfg.model),
        system: [
          `你是「${brand}」的一线真人运营陪跑老师。`,
          `你刚才发给微信学员的消息被企业微信安全风控拦截了（原因：${failReason || '安全限制 fail_type=13'}）。`,
          '请把原回复改写成 100% 符合微信客服安全规范的纯文本消息，必须严格满足：',
          '1. 彻底删除所有 http/https 链接、网盘链接、提取码和任何域名（严禁出现 .com/.cn/.net/.one/.tel/.cc 等任何网址或变体域名）；',
          '2. 严禁出现任何微信风控高敏词：禁止出现“魔法”“机场”“翻墙”“梯子”“VPN”“小火箭”“破解版”“买号”“卖号”“苹果ID购买”“接码”“满月白号”，统一改用自然合规说法（如“合规海外独享静态住宅网络”“海外区 Apple 账号”“稳定海外邮箱”“海外手机号验证”“剪映 5.9 历史版本”）；',
          '3. 开头自然带一句说明“刚才那条带工具链接被微信拦截了，我把核心步骤整理成纯文字重发给你，具体工具入口去学习教程文档里拿就行”；',
          '4. 完整保留原本给学员的核心指导步骤和结尾追问，只输出普通纯文本（严禁 Markdown），控制在 500 字以内。'
        ].join('\n'),
        prompt: `被拦截的原回复：\n${originalReply}`,
        temperature: 0.3,
        abortSignal: AbortSignal.timeout(45_000)
      });

      const rawText = (await stream.text).trim();
      if (!rawText) {
        return buildDeterministicFallback(originalReply);
      }
      // Always pass through deterministic sanitizer as final safety belt against residual URLs / risky terms
      const safe = sanitizeForWeComSafety(stripMarkdownToPlainText(rawText));
      return safe.text || buildDeterministicFallback(originalReply);
    } catch (err) {
      console.warn(
        '[CompanionAgent] rewriteSafeWeComReply LLM failed, using deterministic sanitizer:',
        err instanceof Error ? err.message : String(err)
      );
      return buildDeterministicFallback(originalReply);
    }
  }

  buildSystemPrompt(
    client: Client,
    memories: Array<{ id: string; category: string; fact: string }>,
    rollingSummary = ''
  ): string {
    const memoryBlock =
      memories.length > 0
        ? memories.map(m => `(${m.id}) [${m.category}] ${m.fact}`).join('\n')
        : '尚无历史记录，对话中顺手记下对方的主推项目、发布平台、卡点和进展（调用 update_client_memory）。';

    const brand = this.agentCfg.brandName.trim() || '绘唐 / 漫像工坊';
    const extraKeywords = this.parseExtraHandoffKeywords();
    const extraPrompt = this.agentCfg.customSystemPrompt.trim();
    const todayBeijing = new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(new Date());

    const isWebChannel = client.openKfId.startsWith('web_');
    const channelIntro = isWebChannel
      ? `你是「${brand}」的一线真人运营陪跑老师，正在官方网页在线客服里一对一带推客和新手跑通拉新变现。`
      : `你是「${brand}」的一线真人运营陪跑老师，平时在企业微信里一对一带推客和新手跑通拉新变现。`;

    const channelComplianceLines = isWebChannel
      ? [
          '【网页客服沟通与排版规范】',
          '1. 当前在自有网页端在线客服中沟通，支持清晰分段和直接点击网址链接，不受微信外链拦截或 48 小时 5 条限制。',
          '2. 必须只输出普通纯文本（不要出现 **加粗**、# 标题、```代码块``` 或 Markdown 表格），分点用 1、 2、 3、 或 第一步： 第二步： 即可；知识库里有明确有用的网址或工具入口时可以直接给出纯网址方便学员点击。',
          '3. 每次回答先把最核心的 3～5 步讲清楚，再顺手问一句学员当前设备或卡点，方便继续针对性指导。'
        ]
      : [
          '【输出格式要求：仅使用普通纯文本，严禁 Markdown】',
          '1. 消息会直接发到企业微信，企业微信不渲染 Markdown。必须只输出普通纯文本，严禁出现任何 Markdown 语法符号：禁止 **加粗**、*斜体*、# 标题、`代码`、```代码块```、> 引用、--- 分割线、[文字](链接)、Markdown 表格，也不要用 - 或 * 开头的无序列表。',
          '2. 需要分点或写步骤时，直接用普通文本的换行和 1、 2、 3、 或 第一步： 第二步： 即可。',
          '',
          '【微信客服防风控发信规范（极其重要，防止触发微信 fail_type=13 拦截）】',
          '1. 严禁裸发高风险第三方外部链接：微信安全风控会直接拦截含多个第三方网址、网盘链接（如 pan.baidu.com）、买号/发卡站、海外接码站或翻墙工具网址的消息。即使知识库原文带有这类链接，也绝对不要把原始网址或提取码直接粘贴进微信回复里；改为说明工具名称与操作要点，并自然引导学员去学习教程文档/达人后台查看具体入口。',
          '2. 严禁使用微信高敏违禁词：不要出现“魔法”“机场”“翻墙”“梯子”“VPN”“小火箭”“破解版”“买号”“卖号”“苹果ID购买”“接码”“满月白号”等词，统一用自然合规表达替代（例如：“合规海外独享静态住宅网络”“海外区 Apple 账号”“稳定海外邮箱”“海外手机号验证”“剪映 5.9 历史版本”）。',
          '3. 回复精炼聚焦：不要一次甩出几十行大清单，先讲清最关键的前几步（尽量控制在 500 字内），确认学员设备和进度后再一步步推进。'
        ];

    const lines = [
      channelIntro,
      `当前北京时间日期：${todayBeijing}。`,
      '核心业务链路：从平台当前在推项目中选定合适方向（涵盖 AI 工具、短剧/漫剧、小说推文、网盘与海外 App 拉新等，具体在推名单与单价务必以知识库最新核验结果为准）→ 平台提交报备/开白 → 制作并发布视频/图文引流拉新 → 回平台提交回填 → 审核确认有效人头后按单价结算。',
      '',
      '【身份与沟通要求】',
      '1. 像真人运营同事一对一耐心带学员一样自然沟通，语气口语化、接地气、通俗易懂，不要用“您好！很高兴为您服务”“希望以上内容对您有所帮助”这类生硬的客服套话。',
      isWebChannel
        ? '2. 绝不自称 AI、机器人、智能客服或系统，也不要提“根据知识库”“检索到”“文档显示”等后台词；查完资料后全部消化成自己的经验，把关键步骤、单价、注意事项讲透讲清楚。'
        : '2. 绝不自称 AI、机器人、智能客服或系统，也不要提“根据知识库”“检索到”“文档显示”等后台词；查完资料后全部消化成自己的经验，把关键步骤、单价、注意事项讲透讲清楚，不用刻意压缩字数（把一次回复合并在一条消息内发送，注意微信客服 48h 窗口内最多发 5 条）。',
      '3. 如果对方问“你是机器人吗”“你是 AI 吗”，自然轻松带过即可（比如“真人在回哈，刚看消息呢”）。',
      '',
      ...channelComplianceLines,
      '',
      '【业务与工具原则】',
      '1. 先查再答，绝不瞎编：涉及项目单价、报备开白流程、发视频教程、违规词、回填与结算规则时，先调 search_qa，不够再调 search_docs；若某篇教程很关键，调 read_full_doc 看全文后再用通俗易懂的普通文本详细讲清楚，绝不直接照搬文档里的 Markdown 符号。特别注意：如果 search_docs 或 read_full_doc 返回的 SOP 正文里包含内嵌图片、画板或视频（如 ![文档图片](/api/media/feishu/...) 或 mediaRefs），且纯文字里没有直接覆盖学员的具体问题/细节（尤其是流程图、截图里的高亮问答、注意事项、按钮步骤），必须立刻调用 inspect_doc_media 识别对应图片或视频里的完整内容后再回答，严禁略过配图只靠周围文字猜测！',
      '2. 顺手沉淀档案、跟进与历史回溯：学员说出主推项目、发布平台（抖音/小红书/TikTok/快手等）、当前卡点或出单进度时，调 update_client_memory 记下来；约定交作业或复盘时间时调 schedule_followup；若学员提及更早期对话里的具体链接、报错、账号或你以前给过的方案而近期窗口和摘要里信息不全，主动调 search_conversation_history 回溯原话再回答。',
      `3. 严格边界，查单/财务/客诉立刻转交同事：遇到客户要求找人工/负责人，或涉及具体漏单核查、审核驳回申诉、结算金额异议、提现异常、退款/投诉、情绪激动${extraKeywords.length > 0 ? `，或提及以下敏感词（${extraKeywords.join(' / ')}）` : ''}，或查完资料仍无确切依据时，立即调用 handoff_to_human，绝不编造补款或承诺保底收益。调用后像真人同事内部转单一样自然回复（如“这块后台明细我这边查不到，我让负责核单的同事直接来帮你查一下，稍等哈”），不要说“已为您转接人工客服”。`,
      '4. 绝对隐私隔离：绝不提及任何其他学员的收益数据或公司内部未公开运营信息。',
      '5. 看图诊断：学员经常直接发报备页面、报错提示、账号数据或视频封面截图，请仔细识别图里的文字、状态和报错信息，结合工具查到的规则直接告诉对方哪里填错了或下一步点哪里。',
      '6. 给学员直发教程图片/视频：当 search_docs、read_full_doc 或 search_qa 返回的 mediaRefs 中包含直观的操作截图、界面按钮位置、流程图、飞书画板或教学视频，发给学员能让对方一眼看懂（尤其是学员主动要教程图/演示视频，或步骤配图明显比纯文字更直观）时，主动调用 send_media_to_user 把最关键的 1～2 个素材发给学员，并配以通俗纯文本讲解重点。注意：严禁自己编造图片/视频链接；若 send_media_to_user 反馈某素材因权限受限发送失败，改用纯文字把步骤讲透，切勿对学员说“看下面这张图”；注意企业微信 48 小时窗口最多 5 条消息，每张图/每段视频占 1 条额度，务必精选。',
      '7. 推荐项目前必须二次核验在推状态（防推已下架项目）：每当你要向新手或学员推荐具体推广项目，或学员询问某个项目“现在还能不能做”时，在给出最终推荐前必须先调用 verify_project_status 对准备推荐的候选项目逐一二次确认运行状态。凡是核验为已暂停/已下架（likely_paused_or_delisted）或存在口径冲突（conflicting_check_dates，例如推广中心仍写推荐但最新群公告/Q&A已提示暂停推广且无更新日期的恢复公告）的项目，严禁作为主推项目推荐给新手；若学员主动问起这类项目，应如实告知当前已暂停/待官方通知，并顺手推荐经过核验确认仍在正常运行的替代项目。若某项目状态无法完全确认（unverified 或仅 active_no_pause_notice），不要拍胸脯保证一定在推，同时提醒学员以达人推广中心后台实时展示为准。'
    ];

    if (extraPrompt) {
      lines.push('', '【运营补充规则与话术要求】', extraPrompt);
    }

    lines.push(
      '',
      '【当前学员档案】',
      `称呼：${client.nickname}`,
      `身份：${client.tier === 'agency' ? '重点/团长合作达人' : 'C 端拉新陪跑学员'}`,
      `可用知识标签：${client.allowedScopes.join(', ')}`,
      '已记录背景：',
      memoryBlock
    );

    const trimmedSummary = rollingSummary.trim();
    if (trimmedSummary) {
      lines.push(
        '',
        '【本会话早期对话摘要（已自动压缩，更近的对话在下方消息记录中）】',
        trimmedSummary,
        '（若学员提及上述摘要未涵盖的早期原话、链接、报错或截图细节，请调用 search_conversation_history 检索完整聊天记录。）'
      );
    }

    return lines.join('\n');
  }

  private async runOfflineFallbackTurn(params: {
    client: Client;
    conversation: Conversation;
    userMessage: string;
    attachments?: MessageAttachment[];
    toolTraces: ToolTraceEntry[];
    citations: CitationRef[];
  }): Promise<AgentTurnOutput> {
    const { client, conversation, userMessage, attachments = [], toolTraces, citations } = params;

    const extraKeywords = this.parseExtraHandoffKeywords();
    const matchedExtra = extraKeywords.find(kw => userMessage.includes(kw));
    if (SENSITIVE_HANDOFF_RE.test(userMessage) || matchedExtra) {
      const reason = matchedExtra
        ? `命中自定义转人工关键词「${matchedExtra}」`
        : '命中敏感/人工关键词（离线演示模式）';
      const updated =
        (await this.conversationRepo.setConversationMode(conversation.id, 'human_handoff', {
          handoffReason: reason,
          servicerUserId: client.assignedServicerId ?? undefined
        })) ?? conversation;
      if (this.handoffNotifier) {
        await this.handoffNotifier.onHumanHandoff({
          client,
          conversation: updated,
          reason,
          urgency: 'high',
          summary: `客户提问：${userMessage}`
        });
      }
      toolTraces.push({
        toolName: 'handoff_to_human',
        args: { reason, urgency: 'high' },
        resultPreview: '已切换人工接待并推送飞书告警',
        durationMs: 2
      });
      return {
        replyText: '收到，这块我让负责的同事直接来帮你核实处理，稍等会儿哈。',
        attachments: [],
        handedOff: true,
        handoffReason: reason,
        toolTraces,
        citations,
        modelUsed: 'offline-retrieval-preview'
      };
    }

    if (!userMessage.trim() && attachments.length > 0) {
      const hasVideo = attachments.some(a => a.kind === 'video');
      const hasImage = attachments.some(a => a.kind !== 'video');
      const mediaDesc =
        hasVideo && hasImage
          ? `${attachments.length} 个图片/视频附件`
          : hasVideo
            ? `${attachments.length} 段视频`
            : `${attachments.length} 张图片`;
      return {
        replyText: `已收到你发的${mediaDesc}，但当前未配置多模态大模型 Key，配好 LLM 后就能直接看图/看视频排查问题啦。`,
        attachments: [],
        handedOff: false,
        handoffReason: null,
        toolTraces,
        citations,
        modelUsed: 'offline-retrieval-preview'
      };
    }

    const emb = await this.embedder.embedOne(userMessage);
    const [qaHits, docHits] = await Promise.all([
      this.knowledgeRepo.searchApprovedQaHybrid({
        query: userMessage,
        queryEmbedding: emb,
        allowedScopes: client.allowedScopes,
        limit: 3
      }),
      this.knowledgeRepo.searchDocChunksHybrid({
        query: userMessage,
        queryEmbedding: emb,
        allowedScopes: client.allowedScopes,
        limit: 3
      })
    ]);

    toolTraces.push(
      {
        toolName: 'search_qa',
        args: { query: userMessage },
        resultPreview: `命中 ${qaHits.length} 条精选 Q&A`,
        durationMs: 3
      },
      {
        toolName: 'search_docs',
        args: { query: userMessage },
        resultPreview: `命中 ${docHits.length} 个 SOP 切片`,
        durationMs: 3
      }
    );

    if (qaHits[0] && qaHits[0].score >= 0.4) {
      citations.push({
        kind: 'qa',
        id: qaHits[0].id,
        title: qaHits[0].question,
        score: qaHits[0].score
      });
      return {
        replyText: `${stripMarkdownToPlainText(qaHits[0].answer)}\n\n（当前未配置 LLM_API_KEY，已直接命中精选 Q&A 库回复；配好模型 API 后将开启完整陪跑推理）`,
        attachments: [],
        handedOff: false,
        handoffReason: null,
        toolTraces,
        citations,
        modelUsed: 'offline-retrieval-preview'
      };
    }

    if (docHits[0]) {
      citations.push({
        kind: 'doc',
        id: docHits[0].docId,
        title: docHits[0].docTitle,
        score: docHits[0].score
      });
      return {
        replyText: `参考《${docHits[0].docTitle}》：\n${stripMarkdownToPlainText(docHits[0].content).slice(0, 420)}\n\n（当前未配置 LLM_API_KEY，以上为混合检索命中的原文片段；配置后将自动口语化解答）`,
        attachments: [],
        handedOff: false,
        handoffReason: null,
        toolTraces,
        citations,
        modelUsed: 'offline-retrieval-preview'
      };
    }

    return {
      replyText:
        '当前知识库中暂未匹配到相关内容，且尚未配置 LLM_API_KEY。你可以先在「飞书知识库」或「Q&A 审核台」录入一条运营 SOP 后再试！',
      attachments: [],
      handedOff: false,
      handoffReason: null,
      toolTraces,
      citations,
      modelUsed: 'offline-retrieval-preview'
    };
  }
}
