import type {
  FeishuMode,
  ReembedDocsResult,
  RuntimeSettingsView,
  SettingsTestKind,
  SettingsTestResult,
  UpdateRuntimeSettingsInput
} from '@companion/protocol';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BellRing,
  Bot,
  Check,
  Copy,
  GitBranch,
  Loader2,
  MessageSquareCode,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  Wand2
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { companionApi } from '../../api/client';
import { Button } from '../../components/ui/button';
import { Skeleton } from '../../components/ui/skeleton';
import { HelpTip } from '../../components/ui/tooltip';
import { queryKeys } from '../../lib/query-client';
import { cn, formatShortDate } from '../../lib/utils';
import {
  SETTING_INPUT_CLASS,
  SETTING_SELECT_CLASS,
  SecretFieldRow,
  SettingDisclosure,
  SettingGroup,
  SettingRow,
  SettingsPaneHeader,
  StatusPill,
  TestResultBanner,
  type SecretDraft
} from './SettingsPrimitives';
import { VersionManagementCard } from './VersionManagementCard';

type SettingsTabId = 'llm' | 'retrieval' | 'agent' | 'feishu' | 'wecom' | 'version';

const VALID_TABS = new Set<SettingsTabId>([
  'llm',
  'retrieval',
  'agent',
  'feishu',
  'wecom',
  'version'
]);

interface SettingsFormDraft {
  llm: { baseUrl: string; model: string; apiKey: SecretDraft };
  embedding: { baseUrl: string; model: string; apiKey: SecretDraft };
  rerank: { baseUrl: string; model: string; apiKey: SecretDraft };
  feishu: {
    mode: FeishuMode;
    larkCliProfile: string;
    appId: string;
    appSecret: SecretDraft;
    alertChatId: string;
  };
  wecom: {
    corpId: string;
    kfSecret: SecretDraft;
    token: SecretDraft;
    encodingAesKey: SecretDraft;
    defaultOpenKfId: string;
    defaultServicerUserId: string;
    debounceMs: number;
  };
  agent: {
    brandName: string;
    customSystemPrompt: string;
    extraHandoffKeywords: string;
  };
}

