import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import {
  OpsActionRecordSchema,
  SemverTagRegex,
  type BackupSnapshot,
  type OpsActionRecord,
  type ReleaseSummary,
  type VersionInfo
} from '@companion/protocol';

export interface BuildMetadata {
  version: string;
  commitSha: string;
  buildDate: string;
  buildType: 'release' | 'source';
  githubRepo: string;
  opsDataDir: string | null;
}

export interface ReleaseFetcher {
  listReleases(repo: string): Promise<ReleaseSummary[]>;
}

interface GitHubReleaseApiItem {
  tag_name?: string;
  name?: string;
  body?: string;
  published_at?: string;
  html_url?: string;
  draft?: boolean;
  prerelease?: boolean;
}

const RELEASE_CACHE_TTL_MS = 20 * 60 * 1000;
const MAX_ROLLBACK_CANDIDATES = 5;
const SAFE_BACKUP_NAME_RE = /^[a-zA-Z0-9._-]+\.(?:sql\.gz|sql|tar\.gz|db)$/;

export function parseSemver(
  tag: string
): { major: number; minor: number; patch: number; pre: string } | null {
  const cleaned = tag.trim().replace(/^v/, '');
  const match = cleaned.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    pre: match[4] ?? ''
  };
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return a.localeCompare(b);
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;
  if (!pa.pre && pb.pre) return 1;
  if (pa.pre && !pb.pre) return -1;
  return pa.pre.localeCompare(pb.pre);
}

