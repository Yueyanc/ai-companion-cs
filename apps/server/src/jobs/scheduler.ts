import PgBoss from 'pg-boss';

export interface SchedulerCallbacks {
  runFollowupCheck(): Promise<void>;
  runKnowledgeSync(): Promise<void>;
}

/**
 * Uses `pg-boss` durable PostgreSQL job queue in production (ParadeDB / Postgres),
 * and cleanly falls back to lightweight in-process timers when running on embedded PGlite.
 */
export class CompanionScheduler {
  private boss: PgBoss | null = null;
  private followupTimer: NodeJS.Timeout | null = null;
  private syncTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly databaseUrl: string,
    private readonly driver: 'postgres' | 'pglite',
    private readonly callbacks: SchedulerCallbacks
  ) {}

  async start(): Promise<void> {
    if (this.driver === 'postgres' && this.databaseUrl.startsWith('postgres')) {
      try {
        const boss = new PgBoss(this.databaseUrl);
        await boss.start();
        await boss.createQueue('companion-followup-tick');
        await boss.createQueue('companion-feishu-sync');

        await boss.schedule('companion-followup-tick', '* * * * *');
        await boss.schedule('companion-feishu-sync', '*/15 * * * *');

        await boss.work('companion-followup-tick', async () => {
          await this.callbacks.runFollowupCheck();
        });
        await boss.work('companion-feishu-sync', async () => {
          await this.callbacks.runKnowledgeSync();
        });
        this.boss = boss;
        return;
      } catch {
        // Fall through cleanly to local timers if pg-boss schema setup is unavailable
      }
    }

    this.followupTimer = setInterval(() => {
      void this.callbacks.runFollowupCheck().catch(() => {});
    }, 60_000);

    this.syncTimer = setInterval(() => {
      void this.callbacks.runKnowledgeSync().catch(() => {});
    }, 15 * 60_000);
  }

  async stop(): Promise<void> {
    if (this.followupTimer) {
      clearInterval(this.followupTimer);
      this.followupTimer = null;
    }
    if (this.syncTimer) {
      clearInterval(this.syncTimer);
      this.syncTimer = null;
    }
    if (this.boss) {
      await this.boss.stop();
      this.boss = null;
    }
  }
}
