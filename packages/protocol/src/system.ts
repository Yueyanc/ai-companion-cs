import { z } from 'zod';

export const SemverTagRegex = /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

export const ReleaseSummarySchema = z.object({
  version: z.string(),
  name: z.string(),
  body: z.string().default(''),
  publishedAt: z.string(),
  htmlUrl: z.string(),
  prerelease: z.boolean().default(false)
});
export type ReleaseSummary = z.infer<typeof ReleaseSummarySchema>;

export const BackupSnapshotSchema = z.object({
  filename: z.string(),
  version: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  createdAt: z.string()
});
export type BackupSnapshot = z.infer<typeof BackupSnapshotSchema>;

export const OpsActionKindSchema = z.enum(['upgrade', 'rollback', 'backup']);
export type OpsActionKind = z.infer<typeof OpsActionKindSchema>;

export const OpsActionStatusSchema = z.enum([
  'queued',
  'running',
  'succeeded',
  'rolled_back',
  'failed'
]);
export type OpsActionStatus = z.infer<typeof OpsActionStatusSchema>;

export const OpsActionRecordSchema = z.object({
  id: z.string(),
  action: OpsActionKindSchema,
  fromVersion: z.string(),
  targetVersion: z.string(),
  status: OpsActionStatusSchema,
  message: z.string(),
  backupFile: z.string().nullable().default(null),
  restoreBackupFile: z.string().nullable().default(null),
  requestedAt: z.string(),
  finishedAt: z.string().nullable().default(null)
});
export type OpsActionRecord = z.infer<typeof OpsActionRecordSchema>;

export const VersionInfoSchema = z.object({
  currentVersion: z.string(),
  commitSha: z.string(),
  buildDate: z.string(),
  buildType: z.enum(['release', 'source']),
  githubRepo: z.string(),
  latestVersion: z.string(),
  hasUpdate: z.boolean(),
  latestRelease: ReleaseSummarySchema.nullable(),
  rollbackVersions: z.array(ReleaseSummarySchema),
  cached: z.boolean(),
  warning: z.string().nullable(),
  remoteUpdaterEnabled: z.boolean(),
  backups: z.array(BackupSnapshotSchema),
  pendingAction: OpsActionRecordSchema.nullable(),
  lastActionResult: OpsActionRecordSchema.nullable()
});
export type VersionInfo = z.infer<typeof VersionInfoSchema>;

export const TriggerUpgradeInputSchema = z.object({
  targetVersion: z.string().regex(SemverTagRegex, '版本号格式需为 vX.Y.Z').optional()
});
export type TriggerUpgradeInput = z.infer<typeof TriggerUpgradeInputSchema>;

export const TriggerRollbackInputSchema = z.object({
  targetVersion: z.string().regex(SemverTagRegex, '版本号格式需为 vX.Y.Z'),
  restoreBackupFile: z.string().trim().min(1).max(160).optional()
});
export type TriggerRollbackInput = z.infer<typeof TriggerRollbackInputSchema>;
