import { z } from 'zod';

export const BackgroundTaskKindSchema = z.enum([
  'qa_ingest',
  'feishu_doc_sync',
  'doc_reclassify',
  'feishu_chat_backfill',
  'feishu_chat_sync',
  'docs_reembed',
  'doc_manual_ingest'
]);
export type BackgroundTaskKind = z.infer<typeof BackgroundTaskKindSchema>;

export const BackgroundTaskStatusSchema = z.enum([
  'queued',
  'running',
  'completed',
  'failed',
  'cancelled'
]);
export type BackgroundTaskStatus = z.infer<typeof BackgroundTaskStatusSchema>;

export const BackgroundTaskLogLevelSchema = z.enum(['debug', 'info', 'warn', 'error']);
export type BackgroundTaskLogLevel = z.infer<typeof BackgroundTaskLogLevelSchema>;

export const BackgroundTaskLogEntrySchema = z.object({
  seq: z.number().int().nonnegative(),
  ts: z.string(),
  level: BackgroundTaskLogLevelSchema,
  stage: z.string().default('system'),
  message: z.string(),
  detail: z.string().nullable().optional()
});
export type BackgroundTaskLogEntry = z.infer<typeof BackgroundTaskLogEntrySchema>;

export const BackgroundTaskMetaValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null()
]);

export const BackgroundTaskSummarySchema = z.object({
  id: z.string(),
  kind: BackgroundTaskKindSchema,
  title: z.string(),
  status: BackgroundTaskStatusSchema,
  stage: z.string(),
  currentStep: z.string(),
  progress: z.number().min(-1).max(100),
  completedItems: z.number().int().nonnegative(),
  totalItems: z.number().int().nonnegative(),
  startedAt: z.string(),
  updatedAt: z.string(),
  finishedAt: z.string().nullable(),
  durationMs: z.number().int().nonnegative(),
  summary: z.string(),
  error: z.string().nullable(),
  warnCount: z.number().int().nonnegative(),
  errorCount: z.number().int().nonnegative(),
  cancellable: z.boolean(),
  retryable: z.boolean().default(false),
  retryLabel: z.string().nullable().default(null),
  failedItemsCount: z.number().int().nonnegative().default(0),
  parentTaskId: z.string().nullable().default(null),
  logCount: z.number().int().nonnegative(),
  meta: z.record(z.string(), BackgroundTaskMetaValueSchema).default({})
});
export type BackgroundTaskSummary = z.infer<typeof BackgroundTaskSummarySchema>;

export const BackgroundTaskDetailSchema = BackgroundTaskSummarySchema.extend({
  logs: z.array(BackgroundTaskLogEntrySchema),
  result: z.unknown().optional()
});
export type BackgroundTaskDetail = z.infer<typeof BackgroundTaskDetailSchema>;

export const BackgroundTaskListResponseSchema = z.object({
  tasks: z.array(BackgroundTaskSummarySchema),
  runningCount: z.number().int().nonnegative(),
  failedCount: z.number().int().nonnegative()
});
export type BackgroundTaskListResponse = z.infer<typeof BackgroundTaskListResponseSchema>;
