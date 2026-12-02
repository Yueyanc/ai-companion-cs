import type { MessageAttachment } from '@companion/protocol';

export interface DebouncedMessageItem {
  externalMsgId: string;
  content: string;
  attachments?: MessageAttachment[];
}

export interface DebouncedMessageBatch {
  openKfId: string;
  externalUserId: string;
  messages: DebouncedMessageItem[];
  combinedContent: string;
  attachments: MessageAttachment[];
}

/**
 * Coalesces rapid burst messages from the same WeChat customer (e.g., a screenshot or short
 * screen-recording video followed 1 second later by a text question) into one coherent
 * multimodal Agent turn, preventing robotic spam and saving the WeCom KF 5-message quota.
 */
export class WeComMessageDebouncer {
  private readonly buckets = new Map<
    string,
    {
      openKfId: string;
      externalUserId: string;
      messages: DebouncedMessageItem[];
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

  enqueue(
    openKfId: string,
    externalUserId: string,
    externalMsgId: string,
    content: string,
    attachments: MessageAttachment[] = []
  ): void {
    const key = `${openKfId}:${externalUserId}`;
    const item: DebouncedMessageItem = {
      externalMsgId,
      content,
      attachments: attachments.length > 0 ? attachments : undefined
    };
    const existing = this.buckets.get(key);
    if (existing) {
      clearTimeout(existing.timer);
      existing.messages.push(item);
      existing.timer = setTimeout(() => void this.flush(key), this.delayMs);
      return;
    }

    const timer = setTimeout(() => void this.flush(key), this.delayMs);
    this.buckets.set(key, {
      openKfId,
      externalUserId,
      messages: [item],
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
    const attachments = entry.messages.flatMap(m => m.attachments ?? []).slice(0, 6);
    if (!combinedContent && attachments.length === 0) return;

    await this.onFlush({
      openKfId: entry.openKfId,
      externalUserId: entry.externalUserId,
      messages: entry.messages,
      combinedContent,
      attachments
    });
  }

  stop(): void {
    for (const entry of this.buckets.values()) {
      clearTimeout(entry.timer);
    }
    this.buckets.clear();
  }
}