export class GitHubReleaseFetcher implements ReleaseFetcher {
  async listReleases(repo: string): Promise<ReleaseSummary[]> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const res = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=20`, {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'ai-companion-cs-updater'
        },
        signal: controller.signal
      });
      if (!res.ok) {
        throw new Error(`GitHub Releases API 返回 HTTP ${res.status}`);
      }
      const items = (await res.json()) as GitHubReleaseApiItem[];
      return items
        .filter(item => !item.draft && item.tag_name && SemverTagRegex.test(item.tag_name))
        .map(item => ({
          version: item.tag_name!,
          name: item.name || item.tag_name!,
          body: item.body ?? '',
          publishedAt: item.published_at ?? '',
          htmlUrl: item.html_url ?? '',
          prerelease: Boolean(item.prerelease)
        }));
    } finally {
      clearTimeout(timer);
    }
  }
}

export class VersionService {
  private cache: { releases: ReleaseSummary[]; fetchedAtMs: number } | null = null;
  private readonly backupsDir: string | null;
  private readonly opsDir: string | null;

  constructor(
    private readonly build: BuildMetadata,
    private readonly fetcher: ReleaseFetcher = new GitHubReleaseFetcher()
  ) {
    this.backupsDir = build.opsDataDir ? join(build.opsDataDir, 'backups') : null;
    this.opsDir = build.opsDataDir ? join(build.opsDataDir, 'ops') : null;
  }

  getBuildMetadata(): BuildMetadata {
    return this.build;
  }

  private readJsonRecord(filePath: string): OpsActionRecord | null {
    if (!existsSync(filePath)) return null;
    try {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
      const result = OpsActionRecordSchema.safeParse(parsed);
      return result.success ? result.data : null;
    } catch {
      return null;
    }
  }

  private writeAtomicJson(filePath: string, payload: unknown): void {
    mkdirSync(dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.${process.pid}.tmp`;
    writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
    renameSync(tmpPath, filePath);
  }

  isRemoteUpdaterEnabled(): boolean {
    if (!this.opsDir) return false;
    return existsSync(join(this.opsDir, 'updater.ready'));
  }

  listBackups(): BackupSnapshot[] {
    if (!this.backupsDir || !existsSync(this.backupsDir)) return [];
    const snapshots: BackupSnapshot[] = [];
    for (const entry of readdirSync(this.backupsDir)) {
      if (!SAFE_BACKUP_NAME_RE.test(entry)) continue;
      const fullPath = join(this.backupsDir, entry);
      try {
        const st = statSync(fullPath);
        if (!st.isFile()) continue;
        const verMatch = entry.match(/(v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/);
        snapshots.push({
          filename: entry,
          version: verMatch?.[1] ?? 'unknown',
          sizeBytes: st.size,
          createdAt: st.mtime.toISOString()
        });
      } catch {
        // Ignore unreadable entries
      }
    }
    return snapshots.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 20);
  }

  private getPendingAction(): OpsActionRecord | null {
    if (!this.opsDir) return null;
    return this.readJsonRecord(join(this.opsDir, 'pending-action.json'));
  }

  private getLastActionResult(): OpsActionRecord | null {
    if (!this.opsDir) return null;
    return this.readJsonRecord(join(this.opsDir, 'last-result.json'));
  }

  async getVersionInfo(force = false): Promise<VersionInfo> {
    let releases: ReleaseSummary[] = [];
    let cached = false;
    let warning: string | null = null;

    const now = Date.now();
    if (!force && this.cache && now - this.cache.fetchedAtMs < RELEASE_CACHE_TTL_MS) {
      releases = this.cache.releases;
      cached = true;
    } else {
      try {
        releases = await this.fetcher.listReleases(this.build.githubRepo);
        this.cache = { releases, fetchedAtMs: now };
      } catch (err) {
        if (this.cache) {
          releases = this.cache.releases;
          cached = true;
        }
        warning = err instanceof Error ? err.message : '检查 GitHub 新版本失败';
      }
    }

    const sorted = [...releases].sort((a, b) => compareSemver(b.version, a.version));
    const stable = sorted.filter(r => !r.prerelease);
    const latestRelease = stable[0] ?? sorted[0] ?? null;
    const latestVersion = latestRelease?.version ?? this.build.version;

    const hasValidCurrent = parseSemver(this.build.version) !== null;
    const hasUpdate = Boolean(
      latestRelease && hasValidCurrent && compareSemver(latestRelease.version, this.build.version) > 0
    );

    const rollbackPool = stable.length > 0 ? stable : sorted;
    const rollbackVersions = rollbackPool
      .filter(r =>
        hasValidCurrent ? compareSemver(r.version, this.build.version) < 0 : r.version !== this.build.version
      )
      .slice(0, MAX_ROLLBACK_CANDIDATES);

    return {
      currentVersion: this.build.version,
      commitSha: this.build.commitSha,
      buildDate: this.build.buildDate,
      buildType: this.build.buildType,
      githubRepo: this.build.githubRepo,
      latestVersion,
      hasUpdate,
      latestRelease,
      rollbackVersions,
      cached,
      warning,
      remoteUpdaterEnabled: this.isRemoteUpdaterEnabled(),
      backups: this.listBackups(),
      pendingAction: this.getPendingAction(),
      lastActionResult: this.getLastActionResult()
    };
  }

  private assertCanQueue(): string {
    if (!this.opsDir || !this.isRemoteUpdaterEnabled()) {
      throw new Error(
        '当前环境未启用宿主机自动更新器，请在服务器执行 sudo ./companion-ctl.sh install-systemd 开启一键远程升级'
      );
    }
    const existingPending = this.getPendingAction();
    if (
      existingPending &&
      (existingPending.status === 'queued' || existingPending.status === 'running')
    ) {
      throw new Error(`已有进行中的运维任务（${existingPending.targetVersion}），请稍候完成`);
    }
    return this.opsDir;
  }

  async queueBackup(): Promise<OpsActionRecord> {
    const opsDir = this.assertCanQueue();
    const record: OpsActionRecord = {
      id: `ops_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      action: 'backup',
      fromVersion: this.build.version,
      targetVersion: this.build.version,
      status: 'queued',
      message: '已下发数据库备份任务，宿主机正在生成一致性快照…',
      backupFile: null,
      restoreBackupFile: null,
      requestedAt: new Date().toISOString(),
      finishedAt: null
    };
    this.writeAtomicJson(join(opsDir, 'pending-action.json'), record);
    return record;
  }

  async queueUpgrade(targetVersion?: string): Promise<OpsActionRecord> {
    const opsDir = this.assertCanQueue();
    const info = await this.getVersionInfo(true);
    const resolvedTarget = targetVersion ?? info.latestRelease?.version;

    if (!resolvedTarget || !SemverTagRegex.test(resolvedTarget)) {
      throw new Error('未检测到可升级的官方发布版本');
    }

    const available =
      this.cache?.releases.some(r => r.version === resolvedTarget) ??
      info.latestRelease?.version === resolvedTarget;
    if (!available) {
      throw new Error(`目标版本 ${resolvedTarget} 未在 GitHub Releases 中发布`);
    }

    if (
      parseSemver(this.build.version) &&
      compareSemver(resolvedTarget, this.build.version) <= 0
    ) {
      throw new Error(`当前已是 ${this.build.version}，无需升级至 ${resolvedTarget}`);
    }

    const record: OpsActionRecord = {
      id: `ops_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      action: 'upgrade',
      fromVersion: this.build.version,
      targetVersion: resolvedTarget,
      status: 'queued',
      message: `正在触发升级至 ${resolvedTarget}（宿主机将先自动备份数据库，失败自动回滚）…`,
      backupFile: null,
      restoreBackupFile: null,
      requestedAt: new Date().toISOString(),
      finishedAt: null
    };

    this.writeAtomicJson(join(opsDir, 'pending-action.json'), record);
    return record;
  }

  async queueRollback(params: {
    targetVersion: string;
    restoreBackupFile?: string;
  }): Promise<OpsActionRecord> {
    const opsDir = this.assertCanQueue();
    const info = await this.getVersionInfo(true);
    const allowed = info.rollbackVersions.some(r => r.version === params.targetVersion);
    if (!allowed) {
      throw new Error(`版本 ${params.targetVersion} 不在允许的安全回退候选列表中`);
    }

    let safeRestoreFile: string | null = null;
    if (params.restoreBackupFile) {
      const cleanName = basename(params.restoreBackupFile);
      if (
        !SAFE_BACKUP_NAME_RE.test(cleanName) ||
        !this.backupsDir ||
        !existsSync(join(this.backupsDir, cleanName))
      ) {
        throw new Error(`指定的数据库快照不存在：${params.restoreBackupFile}`);
      }
      safeRestoreFile = cleanName;
    }

    const record: OpsActionRecord = {
      id: `ops_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      action: 'rollback',
      fromVersion: this.build.version,
      targetVersion: params.targetVersion,
      status: 'queued',
      message: safeRestoreFile
        ? `正在安全回退至 ${params.targetVersion} 并恢复快照 ${safeRestoreFile}…`
        : `正在安全回退至 ${params.targetVersion}（宿主机将先保留当前数据库快照）…`,
      backupFile: null,
      restoreBackupFile: safeRestoreFile,
      requestedAt: new Date().toISOString(),
      finishedAt: null
    };

    this.writeAtomicJson(join(opsDir, 'pending-action.json'), record);
    return record;
  }
}
