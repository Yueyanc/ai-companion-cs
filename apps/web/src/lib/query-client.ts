import { QueryClient } from '@tanstack/react-query';
import type { ConversationMode, QaStatus } from '@companion/protocol';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      gcTime: 5 * 60_000,
      retry: 1,
      refetchOnWindowFocus: true
    }
  }
});

export const queryKeys = {
  auth: ['auth'] as const,
  adminUsers: ['admin', 'users'] as const,
  overview: ['overview'] as const,
  settings: ['settings'] as const,
  systemVersion: ['system', 'version'] as const,
  folders: ['knowledge', 'folders'] as const,
  tags: ['knowledge', 'tags'] as const,
  docs: ['knowledge', 'docs'] as const,
  doc: (id: string) => ['knowledge', 'doc', id] as const,
  sources: ['knowledge', 'sources'] as const,
  feishuAuth: ['feishu', 'auth'] as const,
  feishuBulkSync: ['feishu', 'bulkSync'] as const,
  feishuDiscoverDocs: ['feishu', 'discoverDocs'] as const,
  docReclassify: ['knowledge', 'docReclassify'] as const,
  conversations: (mode?: ConversationMode | 'all') => ['conversations', mode ?? 'all'] as const,
  conversation: (id: string) => ['conversation', id] as const,
  qa: (status?: QaStatus) => ['qa', status ?? 'all'] as const,
  qaAutopilot: ['qa', 'autopilot'] as const,
  qaEvents: ['qa', 'events'] as const,
  qaBackfillStatus: ['qa', 'backfillStatus'] as const,
  feishuChats: (q = '') => ['feishu', 'chats', q] as const,
  clients: ['clients'] as const,
  client: (id: string) => ['client', id] as const,
  simulatorTesters: ['simulator', 'testers'] as const,
  simulatorTester: (id: string) => ['simulator', 'tester', id] as const,
  activationCodes: ['activationCodes'] as const
};
