export interface DebouncedMessageBatch {
  openKfId: string;
  externalUserId: string;
  messages: Array<{ externalMsgId: string; content: string }>;
  combinedContent: string;
}

/**
 * Coalesces rapid burst messages from the same WeChat customer (e.g., 4 short messages
 * sent within 3 seconds) into one coherent Agent turn, preventing robotic spam and saving
 * the WeCom KF 5-message outbound quota.
 */
export class WeComMessageDebouncer {
  private readonly buckets = new Map<
    string,
    {
      openKfId: string;
      externalUserId: string;
      messages: Array<{ externalMsgId: string; content: string }>;
      timer: NodeJS.Timeout;
    }
  >();

  constructor(
    private delayMs: number,
    private readonly onFlush: (batch: DebouncedMessageBatch) => Promise<void>
  ) {}

  setDelayMs(delayMs: number): void {
    this.delayMs = Math.max(0, Math.min(15_000, Math.floor(delayMs)));
  }

  enqueue(openKfId: string, externalUserId: string, externalMsgId: string, content: string): void {
    const key = `${openKfId}:${externalUserId}`;
    const existing = this.buckets.get(key);
    if (existing) {
      clearTimeout(existing.timer);
      existing.messages.push({ externalMsgId, content });
      existing.timer = setTimeout(() => void this.flush(key), this.delayMs);
      return;
    }

    const timer = setTimeout(() => void this.flush(key), this.delayMs);
    this.buckets.set(key, {
      openKfId,
      externalUserId,
      messages: [{ externalMsgId, content }],
      timer
    });
  }

  private async flush(key: string): Promise<void> {
    const entry = this.buckets.get(key);
    if (!entry) return;
    this.buckets.delete(key);

    const combinedContent = entry.messages
      .map(m => m.content.trim())
      .filter(Boolean)
      .join('\n');
    if (!combinedContent) return;

    await this.onFlush({
      openKfId: entry.openKfId,
      externalUserId: entry.externalUserId,
      messages: entry.messages,
      combinedContent
    });
  }

  stop(): void {
    for (const entry of this.buckets.values()) {
      clearTimeout(entry.timer);
    }
    this.buckets.clear();
  }
}
