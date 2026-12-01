import type {
  FeishuMode,
  ReembedDocsResult,
  RuntimeSettingsView,
  SecretFieldStatus,
  SettingsTestKind,
  SettingsTestResult,
  UpdateRuntimeSettingsInput
} from '@companion/protocol';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  BellRing,
  Bot,
  Check,
  CheckCircle2,
  Copy,
  Database,
  Eye,
  EyeOff,
  GitBranch,
  Loader2,
  MessageSquareCode,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  Wand2
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { companionApi } from '../../api/client';
import { Button } from '../../components/ui/button';
import { Skeleton } from '../../components/ui/skeleton';
import { queryKeys } from '../../lib/query-client';
import { cn, formatShortDate } from '../../lib/utils';
import { VersionManagementCard } from './VersionManagementCard';

type SecretDraft = string | null | undefined; // undefined=unchanged, string=new secret, null=clear UI override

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
  { label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  {
    label: '通义千问',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-plus'
  },
  {
    label: '硅基流动',
    baseUrl: 'https://api.siliconflow.cn/v1',
    model: 'deepseek-ai/DeepSeek-V3'
  },
  {
    label: '火山方舟 · 豆包',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    model: 'doubao-1-5-pro-32k-250115'
  },
  { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' }
] as const;

const RETRIEVAL_PRESETS = [
  {
    label: '阿里云百炼 Qwen3.7（纯文本旗舰 · 128K）',
    embeddingBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    embeddingModel: 'qwen3.7-text-embedding-flash',
    rerankBaseUrl: 'https://dashscope.aliyuncs.com/compatible-api/v1/reranks',
    rerankModel: 'qwen3.7-text-rerank'
  },
  {
    label: '阿里云百炼 Qwen3-VL（多模态 · 图文视频）',
    embeddingBaseUrl: 'https://dashscope.aliyuncs.com/api/v1',
    embeddingModel: 'qwen3-vl-embedding',
    rerankBaseUrl: 'https://dashscope.aliyuncs.com/api/v1',
    rerankModel: 'qwen3-vl-rerank'
  },
  {
    label: '硅基流动 Qwen3-4B（均衡极速）',
    embeddingBaseUrl: 'https://api.siliconflow.cn/v1',
    embeddingModel: 'Qwen/Qwen3-Embedding-4B',
    rerankBaseUrl: 'https://api.siliconflow.cn/v1',
    rerankModel: 'Qwen/Qwen3-Reranker-4B'
  },
  {
    label: '硅基流动 Qwen3-8B（顶配精度）',
    embeddingBaseUrl: 'https://api.siliconflow.cn/v1',
    embeddingModel: 'Qwen/Qwen3-Embedding-8B',
    rerankBaseUrl: 'https://api.siliconflow.cn/v1',
    rerankModel: 'Qwen/Qwen3-Reranker-8B'
  },
  {
    label: 'Jina AI（多模态 + 列表精排 v3）',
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
  { value: 'auto', label: '自动选择（推荐）', desc: '优先用飞书 OpenAPI，未配置时自动降级本机 lark-cli' },
  { value: 'openapi', label: '仅 OpenAPI 凭据', desc: '使用下方填写的 App ID / App Secret 与网页扫码' },
  { value: 'lark-cli', label: '仅本机 lark-cli', desc: '复用服务器本机 CLI 授权（适合个人/单机快速同步）' },
  { value: 'disabled', label: '禁用飞书通道', desc: '关闭飞书文档同步与群告警推送' }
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

const INPUT_CLASS =
  'h-9 w-full rounded-xl border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-3 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] transition-colors focus:border-[var(--brand)] focus:bg-[var(--surface-card)] focus:outline-none';

export function SettingsView() {
  const qc = useQueryClient();
  const { data: settings, isLoading } = useQuery({
    queryKey: queryKeys.settings,
    queryFn: () => companionApi.getSettings()
  });

  const [draft, setDraft] = useState<SettingsFormDraft | null>(null);
  const [activeSection, setActiveSection] = useState<string>('llm');
  const [testResults, setTestResults] = useState<Partial<Record<SettingsTestKind, SettingsTestResult>>>(
    {}
  );
  const [testingKind, setTestingKind] = useState<SettingsTestKind | null>(null);
  const [reembedResult, setReembedResult] = useState<ReembedDocsResult | null>(null);
  const [copiedWebhook, setCopiedWebhook] = useState(false);

  useEffect(() => {
    if (settings && !draft) {
      setDraft(buildDraftFromServer(settings));
    }
  }, [settings, draft]);

  const isDirty = useMemo(() => {
    if (!settings || !draft) return false;
    return (
      draft.llm.baseUrl !== settings.llm.baseUrl ||
      draft.llm.model !== settings.llm.model ||
      draft.llm.apiKey !== undefined ||
      draft.embedding.baseUrl !== settings.embedding.baseUrl ||
      draft.embedding.model !== settings.embedding.model ||
      draft.embedding.apiKey !== undefined ||
      draft.rerank.baseUrl !== settings.rerank.baseUrl ||
      draft.rerank.model !== settings.rerank.model ||
      draft.rerank.apiKey !== undefined ||
      draft.feishu.mode !== settings.feishu.mode ||
      draft.feishu.larkCliProfile !== settings.feishu.larkCliProfile ||
      draft.feishu.appId !== settings.feishu.appId ||
      draft.feishu.appSecret !== undefined ||
      draft.feishu.alertChatId !== settings.feishu.alertChatId ||
      draft.wecom.corpId !== settings.wecom.corpId ||
      draft.wecom.kfSecret !== undefined ||
      draft.wecom.token !== undefined ||
      draft.wecom.encodingAesKey !== undefined ||
      draft.wecom.defaultOpenKfId !== settings.wecom.defaultOpenKfId ||
      draft.wecom.defaultServicerUserId !== settings.wecom.defaultServicerUserId ||
      draft.wecom.debounceMs !== settings.wecom.debounceMs ||
      draft.agent.brandName !== settings.agent.brandName ||
      draft.agent.customSystemPrompt !== settings.agent.customSystemPrompt ||
      draft.agent.extraHandoffKeywords !== settings.agent.extraHandoffKeywords
    );
  }, [settings, draft]);

  const saveMutation = useMutation({
    mutationFn: (payload: UpdateRuntimeSettingsInput) => companionApi.updateSettings(payload),
    onSuccess: updated => {
      qc.setQueryData(queryKeys.settings, updated);
      setDraft(buildDraftFromServer(updated));
      void qc.invalidateQueries({ queryKey: queryKeys.overview });
      void qc.invalidateQueries({ queryKey: queryKeys.feishuAuth });
      toast.success('配置已保存并热生效（无需重启服务）');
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
        `向量重建完成：${result.reindexedDocs} 篇生效文档（${result.totalChunks} 个切片）、${result.reindexedQa} 条 Q&A`
      );
    },
    onError: err => {
      toast.error(err instanceof Error ? err.message : '向量索引重建失败');
    }
  });

  async function handleSave() {
    if (!draft) return;
    await saveMutation.mutateAsync(buildUpdatePayload(draft));
  }

  async function handleTest(kind: SettingsTestKind) {
    if (!draft) return;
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
      toast.success('已复制企业微信回调 URL');
      setTimeout(() => setCopiedWebhook(false), 1800);
    } catch {
      toast.error('复制失败，请手动选中复制');
    }
  }

  function scrollToSection(id: string) {
    setActiveSection(id);
    const el = document.getElementById(`settings-${id}`);
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  if (isLoading || !settings || !draft) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-16 w-full rounded-2xl" />
        <div className="grid gap-4 lg:grid-cols-[216px_minmax(0,1fr)]">
          <Skeleton className="h-64 rounded-2xl" />
          <div className="space-y-4">
            <Skeleton className="h-72 rounded-2xl" />
            <Skeleton className="h-72 rounded-2xl" />
          </div>
        </div>
      </div>
    );
  }

  const sections = [
    {
      id: 'llm',
      label: '大模型推理引擎',
      icon: Sparkles,
      ok: settings.llm.apiKey.configured
    },
    {
      id: 'retrieval',
      label: '语义向量与重排',
      icon: Search,
      ok: settings.embedding.apiKey.configured
    },
    {
      id: 'feishu',
      label: '飞书同步与告警',
      icon: BellRing,
      ok: settings.feishu.mode !== 'disabled'
    },
    {
      id: 'wecom',
      label: '企业微信「微信客服」',
      icon: MessageSquareCode,
      ok: settings.wecom.kfSecret.configured && Boolean(settings.wecom.corpId)
    },
    {
      id: 'agent',
      label: 'AI 陪跑人设与规则',
      icon: Bot,
      ok: true
    },
    {
      id: 'version',
      label: '版本与远程升级',
      icon: GitBranch,
      ok: true
    }
  ];

  return (
    <div className="space-y-5 pb-16">
      {/* Top Status & Save Banner */}
      <div className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)]/95 px-4 py-3 shadow-[var(--shadow-xs)] backdrop-blur-md">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--brand-soft)] text-[var(--brand)]">
            <ShieldCheck className="h-4.5 w-4.5" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-[13px] font-semibold text-[var(--text-primary)]">
              <span>中控台运行配置（保存即热生效）</span>
              {isDirty ? (
                <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                  有未保存更改
                </span>
              ) : settings.updatedAt ? (
                <span className="text-[11px] font-normal text-[var(--text-muted)]">
                  上次保存：{formatShortDate(settings.updatedAt)}
                </span>
              ) : null}
            </div>
            <p className="text-[11.5px] text-[var(--text-muted)]">
              所有密钥仅保存在本地数据库，页面只展示脱敏掩码；留空提交默认保留原密钥不变。
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {isDirty ? (
            <Button variant="ghost" size="sm" onClick={handleReset} disabled={saveMutation.isPending}>
              <RotateCcw className="h-3.5 w-3.5" />
              放弃更改
            </Button>
          ) : null}
          <Button
            variant="primary"
            size="md"
            disabled={!isDirty || saveMutation.isPending}
            onClick={() => void handleSave()}
          >
            {saveMutation.isPending ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Save className="h-3.5 w-3.5" />
            )}
            保存全部配置
          </Button>
        </div>
      </div>

      {/* Main Two-Column Settings Workspace */}
      <div className="grid items-start gap-5 lg:grid-cols-[216px_minmax(0,1fr)]">
        {/* Left Sticky Section Nav */}
        <aside className="hidden lg:sticky lg:top-[84px] lg:block">
          <nav className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)] p-2 shadow-[var(--shadow-xs)] space-y-0.5">
            <div className="px-2.5 py-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              配置分组
            </div>
            {sections.map(sec => {
              const Icon = sec.icon;
              const active = activeSection === sec.id;
              return (
                <button
                  key={sec.id}
                  type="button"
                  onClick={() => scrollToSection(sec.id)}
                  className={cn(
                    'pressable flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-[12.5px] font-medium transition-colors',
                    active
                      ? 'bg-[var(--brand-soft)] text-[var(--brand)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]'
                  )}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <Icon className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{sec.label}</span>
                  </span>
                  <span
                    className={cn(
                      'h-1.5 w-1.5 shrink-0 rounded-full',
                      sec.ok ? 'bg-emerald-500' : 'bg-amber-400'
                    )}
                  />
                </button>
              );
            })}
          </nav>

          <div className="mt-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-3.5 text-[11.5px] leading-relaxed text-[var(--text-muted)] space-y-1.5">
            <div className="font-semibold text-[var(--text-secondary)]">推荐最小启动配置</div>
            <p>1. 填入「大模型推理引擎」API Key，陪跑调试台即刻开启完整 AI 推理。</p>
            <p>2. 填入「硅基流动 Embedding Key」并点一键重建向量，70 篇飞书教程中文召回精度大幅提升。</p>
            <p>3. 接通「企业微信客服」即可正式对外接待 C 端拉新学员。</p>
          </div>
        </aside>

        {/* Right Settings Cards */}
        <div className="space-y-5">
          {/* SECTION 1: LLM */}
          <SettingsCard
            id="settings-llm"
            icon={Sparkles}
            title="大模型推理引擎（LLM）"
            subtitle="驱动 AI 陪跑教练自主工具调用、回答学员问题、沉淀记忆以及从飞书群提炼 Q&A 草稿"
            status={settings.llm.apiKey.configured ? 'ready' : 'pending'}
            statusLabel={settings.llm.apiKey.configured ? `已就绪 · ${settings.llm.model}` : '待填 API Key'}
            headerAction={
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
                测试连通性
              </Button>
            }
          >
            {/* Quick provider presets */}
            <div className="space-y-1.5">
              <div className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                一键套用常用模型厂商（OpenAI 兼容协议）
              </div>
              <div className="flex flex-wrap gap-1.5">
                {LLM_PRESETS.map(preset => {
                  const selected =
                    draft.llm.baseUrl === preset.baseUrl && draft.llm.model === preset.model;
                  return (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() =>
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
                        )
                      }
                      className={cn(
                        'pressable rounded-lg border px-2.5 py-1 text-[11.5px] font-medium transition-colors',
                        selected
                          ? 'border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--brand)]'
                          : 'border-[var(--border-subtle)] bg-[var(--surface-canvas)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                      )}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <FieldGroup label="API Base URL" hint="无需带末尾 /chat/completions">
                <input
                  type="text"
                  value={draft.llm.baseUrl}
                  onChange={e =>
                    setDraft(prev =>
                      prev ? { ...prev, llm: { ...prev.llm, baseUrl: e.target.value } } : prev
                    )
                  }
                  placeholder="https://api.deepseek.com/v1"
                  className={INPUT_CLASS}
                />
              </FieldGroup>

              <FieldGroup label="推理模型名称（Model）" hint="例如 deepseek-chat、qwen-plus、gpt-4o-mini">
                <input
                  type="text"
                  value={draft.llm.model}
                  onChange={e =>
                    setDraft(prev =>
                      prev ? { ...prev, llm: { ...prev.llm, model: e.target.value } } : prev
                    )
                  }
                  placeholder="deepseek-chat"
                  className={INPUT_CLASS}
                />
              </FieldGroup>
            </div>

            <SecretFieldInput
              label="LLM API Key"
              status={settings.llm.apiKey}
              draftValue={draft.llm.apiKey}
              onChange={val =>
                setDraft(prev => (prev ? { ...prev, llm: { ...prev.llm, apiKey: val } } : prev))
              }
              placeholder="sk-..."
            />

            <TestResultBanner result={testResults.llm} />
          </SettingsCard>

          {/* SECTION 2: EMBEDDING & RERANK */}
          <SettingsCard
            id="settings-retrieval"
            icon={Search}
            title="语义向量检索（Embedding）与精排（Rerank）"
            subtitle="决定知识库 70+ 篇飞书拉新教程的语义召回准确度；未配置时仅退回本地离线词哈希检索"
            status={settings.embedding.apiKey.configured ? 'ready' : 'pending'}
            statusLabel={
              settings.embedding.apiKey.configured
                ? settings.rerank.apiKey.configured
                  ? '向量 + 重排全开启'
                  : '向量已就绪（重排可选）'
                : '离线兜底模式'
            }
          >
            {/* Quick presets */}
            <div className="space-y-1.5">
              <div className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                一键套用新一代检索预设（自动协商 1024 维 MRL 向量，兼容 /rerank 与百炼 /reranks）
              </div>
              <div className="flex flex-wrap gap-1.5">
                {RETRIEVAL_PRESETS.map(preset => {
                  const selected =
                    draft.embedding.model === preset.embeddingModel &&
                    draft.rerank.model === preset.rerankModel;
                  return (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() =>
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
                        )
                      }
                      className={cn(
                        'pressable rounded-lg border px-2.5 py-1 text-[11.5px] font-medium transition-colors',
                        selected
                          ? 'border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--brand)]'
                          : 'border-[var(--border-subtle)] bg-[var(--surface-canvas)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                      )}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Embedding sub-block */}
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-subtle)]/55 p-4 space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                    Embedding 向量模型（当前库维度：{settings.embedding.dimensions} 维）
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    支持 MRL 弹性维度自动请求（如 Qwen3-Embedding-8B/4B、text-embedding-v4、jina-embeddings-v4）
                  </div>
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={testingKind !== null || saveMutation.isPending}
                  onClick={() => void handleTest('embedding')}
                >
                  {testingKind === 'embedding' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Wand2 className="h-3.5 w-3.5" />
                  )}
                  测试 Embedding
                </Button>
              </div>

              <div className="grid gap-3.5 sm:grid-cols-2">
                <FieldGroup label="Embedding Base URL">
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
                    className={INPUT_CLASS}
                  />
                </FieldGroup>
                <FieldGroup label="Embedding 模型名">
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
                    className={INPUT_CLASS}
                  />
                </FieldGroup>
              </div>

              <SecretFieldInput
                label="Embedding API Key"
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
                      复用上面刚填的 LLM Key
                    </button>
                  ) : null
                }
              />
              <TestResultBanner result={testResults.embedding} />
            </div>

            {/* Rerank sub-block */}
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-subtle)]/55 p-4 space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                    Rerank 重排模型（可选，显著提高多篇相似项目文档的排序精度）
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    同时兼容硅基流动 / Jina / Voyage（<code>/rerank</code>）与阿里云百炼（<code>/reranks</code>）
                  </div>
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={testingKind !== null || saveMutation.isPending}
                  onClick={() => void handleTest('rerank')}
                >
                  {testingKind === 'rerank' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Wand2 className="h-3.5 w-3.5" />
                  )}
                  测试 Rerank
                </Button>
              </div>

              <div className="grid gap-3.5 sm:grid-cols-2">
                <FieldGroup label="Rerank Base URL">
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
                    className={INPUT_CLASS}
                  />
                </FieldGroup>
                <FieldGroup label="Rerank 模型名">
                  <input
                    type="text"
                    value={draft.rerank.model}
                    onChange={e =>
                      setDraft(prev =>
                        prev ? { ...prev, rerank: { ...prev.rerank, model: e.target.value } } : prev
                      )
                    }
                    placeholder="Qwen/Qwen3-Reranker-4B"
                    className={INPUT_CLASS}
                  />
                </FieldGroup>
              </div>

              <SecretFieldInput
                label="Rerank API Key"
                status={settings.rerank.apiKey}
                draftValue={draft.rerank.apiKey}
                onChange={val =>
                  setDraft(prev =>
                    prev ? { ...prev, rerank: { ...prev.rerank, apiKey: val } } : prev
                  )
                }
                placeholder="sk-...（硅基流动可直接与 Embedding 共用同一个 Key）"
                extraAction={
                  typeof draft.embedding.apiKey === 'string' && draft.embedding.apiKey.trim() ? (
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
                      复用刚填的 Embedding Key
                    </button>
                  ) : null
                }
              />
              <TestResultBanner result={testResults.rerank} />
            </div>

            {/* One-click re-embed CTA */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--surface-canvas)] px-4 py-3">
              <div className="flex items-start gap-2.5 min-w-0">
                <Database className="mt-0.5 h-4 w-4 shrink-0 text-[var(--brand)]" />
                <div className="min-w-0">
                  <div className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                    重建知识库语义向量索引
                  </div>
                  <p className="text-[11.5px] text-[var(--text-muted)]">
                    首次配好 Embedding API Key 或更换向量模型后，点击右侧按钮把所有生效文档和 Q&A
                    重新向量化（已归档文档自动跳过）。
                  </p>
                  {reembedResult ? (
                    <p className="mt-1 text-[11.5px] font-medium text-emerald-600 dark:text-emerald-400">
                      上次重建：{reembedResult.reindexedDocs} 篇文档（{reembedResult.totalChunks}{' '}
                      个切片）、{reembedResult.reindexedQa} 条 Q&A
                      {reembedResult.usedRealEmbedding ? ' · 已使用真实向量接口' : ' · 离线兜底向量'}
                      {reembedResult.failedDocs > 0 ? `（${reembedResult.failedDocs} 篇失败）` : ''}
                    </p>
                  ) : null}
                </div>
              </div>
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
                {reembedMutation.isPending ? '重建索引中…' : '一键重建全部向量'}
              </Button>
            </div>
          </SettingsCard>

          {/* SECTION 3: FEISHU */}
          <SettingsCard
            id="settings-feishu"
            icon={BellRing}
            title="飞书文档同步与运维告警"
            subtitle="配置飞书企业自建应用凭据（用于多人网页扫码授权同步文档），以及转人工/超窗提醒推送的飞书群"
            status={settings.feishu.mode !== 'disabled' ? 'ready' : 'muted'}
            statusLabel={`当前模式 · ${settings.feishu.mode}`}
            headerAction={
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
                发送测试告警
              </Button>
            }
          >
            <div className="space-y-1.5">
              <div className="text-[11.5px] font-medium text-[var(--text-secondary)]">飞书驱动模式</div>
              <div className="grid gap-2 sm:grid-cols-2">
                {FEISHU_MODES.map(item => {
                  const active = draft.feishu.mode === item.value;
                  return (
                    <button
                      key={item.value}
                      type="button"
                      onClick={() =>
                        setDraft(prev =>
                          prev ? { ...prev, feishu: { ...prev.feishu, mode: item.value } } : prev
                        )
                      }
                      className={cn(
                        'pressable rounded-xl border p-2.5 text-left transition-colors',
                        active
                          ? 'border-[var(--brand)] bg-[var(--brand-soft)]'
                          : 'border-[var(--border-subtle)] bg-[var(--surface-canvas)] hover:border-[var(--border-strong)]'
                      )}
                    >
                      <div
                        className={cn(
                          'text-[12.5px] font-semibold',
                          active ? 'text-[var(--brand)]' : 'text-[var(--text-primary)]'
                        )}
                      >
                        {item.label}
                      </div>
                      <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">{item.desc}</div>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <FieldGroup
                label="飞书自建应用 App ID"
                hint="飞书开放平台 → 凭证与基础信息（支持公司全员扫码同步）"
              >
                <input
                  type="text"
                  value={draft.feishu.appId}
                  onChange={e =>
                    setDraft(prev =>
                      prev ? { ...prev, feishu: { ...prev.feishu, appId: e.target.value } } : prev
                    )
                  }
                  placeholder="cli_a7xxxxxxxxxx"
                  className={INPUT_CLASS}
                />
              </FieldGroup>

              <FieldGroup
                label="本机 lark-cli Profile 名称"
                hint="未配置 App ID/Secret 时自动使用本机 lark-cli（默认 brain）"
              >
                <input
                  type="text"
                  value={draft.feishu.larkCliProfile}
                  onChange={e =>
                    setDraft(prev =>
                      prev
                        ? { ...prev, feishu: { ...prev.feishu, larkCliProfile: e.target.value } }
                        : prev
                    )
                  }
                  placeholder="brain"
                  className={INPUT_CLASS}
                />
              </FieldGroup>
            </div>

            <SecretFieldInput
              label="飞书自建应用 App Secret"
              status={settings.feishu.appSecret}
              draftValue={draft.feishu.appSecret}
              onChange={val =>
                setDraft(prev =>
                  prev ? { ...prev, feishu: { ...prev.feishu, appSecret: val } } : prev
                )
              }
              placeholder="粘贴飞书应用 App Secret"
            />

            <FieldGroup
              label="运营告警群 Chat ID"
              hint="当学员触发漏单/结算/申诉转人工或 48h 窗口过期需唤醒时，机器人会自动向此飞书群发提醒（格式如 oc_xxxxxxxx）"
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
                className={INPUT_CLASS}
              />
            </FieldGroup>

            <TestResultBanner result={testResults.feishu_alert} />
          </SettingsCard>

          {/* SECTION 4: WECOM KF */}
          <SettingsCard
            id="settings-wecom"
            icon={MessageSquareCode}
            title="企业微信「微信客服」接入"
            subtitle="直接面向 C 端微信用户提供 1v1 AI 拉新陪跑；支持自动防抖合并连发消息与人工无缝接管"
            status={
              settings.wecom.kfSecret.configured && Boolean(settings.wecom.corpId)
                ? 'ready'
                : 'pending'
            }
            statusLabel={
              settings.wecom.kfSecret.configured && Boolean(settings.wecom.corpId)
                ? '凭据已配置'
                : '待接入'
            }
            headerAction={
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
                校验企微凭据
              </Button>
            }
          >
            {/* Copyable webhook callback URL */}
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-3.5 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] font-semibold text-[var(--text-primary)]">
                  微信客服事件接收回调 URL（填到企业微信后台 → 微信客服 → 开发配置）
                </span>
                <Button variant="ghost" size="xs" onClick={() => void copyWebhookUrl()}>
                  {copiedWebhook ? (
                    <Check className="h-3 w-3 text-emerald-500" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                  {copiedWebhook ? '已复制' : '复制地址'}
                </Button>
              </div>
              <code className="block truncate rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)] px-3 py-1.5 font-mono text-[12px] text-[var(--text-secondary)]">
                {webhookUrl}
              </code>
              <p className="text-[11px] text-[var(--text-muted)]">
                生产部署时请替换为公网 HTTPS 域名；保存下方 Token 与 EncodingAESKey 后即可在企微后台通过签名校验。
              </p>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <FieldGroup label="企业 ID（CorpID）" hint="企业微信管理后台 → 我的企业 → 企业ID">
                <input
                  type="text"
                  value={draft.wecom.corpId}
                  onChange={e =>
                    setDraft(prev =>
                      prev ? { ...prev, wecom: { ...prev.wecom, corpId: e.target.value } } : prev
                    )
                  }
                  placeholder="wwxxxxxxxxxxxxxxxx"
                  className={INPUT_CLASS}
                />
              </FieldGroup>

              <FieldGroup
                label="默认客服账号 ID（open_kfid）"
                hint="微信客服账号列表里对应客服的 open_kfid"
              >
                <input
                  type="text"
                  value={draft.wecom.defaultOpenKfId}
                  onChange={e =>
                    setDraft(prev =>
                      prev
                        ? { ...prev, wecom: { ...prev.wecom, defaultOpenKfId: e.target.value } }
                        : prev
                    )
                  }
                  placeholder="wkxxxxxxxxxxxxxxxx"
                  className={INPUT_CLASS}
                />
              </FieldGroup>
            </div>

            <SecretFieldInput
              label="微信客服 Secret（WECOM_KF_SECRET）"
              status={settings.wecom.kfSecret}
              draftValue={draft.wecom.kfSecret}
              onChange={val =>
                setDraft(prev =>
                  prev ? { ...prev, wecom: { ...prev.wecom, kfSecret: val } } : prev
                )
              }
              placeholder="微信客服应用专属 Secret"
            />

            <div className="grid gap-4 sm:grid-cols-2">
              <SecretFieldInput
                label="回调签名 Token"
                status={settings.wecom.token}
                draftValue={draft.wecom.token}
                onChange={val =>
                  setDraft(prev =>
                    prev ? { ...prev, wecom: { ...prev.wecom, token: val } } : prev
                  )
                }
                placeholder="开发配置中的 Token"
              />

              <SecretFieldInput
                label="回调加密 EncodingAESKey"
                status={settings.wecom.encodingAesKey}
                draftValue={draft.wecom.encodingAesKey}
                onChange={val =>
                  setDraft(prev =>
                    prev ? { ...prev, wecom: { ...prev.wecom, encodingAesKey: val } } : prev
                  )
                }
                placeholder="43 位 EncodingAESKey"
              />
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <FieldGroup
                label="默认人工兜底坐席 UserID"
                hint="AI 触发转人工时默认分配给该企微成员（如 zhangsan）"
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
                  placeholder="例如 ops_lead"
                  className={INPUT_CLASS}
                />
              </FieldGroup>

              <FieldGroup
                label="连续消息合并防抖（毫秒）"
                hint="学员一口气发 3 句短消息时合并成 1 次回复，省 48h 窗口额度（推荐 2500～3500ms）"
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
                              debounceMs: Math.max(0, Math.min(15000, Number(e.target.value) || 0))
                            }
                          }
                        : prev
                    )
                  }
                  className={cn(INPUT_CLASS, 'tabular-nums')}
                />
              </FieldGroup>
            </div>

            <TestResultBanner result={testResults.wecom_token} />
          </SettingsCard>

          {/* SECTION 5: AGENT PERSONA */}
          <SettingsCard
            id="settings-agent"
            icon={Bot}
            title="AI 陪跑人设与运营规则"
            subtitle="定制对外展示的平台名称、额外的陪跑话术规范，以及触发立即转人工的敏感关键词"
            status="ready"
            statusLabel="实时生效"
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <FieldGroup
                label="对外平台名称"
                hint="AI 自我介绍与主动跟进时使用的品牌名"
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
                  className={INPUT_CLASS}
                />
              </FieldGroup>

              <FieldGroup
                label="追加转人工敏感词（逗号分隔）"
                hint="除内置的退款/投诉/漏单/提现失败/驳回申诉外，命中这些词也立即转人工"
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
                  placeholder="例如：账号被封, 团长返点, 对公结算"
                  className={INPUT_CLASS}
                />
              </FieldGroup>
            </div>

            <FieldGroup
              label="运营补充提示词（追加注入到系统指令）"
              hint="默认已内置「真人陪跑老师 · 企微纯文本零 Markdown」人设；可在此补充近期主推项目、限时活动或额外口吻要求"
            >
              <textarea
                rows={4}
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
                placeholder="例如：近期优先推荐小白上手 CapCut 海外剪辑和红果短剧项目；提醒新手先在平台报备再发视频，切勿承诺保底收益。"
                className="w-full rounded-xl border border-[var(--border-strong)] bg-[var(--surface-canvas)] p-3 text-[13px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] transition-colors focus:border-[var(--brand)] focus:bg-[var(--surface-card)] focus:outline-none"
              />
            </FieldGroup>
          </SettingsCard>

          {/* SECTION 6: VERSION, UPGRADE & ROLLBACK */}
          <VersionManagementCard />
        </div>
      </div>
    </div>
  );
}