const LLM_PRESETS = [
  { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  {
    id: 'qwen',
    label: '通义千问',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-plus'
  },
  {
    id: 'siliconflow',
    label: '硅基流动',
    baseUrl: 'https://api.siliconflow.cn/v1',
    model: 'deepseek-ai/DeepSeek-V3'
  },
  {
    id: 'doubao',
    label: '火山方舟 · 豆包',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    model: 'doubao-1-5-pro-32k-250115'
  },
  { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' }
] as const;

const RETRIEVAL_PRESETS = [
  {
    id: 'bailian-qwen3.7',
    label: '阿里云百炼 Qwen3.7（纯文本 · 128K）',
    embeddingBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    embeddingModel: 'qwen3.7-text-embedding-flash',
    rerankBaseUrl: 'https://dashscope.aliyuncs.com/compatible-api/v1/reranks',
    rerankModel: 'qwen3.7-text-rerank'
  },
  {
    id: 'bailian-qwen3-vl',
    label: '阿里云百炼 Qwen3-VL（多模态）',
    embeddingBaseUrl: 'https://dashscope.aliyuncs.com/api/v1',
    embeddingModel: 'qwen3-vl-embedding',
    rerankBaseUrl: 'https://dashscope.aliyuncs.com/api/v1',
    rerankModel: 'qwen3-vl-rerank'
  },
  {
    id: 'sf-qwen3-4b',
    label: '硅基流动 Qwen3-4B（均衡极速）',
    embeddingBaseUrl: 'https://api.siliconflow.cn/v1',
    embeddingModel: 'Qwen/Qwen3-Embedding-4B',
    rerankBaseUrl: 'https://api.siliconflow.cn/v1',
    rerankModel: 'Qwen/Qwen3-Reranker-4B'
  },
  {
    id: 'sf-qwen3-8b',
    label: '硅基流动 Qwen3-8B（顶配精度）',
    embeddingBaseUrl: 'https://api.siliconflow.cn/v1',
    embeddingModel: 'Qwen/Qwen3-Embedding-8B',
    rerankBaseUrl: 'https://api.siliconflow.cn/v1',
    rerankModel: 'Qwen/Qwen3-Reranker-8B'
  },
  {
    id: 'jina-v4',
    label: 'Jina AI（多模态 + 精排 v3）',
    embeddingBaseUrl: 'https://api.jina.ai/v1',
    embeddingModel: 'jina-embeddings-v4',
    rerankBaseUrl: 'https://api.jina.ai/v1',
    rerankModel: 'jina-reranker-v3'
  }
] as const;

function adaptPresetUrl(presetUrl: string, currentUrl: string): string {
  if (!presetUrl.includes('dashscope.aliyuncs.com')) return presetUrl;
  const customMaas = currentUrl.match(/^(https:\/\/[^/]+\.maas\.aliyuncs\.com)/i)?.[1];
  if (!customMaas) return presetUrl;
  return presetUrl.replace(/^https:\/\/dashscope\.aliyuncs\.com/i, customMaas);
}

const FEISHU_MODES: Array<{ value: FeishuMode; label: string; desc: string }> = [
  { value: 'auto', label: '自动', desc: '优先 OpenAPI，未配置时自动降级本机 lark-cli' },
  { value: 'openapi', label: 'OpenAPI', desc: '仅使用下方 App ID / App Secret 与网页扫码授权' },
  { value: 'lark-cli', label: 'lark-cli', desc: '复用服务器本机 CLI 授权，适合单机快速同步' },
  { value: 'disabled', label: '禁用', desc: '关闭飞书文档同步与群告警推送' }
];

function buildDraftFromServer(s: RuntimeSettingsView): SettingsFormDraft {
  return {
    llm: { baseUrl: s.llm.baseUrl, model: s.llm.model, apiKey: undefined },
    embedding: { baseUrl: s.embedding.baseUrl, model: s.embedding.model, apiKey: undefined },
    rerank: { baseUrl: s.rerank.baseUrl, model: s.rerank.model, apiKey: undefined },
    feishu: {
      mode: s.feishu.mode,
      larkCliProfile: s.feishu.larkCliProfile,
      appId: s.feishu.appId,
      appSecret: undefined,
      alertChatId: s.feishu.alertChatId
    },
    wecom: {
      corpId: s.wecom.corpId,
      kfSecret: undefined,
      token: undefined,
      encodingAesKey: undefined,
      defaultOpenKfId: s.wecom.defaultOpenKfId,
      defaultServicerUserId: s.wecom.defaultServicerUserId,
      debounceMs: s.wecom.debounceMs
    },
    agent: {
      brandName: s.agent.brandName,
      customSystemPrompt: s.agent.customSystemPrompt,
      extraHandoffKeywords: s.agent.extraHandoffKeywords
    }
  };
}

function buildUpdatePayload(draft: SettingsFormDraft): UpdateRuntimeSettingsInput {
  return {
    llm: {
      baseUrl: draft.llm.baseUrl,
      model: draft.llm.model,
      ...(draft.llm.apiKey !== undefined ? { apiKey: draft.llm.apiKey } : {})
    },
    embedding: {
      baseUrl: draft.embedding.baseUrl,
      model: draft.embedding.model,
      ...(draft.embedding.apiKey !== undefined ? { apiKey: draft.embedding.apiKey } : {})
    },
    rerank: {
      baseUrl: draft.rerank.baseUrl,
      model: draft.rerank.model,
      ...(draft.rerank.apiKey !== undefined ? { apiKey: draft.rerank.apiKey } : {})
    },
    feishu: {
      mode: draft.feishu.mode,
      larkCliProfile: draft.feishu.larkCliProfile,
      appId: draft.feishu.appId,
      alertChatId: draft.feishu.alertChatId,
      ...(draft.feishu.appSecret !== undefined ? { appSecret: draft.feishu.appSecret } : {})
    },
    wecom: {
      corpId: draft.wecom.corpId,
      defaultOpenKfId: draft.wecom.defaultOpenKfId,
      defaultServicerUserId: draft.wecom.defaultServicerUserId,
      debounceMs: draft.wecom.debounceMs,
      ...(draft.wecom.kfSecret !== undefined ? { kfSecret: draft.wecom.kfSecret } : {}),
      ...(draft.wecom.token !== undefined ? { token: draft.wecom.token } : {}),
      ...(draft.wecom.encodingAesKey !== undefined
        ? { encodingAesKey: draft.wecom.encodingAesKey }
        : {})
    },
    agent: {
      brandName: draft.agent.brandName,
      customSystemPrompt: draft.agent.customSystemPrompt,
      extraHandoffKeywords: draft.agent.extraHandoffKeywords
    }
  };
}

export function SettingsView() {
  const qc = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();

  const tabParam = searchParams.get('tab') as SettingsTabId | null;
  const activeTab: SettingsTabId = tabParam && VALID_TABS.has(tabParam) ? tabParam : 'llm';

  const setActiveTab = useCallback(
    (tab: SettingsTabId) => {
      setSearchParams(
        prev => {
          const next = new URLSearchParams(prev);
          if (tab === 'llm') {
            next.delete('tab');
          } else {
            next.set('tab', tab);
          }
          return next;
        },
        { replace: true }
      );
    },
    [setSearchParams]
  );

  const { data: settings, isLoading } = useQuery({
    queryKey: queryKeys.settings,
    queryFn: () => companionApi.getSettings()
  });

  const { data: versionInfo } = useQuery({
    queryKey: queryKeys.systemVersion,
    queryFn: () => companionApi.getSystemVersion(false),
    staleTime: 10 * 60_000,
    retry: false
  });

  const [draft, setDraft] = useState<SettingsFormDraft | null>(null);
  const [testResults, setTestResults] = useState<Partial<Record<SettingsTestKind, SettingsTestResult>>>(
    {}
  );
  const [testingKind, setTestingKind] = useState<SettingsTestKind | null>(null);
  const [reembedResult, setReembedResult] = useState<ReembedDocsResult | null>(null);
  const [copiedWebhook, setCopiedWebhook] = useState(false);
  const [rerankOpen, setRerankOpen] = useState(false);

  useEffect(() => {
    if (settings && !draft) {
      setDraft(buildDraftFromServer(settings));
    }
  }, [settings, draft]);

  const dirtyTabs = useMemo(() => {
    const dirty = new Set<SettingsTabId>();
    if (!settings || !draft) return dirty;

    if (
      draft.llm.baseUrl !== settings.llm.baseUrl ||
      draft.llm.model !== settings.llm.model ||
      draft.llm.apiKey !== undefined
    ) {
      dirty.add('llm');
    }
    if (
      draft.embedding.baseUrl !== settings.embedding.baseUrl ||
      draft.embedding.model !== settings.embedding.model ||
      draft.embedding.apiKey !== undefined ||
      draft.rerank.baseUrl !== settings.rerank.baseUrl ||
      draft.rerank.model !== settings.rerank.model ||
      draft.rerank.apiKey !== undefined
    ) {
      dirty.add('retrieval');
    }
    if (
      draft.agent.brandName !== settings.agent.brandName ||
      draft.agent.customSystemPrompt !== settings.agent.customSystemPrompt ||
      draft.agent.extraHandoffKeywords !== settings.agent.extraHandoffKeywords
    ) {
      dirty.add('agent');
    }
    if (
      draft.feishu.mode !== settings.feishu.mode ||
      draft.feishu.larkCliProfile !== settings.feishu.larkCliProfile ||
      draft.feishu.appId !== settings.feishu.appId ||
      draft.feishu.appSecret !== undefined ||
      draft.feishu.alertChatId !== settings.feishu.alertChatId
    ) {
      dirty.add('feishu');
    }
    if (
      draft.wecom.corpId !== settings.wecom.corpId ||
      draft.wecom.kfSecret !== undefined ||
      draft.wecom.token !== undefined ||
      draft.wecom.encodingAesKey !== undefined ||
      draft.wecom.defaultOpenKfId !== settings.wecom.defaultOpenKfId ||
      draft.wecom.defaultServicerUserId !== settings.wecom.defaultServicerUserId ||
      draft.wecom.debounceMs !== settings.wecom.debounceMs
    ) {
      dirty.add('wecom');
    }
    return dirty;
  }, [settings, draft]);

  const isDirty = dirtyTabs.size > 0;

  const saveMutation = useMutation({
    mutationFn: (payload: UpdateRuntimeSettingsInput) => companionApi.updateSettings(payload),
    onSuccess: updated => {
      qc.setQueryData(queryKeys.settings, updated);
      setDraft(buildDraftFromServer(updated));
      void qc.invalidateQueries({ queryKey: queryKeys.overview });
      void qc.invalidateQueries({ queryKey: queryKeys.feishuAuth });
      toast.success('配置已保存并热生效');
    },
    onError: err => {
      toast.error(err instanceof Error ? err.message : '保存设置失败');
    }
  });

  const reembedMutation = useMutation({
    mutationFn: async () => {
      if (isDirty && draft) {
        await saveMutation.mutateAsync(buildUpdatePayload(draft));
      }
      return companionApi.reembedAllDocs();
    },
    onSuccess: result => {
      setReembedResult(result);
      void qc.invalidateQueries({ queryKey: queryKeys.overview });
      toast.success(
        `向量重建完成：${result.reindexedDocs} 篇文档（${result.totalChunks} 切片）、${result.reindexedQa} 条 Q&A`
      );
    },
    onError: err => {
      toast.error(err instanceof Error ? err.message : '向量索引重建失败');
    }
  });

  const handleSave = useCallback(async () => {
    if (!draft) return;
    await saveMutation.mutateAsync(buildUpdatePayload(draft));
  }, [draft, saveMutation]);

  // Cmd/Ctrl + S shortcut when dirty
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's' && isDirty) {
        e.preventDefault();
        if (!saveMutation.isPending) {
          void handleSave();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isDirty, saveMutation.isPending, handleSave]);

  async function handleTest(kind: SettingsTestKind) {
    if (!draft) return;
    if (kind === 'rerank') {
      setRerankOpen(true);
    }
    setTestingKind(kind);
    try {
      if (isDirty) {
        await saveMutation.mutateAsync(buildUpdatePayload(draft));
      }
      const res = await companionApi.testSetting(kind);
      setTestResults(prev => ({ ...prev, [kind]: res }));
      if (res.ok) {
        toast.success(`${res.message}（${res.latencyMs}ms）`);
      } else {
        toast.error(res.message);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '连通性检测失败';
      setTestResults(prev => ({ ...prev, [kind]: { ok: false, latencyMs: 0, message: msg } }));
      toast.error(msg);
    } finally {
      setTestingKind(null);
    }
  }

  function handleReset() {
    if (!settings) return;
    setDraft(buildDraftFromServer(settings));
    toast.info('已放弃未保存的更改');
  }

  const webhookUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/webhooks/wecom/kf`
      : '/webhooks/wecom/kf';

  async function copyWebhookUrl() {
    try {
      await navigator.clipboard.writeText(webhookUrl);
      setCopiedWebhook(true);
      toast.success('已复制回调 URL');
      setTimeout(() => setCopiedWebhook(false), 1800);
    } catch {
      toast.error('复制失败，请手动选中复制');
    }
  }

  if (isLoading || !settings || !draft) {
    return (
      <div className="mx-auto max-w-[1040px]">
        <div className="flex flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)] md:min-h-[560px] md:flex-row">
          <div className="border-b border-[var(--border-subtle)] p-3 md:w-[212px] md:border-b-0 md:border-r space-y-2">
            <Skeleton className="h-8 w-full rounded-lg" />
            <Skeleton className="h-8 w-full rounded-lg" />
            <Skeleton className="h-8 w-full rounded-lg" />
            <Skeleton className="h-8 w-full rounded-lg" />
          </div>
          <div className="flex-1 p-6 space-y-4">
            <Skeleton className="h-7 w-40 rounded-lg" />
            <Skeleton className="h-11 w-full rounded-lg" />
            <Skeleton className="h-11 w-full rounded-lg" />
            <Skeleton className="h-11 w-full rounded-lg" />
          </div>
        </div>
      </div>
    );
  }

  const navGroups: Array<{
    title: string;
    items: Array<{
      id: SettingsTabId;
      label: string;
      icon: React.ComponentType<{ className?: string }>;
      dot?: 'dirty' | 'pending' | 'update';
    }>;
  }> = [
    {
      title: 'AI 引擎',
      items: [
        {
          id: 'llm',
          label: '大模型',
          icon: Sparkles,
          dot: dirtyTabs.has('llm')
            ? 'dirty'
            : !settings.llm.apiKey.configured
              ? 'pending'
              : undefined
        },
        {
          id: 'retrieval',
          label: '检索与向量',
          icon: Search,
          dot: dirtyTabs.has('retrieval') ? 'dirty' : undefined
        },
        {
          id: 'agent',
          label: 'AI 人设',
          icon: Bot,
          dot: dirtyTabs.has('agent') ? 'dirty' : undefined
        }
      ]
    },
    {
      title: '通道接入',
      items: [
        {
          id: 'feishu',
          label: '飞书',
          icon: BellRing,
          dot: dirtyTabs.has('feishu') ? 'dirty' : undefined
        },
        {
          id: 'wecom',
          label: '微信客服',
          icon: MessageSquareCode,
          dot: dirtyTabs.has('wecom') ? 'dirty' : undefined
        }
      ]
    },
    {
      title: '系统',
      items: [
        {
          id: 'version',
          label: '版本与更新',
          icon: GitBranch,
          dot: versionInfo?.hasUpdate ? 'update' : undefined
        }
      ]
    }
  ];

  const flatNavItems = navGroups.flatMap(g => g.items);

  const matchedLlmPresetId =
    LLM_PRESETS.find(p => p.baseUrl === draft.llm.baseUrl && p.model === draft.llm.model)?.id ?? '';

  const matchedRetrievalPresetId =
    RETRIEVAL_PRESETS.find(
      p => p.embeddingModel === draft.embedding.model && p.rerankModel === draft.rerank.model
    )?.id ?? '';

  const activeFeishuModeMeta =
    FEISHU_MODES.find(m => m.value === draft.feishu.mode) ?? FEISHU_MODES[0]!;

  return (
    <div className="mx-auto max-w-[1040px] pb-6">
      {/* Folo-inspired Split-Pane Settings Container */}
      <div className="flex flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)] shadow-[var(--shadow-xs)] md:min-h-[calc(100vh-6.25rem)] md:flex-row">
        {/* Mobile Horizontal Tab Bar */}
        <nav
          aria-label="设置分类"
          className="flex gap-1 overflow-x-auto border-b border-[var(--border-subtle)] bg-[var(--surface-sidebar)]/60 p-2 md:hidden"
        >
          {flatNavItems.map(item => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={cn(
                  'pressable inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12.5px] font-medium transition-colors',
                  active
                    ? 'bg-[var(--surface-card)] text-[var(--text-primary)] shadow-[var(--shadow-xs)] ring-1 ring-[var(--border-subtle)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]'
                )}
              >
                <Icon
                  className={cn(
                    'h-3.5 w-3.5 shrink-0',
                    active ? 'text-[var(--brand)]' : 'text-[var(--text-muted)]'
                  )}
                />
                <span>{item.label}</span>
                {item.dot ? <NavDot kind={item.dot} /> : null}
              </button>
            );
          })}
        </nav>

        {/* Desktop Left Rail (Folo-style clean grouped sidebar) */}
        <aside className="hidden md:flex md:w-[212px] md:shrink-0 md:flex-col md:justify-between border-r border-[var(--border-subtle)] bg-[var(--surface-sidebar)]/55 p-3">
          <nav aria-label="设置分类" className="space-y-4">
            {navGroups.map(group => (
              <div key={group.title} className="space-y-0.5">
                <div className="px-2.5 pb-1 text-[11px] font-medium text-[var(--text-muted)]">
                  {group.title}
                </div>
                {group.items.map(item => {
                  const Icon = item.icon;
                  const active = activeTab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setActiveTab(item.id)}
                      className={cn(
                        'pressable flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] transition-colors',
                        active
                          ? 'bg-[var(--surface-card)] font-medium text-[var(--text-primary)] shadow-[var(--shadow-xs)] ring-1 ring-[var(--border-subtle)]'
                          : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]/75 hover:text-[var(--text-primary)]'
                      )}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <Icon
                          className={cn(
                            'h-4 w-4 shrink-0',
                            active ? 'text-[var(--brand)]' : 'text-[var(--text-muted)]'
                          )}
                        />
                        <span className="truncate">{item.label}</span>
                      </span>
                      {item.dot ? <NavDot kind={item.dot} /> : null}
                    </button>
                  );
                })}
              </div>
            ))}
          </nav>

          {/* Ultra-quiet metadata footer */}
          <div className="border-t border-[var(--border-subtle)] pt-3 px-2 space-y-1 text-[11px] text-[var(--text-muted)]">
            <div className="flex items-center gap-1">
              <span>保存即热生效</span>
              <HelpTip
                align="start"
                content="所有密钥仅保存在本地数据库，页面只展示脱敏掩码；留空提交默认保留原密钥不变。"
              />
            </div>
            {settings.updatedAt ? (
              <div className="truncate opacity-80">
                更新于 {formatShortDate(settings.updatedAt)}
              </div>
            ) : null}
          </div>
        </aside>

        {/* Right Active Settings Pane */}
        <div className="relative flex min-w-0 flex-1 flex-col justify-between px-5 py-5 sm:px-8 sm:py-6">
          <div className="w-full max-w-[680px]">
            {/* TAB 1: LLM */}
            {activeTab === 'llm' ? (
              <div className="space-y-5">
                <SettingsPaneHeader
                  title="大模型"
                  help="驱动 AI 陪跑教练自主工具调用、回答学员问题、沉淀记忆及从飞书群提炼 Q&A 草稿。"
                  badge={
                    <StatusPill
                      tone={settings.llm.apiKey.configured ? 'ready' : 'pending'}
                      label={settings.llm.apiKey.configured ? '已就绪' : '待配置'}
                    />
                  }
                  action={
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={testingKind !== null || saveMutation.isPending}
                      onClick={() => void handleTest('llm')}
                    >
                      {testingKind === 'llm' ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Wand2 className="h-3.5 w-3.5" />
                      )}
                      测试连接
                    </Button>
                  }
                />

                <SettingGroup>
                  <SettingRow
                    label="服务商预设"
                    help="一键填入常用 OpenAI 兼容厂商的接口地址与推荐模型"
                  >
                    <select
                      value={matchedLlmPresetId}
                      onChange={e => {
                        const preset = LLM_PRESETS.find(p => p.id === e.target.value);
                        if (!preset) return;
                        setDraft(prev =>
                          prev
                            ? {
                                ...prev,
                                llm: {
                                  ...prev.llm,
                                  baseUrl: preset.baseUrl,
                                  model: preset.model
                                }
                              }
                            : prev
                        );
                      }}
                      className={SETTING_SELECT_CLASS}
                    >
                      <option value="">自定义配置</option>
                      {LLM_PRESETS.map(preset => (
                        <option key={preset.id} value={preset.id}>
                          {preset.label}（{preset.model}）
                        </option>
                      ))}
                    </select>
                  </SettingRow>

                  <SecretFieldRow
                    label="API Key"
                    status={settings.llm.apiKey}
                    draftValue={draft.llm.apiKey}
                    onChange={val =>
                      setDraft(prev => (prev ? { ...prev, llm: { ...prev.llm, apiKey: val } } : prev))
                    }
                    placeholder="sk-..."
                  />

                  <SettingRow label="模型名称" help="例如 deepseek-chat、qwen-plus、gpt-4o-mini">
                    <input
                      type="text"
                      value={draft.llm.model}
                      onChange={e =>
                        setDraft(prev =>
                          prev ? { ...prev, llm: { ...prev.llm, model: e.target.value } } : prev
                        )
                      }
                      placeholder="deepseek-chat"
                      className={SETTING_INPUT_CLASS}
                    />
                  </SettingRow>

                  <SettingRow label="Base URL" help="OpenAI 兼容接口地址，无需带末尾 /chat/completions">
                    <input
                      type="text"
                      value={draft.llm.baseUrl}
                      onChange={e =>
                        setDraft(prev =>
                          prev ? { ...prev, llm: { ...prev.llm, baseUrl: e.target.value } } : prev
                        )
                      }
                      placeholder="https://api.deepseek.com/v1"
                      className={SETTING_INPUT_CLASS}
                    />
                  </SettingRow>
                </SettingGroup>

                <TestResultBanner
                  result={testResults.llm}
                  onDismiss={() => setTestResults(prev => ({ ...prev, llm: undefined }))}
                />
              </div>
            ) : null}

            {/* TAB 2: RETRIEVAL (EMBEDDING & RERANK) */}
            {activeTab === 'retrieval' ? (
              <div className="space-y-6">
                <SettingsPaneHeader
                  title="检索与向量"
                  help="决定知识库教程的语义召回精度；未配置时自动退回本地离线词哈希检索。"
                  badge={
                    <StatusPill
                      tone={settings.embedding.apiKey.configured ? 'ready' : 'muted'}
                      label={
                        settings.embedding.apiKey.configured
                          ? settings.rerank.apiKey.configured
                            ? '向量 + 重排'
                            : '仅向量'
                          : '离线兜底'
                      }
                    />
                  }
                  action={
                    <HelpTip content="首次配好 Embedding 或更换模型后，重新向量化所有生效文档与 Q&A（已归档文档自动跳过）">
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={reembedMutation.isPending || saveMutation.isPending}
                        onClick={() => reembedMutation.mutate()}
                      >
                        {reembedMutation.isPending ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="h-3.5 w-3.5" />
                        )}
                        {reembedMutation.isPending ? '重建中…' : '重建索引'}
                      </Button>
                    </HelpTip>
                  }
                />

                {reembedResult ? (
                  <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/8 px-3.5 py-2 text-[12px] text-emerald-800 dark:text-emerald-200">
                    重建完成：{reembedResult.reindexedDocs} 篇文档（{reembedResult.totalChunks} 切片）、
                    {reembedResult.reindexedQa} 条 Q&A
                    {reembedResult.usedRealEmbedding ? ' · 真实向量' : ' · 离线兜底'}
                    {reembedResult.failedDocs > 0 ? `（${reembedResult.failedDocs} 篇失败）` : ''}
                  </div>
                ) : null}

                <SettingGroup>
                  <SettingRow
                    label="检索预设"
                    help="自动协商 1024 维 MRL 向量，兼容 /rerank 与百炼 /reranks 接口"
                  >
                    <select
                      value={matchedRetrievalPresetId}
                      onChange={e => {
                        const preset = RETRIEVAL_PRESETS.find(p => p.id === e.target.value);
                        if (!preset) return;
                        setDraft(prev =>
                          prev
                            ? {
                                ...prev,
                                embedding: {
                                  ...prev.embedding,
                                  baseUrl: adaptPresetUrl(
                                    preset.embeddingBaseUrl,
                                    prev.embedding.baseUrl
                                  ),
                                  model: preset.embeddingModel
                                },
                                rerank: {
                                  ...prev.rerank,
                                  baseUrl: adaptPresetUrl(
                                    preset.rerankBaseUrl,
                                    prev.rerank.baseUrl || prev.embedding.baseUrl
                                  ),
                                  model: preset.rerankModel
                                }
                              }
                            : prev
                        );
                      }}
                      className={SETTING_SELECT_CLASS}
                    >
                      <option value="">自定义配置</option>
                      {RETRIEVAL_PRESETS.map(preset => (
                        <option key={preset.id} value={preset.id}>
                          {preset.label}
                        </option>
                      ))}
                    </select>
                  </SettingRow>
                </SettingGroup>

                {/* Embedding Section */}
                <SettingGroup
                  title={`Embedding · ${settings.embedding.dimensions} 维`}
                  help="支持 MRL 弹性维度自动请求（如 Qwen3-Embedding、text-embedding-v4、jina-embeddings-v4）"
                  action={
                    <Button
                      variant="ghost"
                      size="xs"
                      disabled={testingKind !== null || saveMutation.isPending}
                      onClick={() => void handleTest('embedding')}
                    >
                      {testingKind === 'embedding' ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Wand2 className="h-3 w-3" />
                      )}
                      测试
                    </Button>
                  }
                >
                  <SecretFieldRow
                    label="API Key"
                    status={settings.embedding.apiKey}
                    draftValue={draft.embedding.apiKey}
                    onChange={val =>
                      setDraft(prev =>
                        prev ? { ...prev, embedding: { ...prev.embedding, apiKey: val } } : prev
                      )
                    }
                    placeholder="sk-..."
                    extraAction={
                      typeof draft.llm.apiKey === 'string' && draft.llm.apiKey.trim() ? (
                        <button
                          type="button"
                          onClick={() =>
                            setDraft(prev =>
                              prev
                                ? {
                                    ...prev,
                                    embedding: { ...prev.embedding, apiKey: prev.llm.apiKey }
                                  }
                                : prev
                            )
                          }
                          className="text-[11px] font-medium text-[var(--brand)] hover:underline"
                        >
                          复用 LLM Key
                        </button>
                      ) : null
                    }
                  />

                  <SettingRow label="模型名称">
                    <input
                      type="text"
                      value={draft.embedding.model}
                      onChange={e =>
                        setDraft(prev =>
                          prev
                            ? { ...prev, embedding: { ...prev.embedding, model: e.target.value } }
                            : prev
                        )
                      }
                      placeholder="Qwen/Qwen3-Embedding-4B"
                      className={SETTING_INPUT_CLASS}
                    />
                  </SettingRow>

                  <SettingRow label="Base URL">
                    <input
                      type="text"
                      value={draft.embedding.baseUrl}
                      onChange={e =>
                        setDraft(prev =>
                          prev
                            ? { ...prev, embedding: { ...prev.embedding, baseUrl: e.target.value } }
                            : prev
                        )
                      }
                      placeholder="https://api.siliconflow.cn/v1"
                      className={SETTING_INPUT_CLASS}
                    />
                  </SettingRow>
                </SettingGroup>

                <TestResultBanner
                  result={testResults.embedding}
                  onDismiss={() => setTestResults(prev => ({ ...prev, embedding: undefined }))}
                />

                {/* Collapsible Rerank Section (Optional) */}
                <SettingDisclosure
                  title="Rerank 精排模型"
                  help="可选，显著提高相似文档的排序精度；同时兼容硅基流动 / Jina / Voyage (/rerank) 与阿里云百炼 (/reranks)。"
                  summary={
                    settings.rerank.apiKey.configured
                      ? `已配置 · ${settings.rerank.model || '自定义'}`
                      : '可选'
                  }
                  open={rerankOpen}
                  onOpenChange={setRerankOpen}
                  action={
                    <Button
                      variant="ghost"
                      size="xs"
                      disabled={testingKind !== null || saveMutation.isPending}
                      onClick={() => void handleTest('rerank')}
                    >
                      {testingKind === 'rerank' ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Wand2 className="h-3 w-3" />
                      )}
                      测试
                    </Button>
                  }
                >
                  <div className="divide-y divide-[var(--border-subtle)]">
                    <SecretFieldRow
                      label="API Key"
                      status={settings.rerank.apiKey}
                      draftValue={draft.rerank.apiKey}
                      onChange={val =>
                        setDraft(prev =>
                          prev ? { ...prev, rerank: { ...prev.rerank, apiKey: val } } : prev
                        )
                      }
                      placeholder="sk-..."
                      extraAction={
                        typeof draft.embedding.apiKey === 'string' &&
                        draft.embedding.apiKey.trim() ? (
                          <button
                            type="button"
                            onClick={() =>
                              setDraft(prev =>
                                prev
                                  ? {
                                      ...prev,
                                      rerank: { ...prev.rerank, apiKey: prev.embedding.apiKey }
                                    }
                                  : prev
                              )
                            }
                            className="text-[11px] font-medium text-[var(--brand)] hover:underline"
                          >
                            复用 Embedding Key
                          </button>
                        ) : null
                      }
                    />

                    <SettingRow label="模型名称">
                      <input
                        type="text"
                        value={draft.rerank.model}
                        onChange={e =>
                          setDraft(prev =>
                            prev ? { ...prev, rerank: { ...prev.rerank, model: e.target.value } } : prev
                          )
                        }
                        placeholder="Qwen/Qwen3-Reranker-4B"
                        className={SETTING_INPUT_CLASS}
                      />
                    </SettingRow>

                    <SettingRow label="Base URL">
                      <input
                        type="text"
                        value={draft.rerank.baseUrl}
                        onChange={e =>
                          setDraft(prev =>
                            prev
                              ? { ...prev, rerank: { ...prev.rerank, baseUrl: e.target.value } }
                              : prev
                          )
                        }
                        placeholder="https://api.siliconflow.cn/v1"
                        className={SETTING_INPUT_CLASS}
                      />
                    </SettingRow>
                  </div>

                  {testResults.rerank ? (
                    <div className="pt-2">
                      <TestResultBanner
                        result={testResults.rerank}
                        onDismiss={() => setTestResults(prev => ({ ...prev, rerank: undefined }))}
                      />
                    </div>
                  ) : null}
                </SettingDisclosure>
              </div>
            ) : null}

            {/* TAB 3: AGENT PERSONA */}
            {activeTab === 'agent' ? (
              <div className="space-y-5">
                <SettingsPaneHeader
                  title="AI 人设"
                  help="定制对外品牌名称、追加系统提示词及触发立即转人工的敏感关键词。"
                  badge={<StatusPill tone="ready" label="实时生效" />}
                />

                <SettingGroup>
                  <SettingRow
                    label="平台名称"
                    help="AI 自我介绍与主动跟进时使用的对外品牌名"
                  >
                    <input
                      type="text"
                      value={draft.agent.brandName}
                      onChange={e =>
                        setDraft(prev =>
                          prev
                            ? { ...prev, agent: { ...prev.agent, brandName: e.target.value } }
                            : prev
                        )
                      }
                      placeholder="绘唐 / 漫像工坊"
                      className={SETTING_INPUT_CLASS}
                    />
                  </SettingRow>

                  <SettingRow
                    label="转人工敏感词"
                    help="用逗号分隔；除内置的退款/投诉/漏单/提现失败/驳回申诉外，命中这些词也立即转人工"
                  >
                    <input
                      type="text"
                      value={draft.agent.extraHandoffKeywords}
                      onChange={e =>
                        setDraft(prev =>
                          prev
                            ? {
                                ...prev,
                                agent: { ...prev.agent, extraHandoffKeywords: e.target.value }
                              }
                            : prev
                        )
                      }
                      placeholder="账号被封, 团长返点, 对公结算"
                      className={SETTING_INPUT_CLASS}
                    />
                  </SettingRow>

                  <SettingRow
                    label="补充提示词"
                    layout="vertical"
                    help="默认已内置「真人陪跑老师 · 企微纯文本零 Markdown」人设；此处追加注入到系统指令末尾，可用于近期主推项目或活动要求"
                  >
                    <textarea
                      rows={5}
                      value={draft.agent.customSystemPrompt}
                      onChange={e =>
                        setDraft(prev =>
                          prev
                            ? {
                                ...prev,
                                agent: { ...prev.agent, customSystemPrompt: e.target.value }
                              }
                            : prev
                        )
                      }
                      placeholder="补充近期主推项目、限时活动或额外话术要求…"
                      className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-canvas)]/75 p-3 text-[13px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)]/75 transition-colors focus:border-[var(--brand)] focus:bg-[var(--surface-card)] focus:outline-none focus:ring-2 focus:ring-[var(--brand)]/15"
                    />
                  </SettingRow>
                </SettingGroup>
              </div>
            ) : null}

            {/* TAB 4: FEISHU */}
            {activeTab === 'feishu' ? (
              <div className="space-y-5">
                <SettingsPaneHeader
                  title="飞书"
                  help="配置飞书企业自建应用凭据（用于多人扫码同步文档）以及转人工/超窗提醒推送的运维告警群。"
                  badge={
                    <StatusPill
                      tone={settings.feishu.mode !== 'disabled' ? 'ready' : 'muted'}
                      label={activeFeishuModeMeta.label}
                    />
                  }
                  action={
                    draft.feishu.mode !== 'disabled' ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={testingKind !== null || saveMutation.isPending}
                        onClick={() => void handleTest('feishu_alert')}
                      >
                        {testingKind === 'feishu_alert' ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <BellRing className="h-3.5 w-3.5" />
                        )}
                        测试告警
                      </Button>
                    ) : null
                  }
                />

                <SettingGroup>
                  <SettingRow label="同步模式" help={activeFeishuModeMeta.desc}>
                    <div className="grid grid-cols-4 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-subtle)]/80 p-0.5">
                      {FEISHU_MODES.map(item => {
                        const active = draft.feishu.mode === item.value;
                        return (
                          <button
                            key={item.value}
                            type="button"
                            title={item.desc}
                            onClick={() =>
                              setDraft(prev =>
                                prev ? { ...prev, feishu: { ...prev.feishu, mode: item.value } } : prev
                              )
                            }
                            className={cn(
                              'rounded-md py-1.5 text-[12px] font-medium transition-colors',
                              active
                                ? 'bg-[var(--surface-card)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]'
                                : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                            )}
                          >
                            {item.label}
                          </button>
                        );
                      })}
                    </div>
                  </SettingRow>

                  {draft.feishu.mode === 'auto' || draft.feishu.mode === 'openapi' ? (
                    <>
                      <SettingRow
                        label="App ID"
                        help="飞书开放平台 → 凭证与基础信息（支持公司全员网页扫码同步）"
                      >
                        <input
                          type="text"
                          value={draft.feishu.appId}
                          onChange={e =>
                            setDraft(prev =>
                              prev
                                ? { ...prev, feishu: { ...prev.feishu, appId: e.target.value } }
                                : prev
                            )
                          }
                          placeholder="cli_a7xxxxxxxxxx"
                          className={SETTING_INPUT_CLASS}
                        />
                      </SettingRow>

                      <SecretFieldRow
                        label="App Secret"
                        status={settings.feishu.appSecret}
                        draftValue={draft.feishu.appSecret}
                        onChange={val =>
                          setDraft(prev =>
                            prev ? { ...prev, feishu: { ...prev.feishu, appSecret: val } } : prev
                          )
                        }
                        placeholder="飞书自建应用 App Secret"
                      />
                    </>
                  ) : null}

                  {draft.feishu.mode === 'lark-cli' ? (
                    <SettingRow
                      label="lark-cli Profile"
                      help="服务器本机 lark-cli 授权配置名（默认 brain）"
                    >
                      <input
                        type="text"
                        value={draft.feishu.larkCliProfile}
                        onChange={e =>
                          setDraft(prev =>
                            prev
                              ? {
                                  ...prev,
                                  feishu: { ...prev.feishu, larkCliProfile: e.target.value }
                                }
                              : prev
                          )
                        }
                        placeholder="brain"
                        className={SETTING_INPUT_CLASS}
                      />
                    </SettingRow>
                  ) : null}

                  {draft.feishu.mode !== 'disabled' ? (
                    <SettingRow
                      label="告警群 Chat ID"
                      help="学员触发转人工或 48h 窗口过期需唤醒时，机器人自动向此飞书群推送提醒（格式 oc_xxxx）"
                    >
                      <input
                        type="text"
                        value={draft.feishu.alertChatId}
                        onChange={e =>
                          setDraft(prev =>
                            prev
                              ? { ...prev, feishu: { ...prev.feishu, alertChatId: e.target.value } }
                              : prev
                          )
                        }
                        placeholder="oc_xxxxxxxxxxxxxxxxxxxx"
                        className={SETTING_INPUT_CLASS}
                      />
                    </SettingRow>
                  ) : null}
                </SettingGroup>

                {draft.feishu.mode === 'auto' ? (
                  <SettingDisclosure
                    title="高级选项"
                    summary={`lark-cli · ${draft.feishu.larkCliProfile || 'brain'}`}
                  >
                    <SettingRow
                      label="lark-cli Profile"
                      help="未配置 App ID/Secret 时自动降级使用的本机 lark-cli Profile（默认 brain）"
                    >
                      <input
                        type="text"
                        value={draft.feishu.larkCliProfile}
                        onChange={e =>
                          setDraft(prev =>
                            prev
                              ? {
                                  ...prev,
                                  feishu: { ...prev.feishu, larkCliProfile: e.target.value }
                                }
                              : prev
                          )
                        }
                        placeholder="brain"
                        className={SETTING_INPUT_CLASS}
                      />
                    </SettingRow>
                  </SettingDisclosure>
                ) : null}

                <TestResultBanner
                  result={testResults.feishu_alert}
                  onDismiss={() => setTestResults(prev => ({ ...prev, feishu_alert: undefined }))}
                />
              </div>
            ) : null}

            {/* TAB 5: WECOM KF */}
            {activeTab === 'wecom' ? (
              <div className="space-y-5">
                <SettingsPaneHeader
                  title="微信客服"
                  help="接入企业微信「微信客服」，面向 C 端微信用户提供 1v1 AI 陪跑，支持连发防抖与人工接管。"
                  badge={
                    <StatusPill
                      tone={
                        settings.wecom.kfSecret.configured && Boolean(settings.wecom.corpId)
                          ? 'ready'
                          : 'pending'
                      }
                      label={
                        settings.wecom.kfSecret.configured && Boolean(settings.wecom.corpId)
                          ? '已配置'
                          : '待接入'
                      }
                    />
                  }
                  action={
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={testingKind !== null || saveMutation.isPending}
                      onClick={() => void handleTest('wecom_token')}
                    >
                      {testingKind === 'wecom_token' ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Wand2 className="h-3.5 w-3.5" />
                      )}
                      校验凭据
                    </Button>
                  }
                />

                <SettingGroup>
                  <SettingRow
                    label="回调 URL"
                    help="填入企业微信后台 → 微信客服 → 开发配置；生产部署请使用公网 HTTPS 域名，保存下方 Token 与 EncodingAESKey 后即可通过校验。"
                  >
                    <div className="flex items-center gap-1.5">
                      <code className="flex-1 truncate rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)]/75 px-3 py-2 font-mono text-[12px] text-[var(--text-secondary)]">
                        {webhookUrl}
                      </code>
                      <Button
                        variant="secondary"
                        size="icon"
                        className="h-9 w-9 shrink-0"
                        title="复制回调地址"
                        onClick={() => void copyWebhookUrl()}
                      >
                        {copiedWebhook ? (
                          <Check className="h-3.5 w-3.5 text-emerald-500" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                      </Button>
                    </div>
                  </SettingRow>

                  <SettingRow label="企业 ID" help="企业微信管理后台 → 我的企业 → 企业ID (CorpID)">
                    <input
                      type="text"
                      value={draft.wecom.corpId}
                      onChange={e =>
                        setDraft(prev =>
                          prev ? { ...prev, wecom: { ...prev.wecom, corpId: e.target.value } } : prev
                        )
                      }
                      placeholder="wwxxxxxxxxxxxxxxxx"
                      className={SETTING_INPUT_CLASS}
                    />
                  </SettingRow>

                  <SecretFieldRow
                    label="客服 Secret"
                    help="微信客服应用专属 Secret（WECOM_KF_SECRET）"
                    status={settings.wecom.kfSecret}
                    draftValue={draft.wecom.kfSecret}
                    onChange={val =>
                      setDraft(prev =>
                        prev ? { ...prev, wecom: { ...prev.wecom, kfSecret: val } } : prev
                      )
                    }
                    placeholder="微信客服 Secret"
                  />

                  <SecretFieldRow
                    label="签名 Token"
                    help="企微后台开发配置中的回调签名 Token"
                    status={settings.wecom.token}
                    draftValue={draft.wecom.token}
                    onChange={val =>
                      setDraft(prev =>
                        prev ? { ...prev, wecom: { ...prev.wecom, token: val } } : prev
                      )
                    }
                    placeholder="Token"
                  />

                  <SecretFieldRow
                    label="EncodingAESKey"
                    help="企微后台开发配置中的 43 位回调加密密钥"
                    status={settings.wecom.encodingAesKey}
                    draftValue={draft.wecom.encodingAesKey}
                    onChange={val =>
                      setDraft(prev =>
                        prev ? { ...prev, wecom: { ...prev.wecom, encodingAesKey: val } } : prev
                      )
                    }
                    placeholder="43 位 EncodingAESKey"
                  />
                </SettingGroup>

                <SettingDisclosure
                  title="高级与接管设置"
                  summary={`防抖 ${draft.wecom.debounceMs}ms${draft.wecom.defaultServicerUserId ? ` · 坐席 ${draft.wecom.defaultServicerUserId}` : ''}`}
                >
                  <div className="divide-y divide-[var(--border-subtle)]">
                    <SettingRow
                      label="默认客服 ID"
                      help="微信客服账号列表里对应客服的 open_kfid"
                    >
                      <input
                        type="text"
                        value={draft.wecom.defaultOpenKfId}
                        onChange={e =>
                          setDraft(prev =>
                            prev
                              ? {
                                  ...prev,
                                  wecom: { ...prev.wecom, defaultOpenKfId: e.target.value }
                                }
                              : prev
                          )
                        }
                        placeholder="wkxxxxxxxxxxxxxxxx"
                        className={SETTING_INPUT_CLASS}
                      />
                    </SettingRow>

                    <SettingRow
                      label="人工兜底坐席"
                      help="AI 触发转人工时默认分配给该企微成员 UserID（如 ops_lead）"
                    >
                      <input
                        type="text"
                        value={draft.wecom.defaultServicerUserId}
                        onChange={e =>
                          setDraft(prev =>
                            prev
                              ? {
                                  ...prev,
                                  wecom: { ...prev.wecom, defaultServicerUserId: e.target.value }
                                }
                              : prev
                          )
                        }
                        placeholder="ops_lead"
                        className={SETTING_INPUT_CLASS}
                      />
                    </SettingRow>

                    <SettingRow
                      label="连发防抖 (ms)"
                      help="学员连续发送多条短消息时合并成一次回复，节省 48h 窗口额度（推荐 2500～3500ms）"
                    >
                      <input
                        type="number"
                        min={0}
                        max={15000}
                        step={200}
                        value={draft.wecom.debounceMs}
                        onChange={e =>
                          setDraft(prev =>
                            prev
                              ? {
                                  ...prev,
                                  wecom: {
                                    ...prev.wecom,
                                    debounceMs: Math.max(
                                      0,
                                      Math.min(15000, Number(e.target.value) || 0)
                                    )
                                  }
                                }
                              : prev
                          )
                        }
                        className={cn(SETTING_INPUT_CLASS, 'tabular-nums')}
                      />
                    </SettingRow>
                  </div>
                </SettingDisclosure>

                <TestResultBanner
                  result={testResults.wecom_token}
                  onDismiss={() => setTestResults(prev => ({ ...prev, wecom_token: undefined }))}
                />
              </div>
            ) : null}

            {/* TAB 6: VERSION & UPDATES */}
            {activeTab === 'version' ? <VersionManagementCard /> : null}
          </div>

          {/* Floating Unsaved Changes Bar (only shown when dirty) */}
          {isDirty ? (
            <div className="sticky bottom-3 z-20 mt-8 flex justify-center">
              <div className="chat-msg-enter flex items-center gap-3 rounded-xl border border-[var(--border-strong)] bg-[var(--surface-card)]/95 px-3.5 py-2 shadow-[var(--shadow-md)] backdrop-blur-md">
                <div className="flex items-center gap-2 text-[12.5px] font-medium text-[var(--text-primary)]">
                  <span className="h-2 w-2 rounded-full bg-amber-500" />
                  <span>有未保存更改</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={handleReset}
                    disabled={saveMutation.isPending}
                  >
                    <RotateCcw className="h-3 w-3" />
                    放弃
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={saveMutation.isPending}
                    onClick={() => void handleSave()}
                  >
                    {saveMutation.isPending ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Save className="h-3.5 w-3.5" />
                    )}
                    保存更改
                  </Button>
                </div>
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function NavDot({ kind }: { kind: 'dirty' | 'pending' | 'update' }) {
  return (
    <span
      className={cn(
        'h-1.5 w-1.5 shrink-0 rounded-full',
        kind === 'dirty' && 'bg-[var(--brand)]',
        kind === 'pending' && 'bg-amber-400',
        kind === 'update' && 'bg-[var(--brand)] animate-pulse'
      )}
    />
  );
}
