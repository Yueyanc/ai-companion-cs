import { z } from 'zod';
import { ClientSchema, ClientTierSchema } from './client.js';

export const ConversationModeSchema = z.enum(['ai_active', 'human_handoff', 'closed']);
export type ConversationMode = z.infer<typeof ConversationModeSchema>;

export const ToolTraceEntrySchema = z.object({
  toolName: z.string(),
  args: z.record(z.unknown()).default({}),
  resultPreview: z.string().default(''),
  durationMs: z.number().int().min(0).default(0)
});
export type ToolTraceEntry = z.infer<typeof ToolTraceEntrySchema>;

export const CitationRefSchema = z.object({
  kind: z.enum(['qa', 'doc']),
  id: z.string(),
  title: z.string(),
  score: z.number().optional()
});
export type CitationRef = z.infer<typeof CitationRefSchema>;

export const MessageAttachmentKindSchema = z.enum(['image', 'video']);
export type MessageAttachmentKind = z.infer<typeof MessageAttachmentKindSchema>;

export const MessageAttachmentSchema = z.object({
  kind: MessageAttachmentKindSchema.default('image'),
  url: z.string().min(1),
  mediaType: z.string().default('image/jpeg'),
  filename: z.string().default('attachment'),
  posterUrl: z.string().optional(),
  durationSec: z.number().nonnegative().optional(),
  sizeBytes: z.number().int().nonnegative().optional()
});
export type MessageAttachment = z.infer<typeof MessageAttachmentSchema>;

export const ConversationSchema = z.object({
  id: z.string(),
  clientId: z.string(),
  clientNickname: z.string().default(''),
  clientTier: ClientTierSchema.default('personal'),
  clientStage: z.string().default('onboarding'),
  openKfId: z.string(),
  externalUserId: z.string(),
  mode: ConversationModeSchema.default('ai_active'),
  handoffReason: z.string().nullable().default(null),
  servicerUserId: z.string().nullable().default(null),
  rollingSummary: z.string().default(''),
  summarizedUpToMessageId: z.string().nullable().default(null),
  summaryUpdatedAt: z.string().nullable().default(null),
  compactedMessageCount: z.number().int().min(0).default(0),
  lastMessagePreview: z.string().default(''),
  lastMessageAt: z.string(),
  createdAt: z.string(),
  updatedAt: z.string()
});
export type Conversation = z.infer<typeof ConversationSchema>;

export const MessageDeliveryStateSchema = z.enum(['sent', 'failed', 'recovered']);
export type MessageDeliveryState = z.infer<typeof MessageDeliveryStateSchema>;

export const MessageDeliverySchema = z.object({
  channel: z.literal('wecom_kf').default('wecom_kf'),
  state: MessageDeliveryStateSchema.default('sent'),
  wecomMsgIds: z.array(z.string()).default([]),
  failType: z.number().int().nullable().default(null),
  failReason: z.string().nullable().default(null),
  failedAt: z.string().nullable().default(null),
  autoRetried: z.boolean().default(false),
  retryMessageId: z.string().nullable().default(null)
});
export type MessageDelivery = z.infer<typeof MessageDeliverySchema>;

export const ConversationMessageSchema = z.object({
  id: z.string(),
  conversationId: z.string(),
  externalMsgId: z.string().nullable().default(null),
  role: z.enum(['customer', 'assistant', 'human_agent', 'system']),
  content: z.string(),
  reasoningText: z.string().default(''),
  attachments: z.array(MessageAttachmentSchema).default([]),
  toolTraces: z.array(ToolTraceEntrySchema).default([]),
  citations: z.array(CitationRefSchema).default([]),
  modelUsed: z.string().nullable().default(null),
  delivery: MessageDeliverySchema.nullable().default(null),
  createdAt: z.string()
});
export type ConversationMessage = z.infer<typeof ConversationMessageSchema>;

export const SimulatorSendInputSchema = z
  .object({
    externalUserId: z.string().trim().min(1).max(128).default('sim_user_001'),
    nickname: z.string().trim().min(1).max(100).default('模拟陪跑学员'),
    tier: ClientTierSchema.default('personal'),
    allowedScopes: z.array(z.string().trim().min(1)).default(['*']),
    content: z.string().trim().max(4000).default(''),
    attachments: z.array(MessageAttachmentSchema).max(6).default([])
  })
  .refine(d => d.content.length > 0 || d.attachments.length > 0, {
    message: '请输入客户消息或上传图片/视频'
  });
