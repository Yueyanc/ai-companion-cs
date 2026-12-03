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

export const LlmProviderViewSchema = z.object({
  id: z.string(),
  name: z.string(),
  baseUrl: z.string(),
  apiKey: SecretFieldStatusSchema,
  models: z.array(z.string()),
  isCustom: z.boolean().optional()
});
export type LlmProviderView = z.infer<typeof LlmProviderViewSchema>;

export const RuntimeSettingsViewSchema = z.object({
  llm: z.object({
    baseUrl: z.string(),
    model: z.string(),
    apiKey: SecretFieldStatusSchema,
    activeProviderId: z.string().nullable().optional()
  }),
  llmProviders: z.array(LlmProviderViewSchema).default([]),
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

export const MAX_CUSTOM_SYSTEM_PROMPT_CHARS = 100_000;
export const MAX_EXTRA_HANDOFF_KEYWORDS_CHARS = 4_000;

const SecretUpdateSchema = z.string().max(4000).nullable().optional();

export const UpdateLlmProviderInputSchema = z.object({
  id: z.string().min(1).max(80),
  name: z.string().min(1).max(120),
  baseUrl: z.string().max(500),
  apiKey: SecretUpdateSchema,
  models: z.array(z.string().min(1).max(200)).max(300),
  isCustom: z.boolean().optional()
});
export type UpdateLlmProviderInput = z.infer<typeof UpdateLlmProviderInputSchema>;

export const UpdateRuntimeSettingsInputSchema = z.object({
  llm: z
    .object({
      baseUrl: z.string().max(500).optional(),
      model: z.string().max(200).optional(),
      apiKey: SecretUpdateSchema,
      activeProviderId: z.string().max(80).nullable().optional()
    })
    .optional(),
  llmProviders: z.array(UpdateLlmProviderInputSchema).max(60).optional(),
  deleteProviderIds: z.array(z.string().min(1).max(80)).max(60).optional(),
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
      brandName: z.string().max(120, '平台名称最多 120 字').optional(),
      customSystemPrompt: z
        .string()
        .max(
          MAX_CUSTOM_SYSTEM_PROMPT_CHARS,
          `补充提示词最多支持 ${MAX_CUSTOM_SYSTEM_PROMPT_CHARS.toLocaleString()} 字`
        )
        .optional(),
      extraHandoffKeywords: z
        .string()
        .max(
          MAX_EXTRA_HANDOFF_KEYWORDS_CHARS,
          `转人工敏感词最多支持 ${MAX_EXTRA_HANDOFF_KEYWORDS_CHARS.toLocaleString()} 字`
        )
        .optional()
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
  kind: SettingsTestKindSchema,
  providerId: z.string().max(80).optional(),
  baseUrl: z.string().max(500).optional(),
  model: z.string().max(200).optional(),
  apiKey: z.string().max(4000).optional()
});
export type SettingsTestInput = z.infer<typeof SettingsTestInputSchema>;

export const SettingsTestResultSchema = z.object({
  ok: z.boolean(),
  latencyMs: z.number().int(),
  message: z.string(),
  detail: z.string().optional()
});
export type SettingsTestResult = z.infer<typeof SettingsTestResultSchema>;

export const RemoteModelCapabilitySchema = z.enum(['vision', 'reasoning', 'tools']);
export type RemoteModelCapability = z.infer<typeof RemoteModelCapabilitySchema>;

export const RemoteModelKindSchema = z.enum(['chat', 'embedding', 'rerank']);
export type RemoteModelKind = z.infer<typeof RemoteModelKindSchema>;

export const RemoteModelItemSchema = z.object({
  id: z.string(),
  ownedBy: z.string().optional(),
  kind: RemoteModelKindSchema,
  capabilities: z.array(RemoteModelCapabilitySchema)
});
export type RemoteModelItem = z.infer<typeof RemoteModelItemSchema>;

export const FetchModelsInputSchema = z.object({
  providerId: z.string().max(80).optional(),
  baseUrl: z.string().min(1).max(500),
  apiKey: z.string().max(4000).optional(),
  target: z.enum(['llm', 'embedding', 'rerank']).optional()
});
export type FetchModelsInput = z.infer<typeof FetchModelsInputSchema>;

export const FetchModelsResultSchema = z.object({
  ok: z.boolean(),
  models: z.array(RemoteModelItemSchema),
  message: z.string()
});
export type FetchModelsResult = z.infer<typeof FetchModelsResultSchema>;

export const ReembedDocsResultSchema = z.object({
  reindexedDocs: z.number().int(),
  reindexedQa: z.number().int(),
  totalChunks: z.number().int(),
  usedRealEmbedding: z.boolean(),
  failedDocs: z.number().int()
});
export type ReembedDocsResult = z.infer<typeof ReembedDocsResultSchema>;
