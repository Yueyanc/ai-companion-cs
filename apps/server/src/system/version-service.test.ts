import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ReleaseSummary } from '@companion/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { compareSemver, VersionService, type ReleaseFetcher } from './version-service.js';

class StubReleaseFetcher implements ReleaseFetcher {
  constructor(private readonly releases: ReleaseSummary[]) {}
  async listReleases(): Promise<ReleaseSummary[]> {
    return this.releases;
  }
}

describe('VersionService remote upgrade & safe rollback', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
  });

  it('compares SemVer tags accurately including prereleases', () => {
    expect(compareSemver('v1.2.0', 'v1.1.9')).toBeGreaterThan(0);
    expect(compareSemver('v1.0.0', 'v1.0.0-rc.1')).toBeGreaterThan(0);
    expect(compareSemver('v1.0.0', 'v1.0.0')).toBe(0);
  });

  it('computes update + rollback candidates, lists snapshots, and queues upgrade/rollback safely', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'companion-ver-'));
    tempDirs.push(dir);
    mkdirSync(join(dir, 'ops'), { recursive: true });
    mkdirSync(join(dir, 'backups'), { recursive: true });
    writeFileSync(join(dir, 'ops', 'updater.ready'), 'ready\n', 'utf8');
    writeFileSync(join(dir, 'backups', 'companion-v1.0.0-20261201.sql.gz'), 'gz-bytes', 'utf8');

    const fetcher = new StubReleaseFetcher([
      {
        version: 'v1.2.0',
        name: 'v1.2.0',
        body: 'New features',
        publishedAt: '2026-12-03T00:00:00Z',
        htmlUrl: 'https://github.com/Yueyanc/ai-companion-cs/releases/tag/v1.2.0',
        prerelease: false
      },
      {
        version: 'v1.1.0',
        name: 'v1.1.0',
        body: 'Current',
        publishedAt: '2026-12-02T00:00:00Z',
        htmlUrl: 'https://github.com/Yueyanc/ai-companion-cs/releases/tag/v1.1.0',
        prerelease: false
      },
      {
        version: 'v1.0.0',
        name: 'v1.0.0',
        body: 'Initial',
        publishedAt: '2026-12-01T00:00:00Z',
        htmlUrl: 'https://github.com/Yueyanc/ai-companion-cs/releases/tag/v1.0.0',
        prerelease: false
      }
    ]);

    const service = new VersionService(
      {
        version: 'v1.1.0',
        commitSha: 'abc1234',
        buildDate: '2026-12-02T00:00:00Z',
        buildType: 'release',
        githubRepo: 'Yueyanc/ai-companion-cs',
        opsDataDir: dir
      },
      fetcher
    );

    const info = await service.getVersionInfo(true);
    expect(info.hasUpdate).toBe(true);
    expect(info.latestVersion).toBe('v1.2.0');
    expect(info.rollbackVersions.map(r => r.version)).toEqual(['v1.0.0']);
    expect(info.remoteUpdaterEnabled).toBe(true);
    expect(info.backups).toHaveLength(1);
    expect(info.backups[0]?.filename).toBe('companion-v1.0.0-20261201.sql.gz');

    // Queue upgrade writes pending-action.json
    const upgradeAction = await service.queueUpgrade('v1.2.0');
    expect(upgradeAction.action).toBe('upgrade');
    expect(upgradeAction.targetVersion).toBe('v1.2.0');

    const queuedJson = JSON.parse(readFileSync(join(dir, 'ops', 'pending-action.json'), 'utf8'));
    expect(queuedJson.id).toBe(upgradeAction.id);

    // Concurrent action rejected
    await expect(service.queueRollback({ targetVersion: 'v1.0.0' })).rejects.toThrow('已有进行中');

    // Clear queue & verify invalid rollback version rejected
    rmSync(join(dir, 'ops', 'pending-action.json'));
    await expect(service.queueRollback({ targetVersion: 'v9.9.9' })).rejects.toThrow('安全回退候选');

    const rollbackAction = await service.queueRollback({
      targetVersion: 'v1.0.0',
      restoreBackupFile: 'companion-v1.0.0-20261201.sql.gz'
    });
    expect(rollbackAction.action).toBe('rollback');
    expect(rollbackAction.restoreBackupFile).toBe('companion-v1.0.0-20261201.sql.gz');
  });
});