function SettingsCard({
  id,
  icon: Icon,
  title,
  subtitle,
  status,
  statusLabel,
  headerAction,
  children
}: {
  id: string;
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  subtitle: string;
  status: 'ready' | 'pending' | 'muted';
  statusLabel: string;
  headerAction?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section
      id={id}
      className="scroll-mt-24 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)] shadow-[var(--shadow-xs)]"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-4">
        <div className="flex items-start gap-3 min-w-0">
          <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[var(--surface-subtle)] text-[var(--brand)]">
            <Icon className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-[14px] font-semibold text-[var(--text-primary)]">{title}</h2>
              <span
                className={cn(
                  'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-medium',
                  status === 'ready' &&
                    'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
                  status === 'pending' && 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
                  status === 'muted' && 'bg-[var(--surface-hover)] text-[var(--text-muted)]'
                )}
              >
                <span
                  className={cn(
                    'h-1.5 w-1.5 rounded-full',
                    status === 'ready' && 'bg-emerald-500',
                    status === 'pending' && 'bg-amber-500',
                    status === 'muted' && 'bg-stone-400'
                  )}
                />
                {statusLabel}
              </span>
            </div>
            <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">{subtitle}</p>
          </div>
        </div>
        {headerAction ? <div className="shrink-0">{headerAction}</div> : null}
      </div>
      <div className="space-y-4 p-5">{children}</div>
    </section>
  );
}

