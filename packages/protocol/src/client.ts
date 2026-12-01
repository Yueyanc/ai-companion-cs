import { z } from 'zod';

export const ClientTierSchema = z.enum(['agency', 'personal']);
export type ClientTier = z.infer<typeof ClientTierSchema>;

export const ClientSchema = z.object({
  id: z.string(),
  openKfId: z.string(),
  externalUserId: z.string(),
  nickname: z.string(),
  tier: ClientTierSchema.default('personal'),
  industry: z.string().default(''),
  stage: z.string().default('onboarding'),
  allowedScopes: z.array(z.string()).default(['general']),
  planExpiresAt: z.string().nullable().default(null),
  dailyQuota: z.number().int().min(1).max(10000).default(50),
  dailyUsedCount: z.number().int().min(0).default(0),
  dailyUsedDate: z.string().nullable().default(null),
  windowExpiresAt: z.string().nullable().default(null),
  windowQuotaLeft: z.number().int().min(0).max(5).default(0),
  assignedServicerId: z.string().nullable().default(null),
  lastMessageAt: z.string().nullable().default(null),
  createdAt: z.string(),
  updatedAt: z.string()
});
export type Client = z.infer<typeof ClientSchema>;

export const UpdateClientInputSchema = z.object({
  nickname: z.string().trim().min(1).max(120).optional(),
  tier: ClientTierSchema.optional(),
  industry: z.string().max(120).optional(),
  stage: z.string().max(120).optional(),
  allowedScopes: z.array(z.string().trim().min(1).max(64)).min(1).optional(),
  planExpiresAt: z.string().nullable().optional(),
  dailyQuota: z.number().int().min(1).max(10000).optional(),
  assignedServicerId: z.string().nullable().optional()
});
export type UpdateClientInput = z.infer<typeof UpdateClientInputSchema>;

export const ClientMemoryCategorySchema = z.enum([
  'profile',
  'goal',
  'stage',
  'blocker',
  'preference',
  'metric',
  'commitment'
]);
export type ClientMemoryCategory = z.infer<typeof ClientMemoryCategorySchema>;

export const ClientMemorySchema = z.object({
  id: z.string(),
  clientId: z.string(),
  category: ClientMemoryCategorySchema.default('profile'),
  fact: z.string(),
  validFrom: z.string(),
  supersededAt: z.string().nullable().default(null),
  createdAt: z.string()
});
export type ClientMemory = z.infer<typeof ClientMemorySchema>;

export const FollowupJobStatusSchema = z.enum([
  'pending',
  'sent',
  'need_human_wakeup',
  'cancelled',
  'failed'
]);
export type FollowupJobStatus = z.infer<typeof FollowupJobStatusSchema>;

export const FollowupJobSchema = z.object({
  id: z.string(),
  clientId: z.string(),
  clientNickname: z.string().default(''),
  topic: z.string(),
  promptHint: z.string().default(''),
  scheduledAt: z.string(),
  status: FollowupJobStatusSchema.default('pending'),
  sentMessage: z.string().nullable().default(null),
  errorMessage: z.string().nullable().default(null),
  executedAt: z.string().nullable().default(null),
  createdAt: z.string()
});
export type FollowupJob = z.infer<typeof FollowupJobSchema>;

export const CreateFollowupJobInputSchema = z.object({
  clientId: z.string().min(1),
  topic: z.string().trim().min(1).max(200),
  promptHint: z.string().max(1000).default(''),
  scheduledAt: z.string().min(1)
});
export type CreateFollowupJobInput = z.infer<typeof CreateFollowupJobInputSchema>;

export const ActivationCodeSchema = z.object({
  code: z.string(),
  tier: ClientTierSchema.default('personal'),
  durationDays: z.number().int().min(1).max(3650).default(30),
  dailyQuota: z.number().int().min(1).max(5000).default(50),
  allowedScopes: z.array(z.string()).default(['general']),
  maxUses: z.number().int().min(1).max(10000).default(1),
  usedCount: z.number().int().min(0).default(0),
  note: z.string().default(''),
  expiresAt: z.string().nullable().default(null),
  createdAt: z.string()
});
export type ActivationCode = z.infer<typeof ActivationCodeSchema>;

export const CreateActivationCodeInputSchema = z.object({
  code: z.string().trim().min(4).max(32).optional(),
  tier: ClientTierSchema.default('personal'),
  durationDays: z.number().int().min(1).max(3650).default(30),
  dailyQuota: z.number().int().min(1).max(5000).default(50),
  allowedScopes: z.array(z.string().trim().min(1).max(64)).min(1).default(['general']),
  maxUses: z.number().int().min(1).max(10000).default(1),
  note: z.string().max(200).default('')
});
export type CreateActivationCodeInput = z.infer<typeof CreateActivationCodeInputSchema>;
