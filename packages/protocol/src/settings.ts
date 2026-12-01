import { z } from 'zod';

export const SecretSourceSchema = z.enum(['ui', 'env', 'none']);
export type SecretSource = z.infer<typeof SecretSourceSchema>;

export const SecretFieldStatusSchema = z.object({
  configured: z.boolean(),
  masked: z.string(),
  source: SecretSourceSchema
});
export type SecretFieldStatus = z.infer<typeof SecretFieldStatusSchema>;

export const FeishuModeSchema = z.enum(['auto', 'openapi', 'lark-cli', 'disabled']);
export type FeishuMode = z.infer<typeof FeishuModeSchema>;

export const RuntimeSettingsViewSchema = z.object({
  llm: z.object({
    baseUrl: z.string(),
    model: z.string(),
    apiKey: SecretFieldStatusSchema
  }),
  embedding: z.object({
    baseUrl: z.string(),
    model: z.string(),
    dimensions: z.number().int(),
    apiKey: SecretFieldStatusSchema
  }),
  rerank: z.object({
    baseUrl: z.string(),
    model: z.string(),
    apiKey: SecretFieldStatusSchema
  }),
  feishu: z.object({
    mode: FeishuModeSchema,
    larkCliProfile: z.string(),
    appId: z.string(),
    appSecret: SecretFieldStatusSchema,
    alertChatId: z.string()
  }),
  wecom: z.object({
    corpId: z.string(),
    kfSecret: SecretFieldStatusSchema,
    token: SecretFieldStatusSchema,
    encodingAesKey: SecretFieldStatusSchema,
    defaultOpenKfId: z.string(),
    defaultServicerUserId: z.string(),
    debounceMs: z.number().int()
  }),
  agent: z.object({
    brandName: z.string(),
    customSystemPrompt: z.string(),
    extraHandoffKeywords: z.string()
  }),
  updatedAt: z.string().nullable()
});
export type RuntimeSettingsView = z.infer<typeof RuntimeSettingsViewSchema>;

const SecretUpdateSchema = z.string().max(4000).nullable().optional();

export const UpdateRuntimeSettingsInputSchema = z.object({
  llm: z
    .object({
      baseUrl: z.string().max(500).optional(),
      model: z.string().max(200).optional(),
      apiKey: SecretUpdateSchema
    })
    .optional(),
  embedding: z
    .object({
      baseUrl: z.string().max(500).optional(),
      model: z.string().max(200).optional(),
      apiKey: SecretUpdateSchema
    })
    .optional(),
  rerank: z
    .object({
      baseUrl: z.string().max(500).optional(),
      model: z.string().max(200).optional(),
      apiKey: SecretUpdateSchema
    })
    .optional(),
  feishu: z
    .object({
      mode: FeishuModeSchema.optional(),
      larkCliProfile: z.string().max(120).optional(),
      appId: z.string().max(200).optional(),
      appSecret: SecretUpdateSchema,
      alertChatId: z.string().max(200).optional()
    })
    .optional(),
  wecom: z
    .object({
      corpId: z.string().max(200).optional(),
      kfSecret: SecretUpdateSchema,
      token: SecretUpdateSchema,
      encodingAesKey: SecretUpdateSchema,
      defaultOpenKfId: z.string().max(200).optional(),
      defaultServicerUserId: z.string().max(200).optional(),
      debounceMs: z.coerce.number().int().min(0).max(15000).optional()
    })
    .optional(),
  agent: z
    .object({
      brandName: z.string().max(120).optional(),
      customSystemPrompt: z.string().max(6000).optional(),
      extraHandoffKeywords: z.string().max(1000).optional()
    })
    .optional()
});
export type UpdateRuntimeSettingsInput = z.infer<typeof UpdateRuntimeSettingsInputSchema>;

export const SettingsTestKindSchema = z.enum([
  'llm',
  'embedding',
  'rerank',
  'feishu_alert',
  'wecom_token'
]);
export type SettingsTestKind = z.infer<typeof SettingsTestKindSchema>;

export const SettingsTestInputSchema = z.object({
  kind: SettingsTestKindSchema
});
export type SettingsTestInput = z.infer<typeof SettingsTestInputSchema>;

export const SettingsTestResultSchema = z.object({
  ok: z.boolean(),
  latencyMs: z.number().int(),
  message: z.string(),
  detail: z.string().optional()
});
export type SettingsTestResult = z.infer<typeof SettingsTestResultSchema>;

export const ReembedDocsResultSchema = z.object({
  reindexedDocs: z.number().int(),
  reindexedQa: z.number().int(),
  totalChunks: z.number().int(),
  usedRealEmbedding: z.boolean(),
  failedDocs: z.number().int()
});
export type ReembedDocsResult = z.infer<typeof ReembedDocsResultSchema>;