export type SimulatorSendInput = z.infer<typeof SimulatorSendInputSchema>;

export const SimulatorSteerInputSchema = z
  .object({
    externalUserId: z.string().trim().min(1).max(128).default('sim_user_001'),
    content: z.string().trim().max(4000).default(''),
    attachments: z.array(MessageAttachmentSchema).max(6).default([])
  })
  .refine(d => d.content.length > 0 || d.attachments.length > 0, {
    message: '请输入引导消息或上传图片/视频'
  });
export type SimulatorSteerInput = z.infer<typeof SimulatorSteerInputSchema>;

export const SimulatorSteerResultSchema = z.object({
  ok: z.boolean(),
  mode: z.enum(['steered', 'idle', 'handoff']),
  messageId: z.string().optional()
});
export type SimulatorSteerResult = z.infer<typeof SimulatorSteerResultSchema>;

export const SimulatorTesterSummarySchema = z.object({
  client: ClientSchema,
  conversation: ConversationSchema.nullable(),
  messageCount: z.number().int().min(0),
  memoryCount: z.number().int().min(0)
});
export type SimulatorTesterSummary = z.infer<typeof SimulatorTesterSummarySchema>;

export const CreateSimulatorTesterInputSchema = z.object({
  externalUserId: z.string().trim().min(1).max(128).optional(),
  nickname: z.string().trim().min(1, '请输入测试员昵称').max(100),
  tier: ClientTierSchema.default('personal'),
  industry: z.string().trim().max(80).optional(),
  stage: z.string().trim().max(80).optional(),
  allowedScopes: z.array(z.string().trim().min(1)).default(['*'])
});
export type CreateSimulatorTesterInput = z.infer<typeof CreateSimulatorTesterInputSchema>;

export const HumanReplyInputSchema = z.object({
  content: z.string().trim().min(1, '请输入回复内容').max(4000),
  servicerUserId: z.string().trim().max(128).optional()
});
export type HumanReplyInput = z.infer<typeof HumanReplyInputSchema>;

export const PromoteReplyToQaInputSchema = z.object({
  question: z.string().trim().min(1).max(500).optional(),
  scopeTag: z.string().trim().min(1).max(64).default('general')
});
export type PromoteReplyToQaInput = z.infer<typeof PromoteReplyToQaInputSchema>;

export const PublicChatMessageSchema = z.object({
  id: z.string(),
  role: z.enum(['customer', 'assistant', 'human_agent']),
  content: z.string(),
  attachments: z.array(MessageAttachmentSchema).default([]),
  createdAt: z.string()
});
export type PublicChatMessage = z.infer<typeof PublicChatMessageSchema>;

export const PublicChatSessionResponseSchema = z.object({
  visitorId: z.string(),
  visitorToken: z.string(),
  nickname: z.string(),
  brandName: z.string(),
  conversationId: z.string().nullable(),
  mode: ConversationModeSchema.default('ai_active'),
  messages: z.array(PublicChatMessageSchema).default([])
});
export type PublicChatSessionResponse = z.infer<typeof PublicChatSessionResponseSchema>;

export const PublicChatSendInputSchema = z
  .object({
    content: z.string().trim().max(4000).default(''),
    attachments: z.array(MessageAttachmentSchema).max(4).default([])
  })
  .refine(d => d.content.length > 0 || d.attachments.length > 0, {
    message: '请输入消息内容或上传图片'
  });
export type PublicChatSendInput = z.infer<typeof PublicChatSendInputSchema>;

export const SystemOverviewStatsSchema = z.object({
  databaseDriver: z.enum(['postgres', 'pglite']),
  llmConfigured: z.boolean(),
  llmModel: z.string(),
  embeddingConfigured: z.boolean(),
  rerankConfigured: z.boolean(),
  wecomKfConfigured: z.boolean(),
  feishuConfigured: z.boolean(),
  feishuDriver: z.enum(['openapi', 'lark-cli', 'disabled']),
  counts: z.object({
    docs: z.number().int().min(0),
    chunks: z.number().int().min(0),
    approvedQa: z.number().int().min(0),
    draftQa: z.number().int().min(0),
    clients: z.number().int().min(0),
    activeHandoffs: z.number().int().min(0),
    pendingFollowups: z.number().int().min(0)
  })
});
export type SystemOverviewStats = z.infer<typeof SystemOverviewStatsSchema>;