function FieldGroup({
  label,
  hint,
  children
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <label className="block space-y-1.5">
      <div className="text-[12px] font-medium text-[var(--text-primary)]">{label}</div>
      {children}
      {hint ? <p className="text-[11px] leading-snug text-[var(--text-muted)]">{hint}</p> : null}
    </label>
  );
}

function SecretFieldInput({
  label,
  status,
  draftValue,
  onChange,
  placeholder,
  extraAction
}: {
  label: string;
  status: SecretFieldStatus;
  draftValue: SecretDraft;
  onChange: (next: SecretDraft) => void;
  placeholder: string;
  extraAction?: React.ReactNode;
}) {
  const [revealed, setRevealed] = useState(false);
  const clearing = draftValue === null;

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[12px] font-medium text-[var(--text-primary)]">{label}</span>
          {clearing ? (
            <span className="rounded-md bg-rose-500/12 px-1.5 py-0.5 text-[10.5px] font-medium text-rose-600 dark:text-rose-400">
              保存后将清除页面密钥
            </span>
          ) : status.configured ? (
            <span
              className={cn(
                'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-[10.5px]',
                status.source === 'ui'
                  ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                  : 'bg-sky-500/12 text-sky-700 dark:text-sky-300'
              )}
            >
              {status.source === 'ui' ? '页面已存' : '环境变量'} · {status.masked}
            </span>
          ) : (
            <span className="rounded-md bg-[var(--surface-hover)] px-1.5 py-0.5 text-[10.5px] text-[var(--text-muted)]">
              未配置
            </span>
          )}
        </div>

        <div className="flex items-center gap-2.5">
          {extraAction}
          {clearing ? (
            <button
              type="button"
              onClick={() => onChange(undefined)}
              className="text-[11px] font-medium text-[var(--brand)] hover:underline"
            >
              撤销清除
            </button>
          ) : status.source === 'ui' ? (
            <button
              type="button"
              onClick={() => onChange(null)}
              className="inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)] hover:text-rose-500"
            >
              <Trash2 className="h-3 w-3" />
              清除页面密钥
            </button>
          ) : null}
        </div>
      </div>

      <div className="relative">
        <input
          type={revealed ? 'text' : 'password'}
          autoComplete="new-password"
          value={typeof draftValue === 'string' ? draftValue : ''}
          disabled={clearing}
          onChange={e => onChange(e.target.value ? e.target.value : undefined)}
          placeholder={
            clearing
              ? '保存后将移除页面覆盖（如存在环境变量则回退环境变量）'
              : status.configured
                ? `留空保持现有密钥（${status.masked}）不变，或粘贴新密钥覆盖`
                : placeholder
          }
          className={cn(
            INPUT_CLASS,
            'pr-9 font-mono text-[12.5px]',
            clearing && 'opacity-55 cursor-not-allowed'
          )}
        />
        {!clearing ? (
          <button
            type="button"
            tabIndex={-1}
            onClick={() => setRevealed(r => !r)}
            title={revealed ? '隐藏内容' : '显示明文'}
            className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1 text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
          >
            {revealed ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
          </button>
        ) : null}
      </div>
    </div>
  );
}

function TestResultBanner({ result }: { result?: SettingsTestResult }) {
  if (!result) return null;
  return (
    <div
      className={cn(
        'flex items-start gap-2 rounded-xl border px-3 py-2 text-[12px]',
        result.ok
          ? 'border-emerald-500/25 bg-emerald-500/8 text-emerald-800 dark:text-emerald-200'
          : 'border-rose-500/25 bg-rose-500/8 text-rose-800 dark:text-rose-200'
      )}
    >
      {result.ok ? (
        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500" />
      ) : (
        <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-500" />
      )}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2 font-medium">
          <span>{result.message}</span>
          {result.latencyMs > 0 ? (
            <span className="rounded bg-black/5 px-1.5 py-0.5 font-mono text-[10.5px] tabular-nums dark:bg-white/10">
              {result.latencyMs}ms
            </span>
          ) : null}
        </div>
        {result.detail ? (
          <div className="mt-0.5 truncate text-[11px] opacity-80">{result.detail}</div>
        ) : null}
      </div>
    </div>
  );
}
