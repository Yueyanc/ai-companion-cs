import type {
  LlmProviderView,
  RemoteModelItem,
  RuntimeSettingsView,
  SecretFieldStatus,
  SettingsTestResult,
  UpdateLlmProviderInput,
  UpdateRuntimeSettingsInput
} from '@companion/protocol';
import {
  Brain,
  Check,
  Eye,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  Search,
  Trash2,
  Wand2,
  X,
  Zap
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { companionApi } from '../../api/client';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../components/ui/dialog';
import { Select } from '../../components/ui/select';
import { HelpTip } from '../../components/ui/tooltip';
import { cn } from '../../lib/utils';
import {
  SETTING_INPUT_CLASS,
  SecretFieldRow,
  SettingGroup,
  SettingRow,
  SettingsPaneHeader,
  StatusPill,
  TestResultBanner,
  type SecretDraft
} from './SettingsPrimitives';

export interface BuiltinProviderMeta {
  id: string;
  name: string;
  short: string;
  badgeClass: string;
  defaultBaseUrl: string;
  defaultModels: string[];
  noKeyRequired?: boolean;
}

export const BUILTIN_LLM_PROVIDERS: BuiltinProviderMeta[] = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    short: 'DS',
    badgeClass: 'bg-indigo-500/12 text-indigo-600 dark:text-indigo-300',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    defaultModels: ['deepseek-chat', 'deepseek-reasoner']
  },
  {
    id: 'dashscope',
    name: '阿里云百炼',
    short: '百',
    badgeClass: 'bg-orange-500/12 text-orange-600 dark:text-orange-300',
    defaultBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModels: ['qwen-plus', 'qwen-max', 'qwen3-max', 'qwen-vl-max', 'qwq-plus']
  },
  {
    id: 'siliconflow',
    name: '硅基流动',
    short: '硅',
    badgeClass: 'bg-violet-500/12 text-violet-600 dark:text-violet-300',
    defaultBaseUrl: 'https://api.siliconflow.cn/v1',
    defaultModels: [
      'deepseek-ai/DeepSeek-V3',
      'deepseek-ai/DeepSeek-R1',
      'Qwen/Qwen2.5-72B-Instruct',
      'Qwen/Qwen2.5-VL-72B-Instruct'
    ]
  },
  {
    id: 'volcengine',
    name: '火山方舟 · 豆包',
    short: '豆',
    badgeClass: 'bg-sky-500/12 text-sky-600 dark:text-sky-300',
    defaultBaseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    defaultModels: [
      'doubao-1-5-pro-32k-250115',
      'doubao-1-5-vision-pro-32k-250115',
      'deepseek-r1-250120'
    ]
  },
  {
    id: 'openai',
    name: 'OpenAI',
    short: 'OA',
    badgeClass: 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-300',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModels: ['gpt-4o', 'gpt-4o-mini', 'gpt-4.1', 'gpt-4.1-mini', 'o3-mini']
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    short: 'OR',
    badgeClass: 'bg-stone-500/15 text-stone-700 dark:text-stone-300',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    defaultModels: [
      'anthropic/claude-sonnet-4',
      'google/gemini-2.5-pro',
      'openai/gpt-4o',
      'deepseek/deepseek-chat-v3-0324'
    ]
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    short: 'Gm',
    badgeClass: 'bg-blue-500/12 text-blue-600 dark:text-blue-300',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    defaultModels: ['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.0-flash']
  },
  {
    id: 'anthropic',
    name: 'Anthropic / 代理',
    short: 'Cl',
    badgeClass: 'bg-amber-500/14 text-amber-700 dark:text-amber-300',
    defaultBaseUrl: 'https://api.anthropic.com/v1',
    defaultModels: [
      'claude-sonnet-4-20250514',
      'claude-3-7-sonnet-20250219',
      'claude-3-5-haiku-20241022'
    ]
  },
  {
    id: 'zhipu',
    name: '智谱 BigModel',
    short: '智',
    badgeClass: 'bg-blue-500/12 text-blue-700 dark:text-blue-300',
    defaultBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModels: ['glm-4-plus', 'glm-4-air', 'glm-4v-plus']
  },
  {
    id: 'moonshot',
    name: '月之暗面 Kimi',
    short: 'Ki',
    badgeClass: 'bg-zinc-500/15 text-zinc-700 dark:text-zinc-300',
    defaultBaseUrl: 'https://api.moonshot.cn/v1',
    defaultModels: ['kimi-latest', 'moonshot-v1-32k', 'moonshot-v1-128k']
  },
  {
    id: 'hunyuan',
    name: '腾讯混元',
    short: '混',
    badgeClass: 'bg-cyan-500/12 text-cyan-700 dark:text-cyan-300',
    defaultBaseUrl: 'https://api.hunyuan.cloud.tencent.com/v1',
    defaultModels: ['hunyuan-turbo', 'hunyuan-vision']
  },
  {
    id: 'ollama',
    name: 'Ollama 本地',
    short: 'Ol',
    badgeClass: 'bg-stone-500/14 text-stone-700 dark:text-stone-300',
    defaultBaseUrl: 'http://127.0.0.1:11434/v1',
    defaultModels: ['qwen2.5:14b', 'qwen2.5vl:7b', 'deepseek-r1:14b'],
    noKeyRequired: true
  }
];

function normalizeUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

function inferBadgeCaps(modelId: string): Array<'vision' | 'reasoning'> {
  const out: Array<'vision' | 'reasoning'> = [];
  if (
    /(?:vl|vision|gpt-4o|gpt-4\.1|gpt-5|gemini|claude-3|claude-4|claude-sonnet|claude-opus|claude-haiku|omni|qvq|glm-4v|glm-4\.5v|pixtral|llava|internvl|minicpm-v|doubao-1\.5-vision|doubao-seed)/i.test(
      modelId
    )
  ) {
    out.push('vision');
  }
  if (
    /(?:reasoner|deepseek-r1|\bqwq\b|\bqvq\b|thinking|\bo1\b|\bo3\b|\bo4\b|r1-|glm-z1)/i.test(
      modelId
    )
  ) {
    out.push('reasoning');
  }
  return out;
}

interface ResolvedProvider {
  id: string;
  name: string;
  short: string;
  badgeClass: string;
  baseUrl: string;
  apiKey: SecretFieldStatus;
  models: string[];
  isCustom: boolean;
  isStored: boolean;
  noKeyRequired?: boolean;
}

function resolveProvidersList(settings: RuntimeSettingsView): {
  providers: ResolvedProvider[];
  activeProviderId: string | null;
} {
  const storedMap = new Map<string, LlmProviderView>();
  for (const p of settings.llmProviders ?? []) {
    storedMap.set(p.id, p);
  }

  const normalizedActiveUrl = normalizeUrl(settings.llm.baseUrl);
  let inferredActiveId: string | null = settings.llm.activeProviderId ?? null;

  if (!inferredActiveId && normalizedActiveUrl) {
    // Match stored provider first
    for (const p of storedMap.values()) {
      if (normalizeUrl(p.baseUrl) === normalizedActiveUrl) {
        inferredActiveId = p.id;
        break;
      }
    }
    // Match built-in preset
    if (!inferredActiveId) {
      const builtinMatch = BUILTIN_LLM_PROVIDERS.find(
        b =>
          normalizeUrl(b.defaultBaseUrl) === normalizedActiveUrl ||
          (b.id === 'dashscope' && /dashscope|maas\.aliyuncs\.com/i.test(normalizedActiveUrl))
      );
      if (builtinMatch) inferredActiveId = builtinMatch.id;
    }
  }

  const providers: ResolvedProvider[] = [];

  // 1. Custom stored providers first (excluding built-in IDs)
  const builtinIds = new Set(BUILTIN_LLM_PROVIDERS.map(b => b.id));
  for (const stored of storedMap.values()) {
    if (builtinIds.has(stored.id)) continue;
    const isActive = inferredActiveId === stored.id;
    const models =
      isActive && settings.llm.model && !stored.models.includes(settings.llm.model)
        ? [settings.llm.model, ...stored.models]
        : stored.models;
    providers.push({
      id: stored.id,
      name: stored.name,
      short: stored.name.slice(0, 2).toUpperCase(),
      badgeClass: 'bg-[var(--brand-soft)] text-[var(--brand)]',
      baseUrl: stored.baseUrl,
      apiKey: stored.apiKey,
      models,
      isCustom: true,
      isStored: true
    });
  }

  // 2. If active LLM uses a custom URL not yet stored in llmProviders, synthesize a visible entry
  if (!inferredActiveId && normalizedActiveUrl) {
    const legacyId = 'custom_current';
    inferredActiveId = legacyId;
    providers.unshift({
      id: legacyId,
      name: '当前自定义服务商',
      short: '自',
      badgeClass: 'bg-[var(--brand-soft)] text-[var(--brand)]',
      baseUrl: settings.llm.baseUrl,
      apiKey: settings.llm.apiKey,
      models: settings.llm.model ? [settings.llm.model] : [],
      isCustom: true,
      isStored: false
    });
  }

  // 3. Built-in providers merged with stored overrides
  for (const meta of BUILTIN_LLM_PROVIDERS) {
    const stored = storedMap.get(meta.id);
    const isActive = inferredActiveId === meta.id;
    const baseUrl = stored?.baseUrl || (isActive && settings.llm.baseUrl) || meta.defaultBaseUrl;
    const apiKey: SecretFieldStatus = stored
      ? stored.apiKey
      : isActive
        ? settings.llm.apiKey
        : { configured: false, masked: '', source: 'none' };
    const baseModels = stored ? stored.models : meta.defaultModels;
    const models =
      isActive && settings.llm.model && !baseModels.includes(settings.llm.model)
        ? [settings.llm.model, ...baseModels]
        : baseModels;

    providers.push({
      id: meta.id,
      name: stored?.name || meta.name,
      short: meta.short,
      badgeClass: meta.badgeClass,
      baseUrl,
      apiKey,
      models,
      isCustom: false,
      isStored: Boolean(stored),
      noKeyRequired: meta.noKeyRequired
    });
  }

  return { providers, activeProviderId: inferredActiveId };
}

interface ProviderEditDraft {
  name: string;
  baseUrl: string;
  apiKey: SecretDraft;
}

export function LlmProvidersPane({
  settings,
  onSaveSettings,
  isSaving
}: {
  settings: RuntimeSettingsView;
  onSaveSettings: (payload: UpdateRuntimeSettingsInput, successMsg?: string) => Promise<void>;
  isSaving: boolean;
}) {
  const { providers, activeProviderId } = useMemo(
    () => resolveProvidersList(settings),
    [settings]
  );

  const [selectedId, setSelectedId] = useState<string>(
    () => activeProviderId || providers[0]?.id || 'deepseek'
  );
  const [providerQuery, setProviderQuery] = useState('');
  const [modelQuery, setModelQuery] = useState('');
  const [editDrafts, setEditDrafts] = useState<Record<string, ProviderEditDraft>>({});
  const [manualModelInput, setManualModelInput] = useState('');
  const [addingManualModel, setAddingManualModel] = useState(false);

  // Per-model & provider connectivity tests
  const [testingModelKey, setTestingModelKey] = useState<string | null>(null);
  const [modelTestMap, setModelTestMap] = useState<Record<string, SettingsTestResult>>({});
  const [providerTestResult, setProviderTestResult] = useState<SettingsTestResult | null>(null);

  // Fetch remote models modal state
  const [fetchDialogOpen, setFetchDialogOpen] = useState(false);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [fetchedModels, setFetchedModels] = useState<RemoteModelItem[]>([]);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [fetchSearch, setFetchSearch] = useState('');
  const [fetchFilter, setFetchFilter] = useState<'all' | 'chat' | 'vision' | 'reasoning' | 'other'>(
    'all'
  );

  // Add custom provider modal state
  const [addProviderOpen, setAddProviderOpen] = useState(false);
  const [newProvName, setNewProvName] = useState('');
  const [newProvUrl, setNewProvUrl] = useState('');
  const [newProvKey, setNewProvKey] = useState('');
  const [newProvModel, setNewProvModel] = useState('');

  // Keep selectedId valid if custom provider was deleted
  useEffect(() => {
    if (!providers.some(p => p.id === selectedId)) {
      setSelectedId(activeProviderId || providers[0]?.id || 'deepseek');
    }
  }, [providers, selectedId, activeProviderId]);

  const selectedProvider =
    providers.find(p => p.id === selectedId) ?? providers[0]!;

  const currentEdit: ProviderEditDraft = editDrafts[selectedProvider.id] ?? {
    name: selectedProvider.name,
    baseUrl: selectedProvider.baseUrl,
    apiKey: undefined
  };

  const isProviderDirty =
    currentEdit.name !== selectedProvider.name ||
    normalizeUrl(currentEdit.baseUrl) !== normalizeUrl(selectedProvider.baseUrl) ||
    currentEdit.apiKey !== undefined;

  useEffect(() => {
    if (!isProviderDirty) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (!isSaving) {
          void saveSelectedProvider();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  function patchCurrentEdit(patch: Partial<ProviderEditDraft>) {
    setEditDrafts(prev => ({
      ...prev,
      [selectedProvider.id]: {
        ...(prev[selectedProvider.id] ?? {
          name: selectedProvider.name,
          baseUrl: selectedProvider.baseUrl,
          apiKey: undefined
        }),
        ...patch
      }
    }));
  }

  function clearCurrentEdit(id: string) {
    setEditDrafts(prev => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }

  // Build global quick-switch options (active provider + any configured providers)
  const quickSwitchOptions = useMemo(() => {
    const opts: Array<{ value: string; label: string }> = [];
    const seen = new Set<string>();
    for (const p of providers) {
      const isUsable = p.apiKey.configured || p.noKeyRequired || p.id === activeProviderId;
      if (!isUsable) continue;
      for (const m of p.models) {
        const key = `${p.id}::${m}`;
        if (seen.has(key)) continue;
        seen.add(key);
        opts.push({
          value: key,
          label: `${m} · ${p.name}`
        });
      }
    }
    return opts;
  }, [providers, activeProviderId]);

  const activeSwitchValue =
    activeProviderId && settings.llm.model ? `${activeProviderId}::${settings.llm.model}` : '';

  const filteredProviders = useMemo(() => {
    const q = providerQuery.trim().toLowerCase();
    const list = q
      ? providers.filter(
          p => p.name.toLowerCase().includes(q) || p.id.toLowerCase().includes(q)
        )
      : providers;
    // Keep configured / active providers easy to find at top
    return [...list].sort((a, b) => {
      const score = (p: ResolvedProvider) =>
        (p.id === activeProviderId ? 4 : 0) +
        (p.apiKey.configured ? 2 : 0) +
        (p.isCustom ? 1 : 0);
      return score(b) - score(a);
    });
  }, [providers, providerQuery, activeProviderId]);

  const filteredModels = useMemo(() => {
    const q = modelQuery.trim().toLowerCase();
    if (!q) return selectedProvider.models;
    return selectedProvider.models.filter(m => m.toLowerCase().includes(q));
  }, [selectedProvider.models, modelQuery]);

  function buildProviderInput(
    prov: ResolvedProvider,
    overrides?: { models?: string[]; edit?: ProviderEditDraft }
  ): UpdateLlmProviderInput {
    const ed = overrides?.edit ?? editDrafts[prov.id];
    const baseUrl = normalizeUrl(ed?.baseUrl ?? prov.baseUrl);
    const name = (ed?.name ?? prov.name).trim() || prov.name;
    const models = overrides?.models ?? prov.models;
    const input: UpdateLlmProviderInput = {
      id: prov.id,
      name,
      baseUrl,
      models,
      ...(prov.isCustom ? { isCustom: true } : {})
    };
    if (ed?.apiKey !== undefined) {
      input.apiKey = ed.apiKey;
    }
    return input;
  }

  async function saveSelectedProvider() {
    const provInput = buildProviderInput(selectedProvider, { edit: currentEdit });
    const isActive = selectedProvider.id === activeProviderId;
    const payload: UpdateRuntimeSettingsInput = {
      llmProviders: [provInput],
      ...(isActive
        ? {
            llm: {
              activeProviderId: selectedProvider.id,
              baseUrl: provInput.baseUrl,
              model: settings.llm.model || provInput.models[0] || ''
            }
          }
        : {})
    };
    await onSaveSettings(payload, `已保存「${provInput.name}」配置`);
    clearCurrentEdit(selectedProvider.id);
  }

  async function activateProviderModel(prov: ResolvedProvider, modelId: string) {
    const ed = editDrafts[prov.id];
    const models = prov.models.includes(modelId) ? prov.models : [modelId, ...prov.models];
    const provInput = buildProviderInput(prov, { models, edit: ed });

    // Preserve legacy env/ui key when migrating an unstored active provider without retyping
    const payload: UpdateRuntimeSettingsInput = {
      llmProviders: [provInput],
      llm: {
        activeProviderId: prov.id,
        baseUrl: provInput.baseUrl,
        model: modelId
      }
    };
    await onSaveSettings(payload, `已切换至 ${provInput.name} · ${modelId}`);
    clearCurrentEdit(prov.id);
  }

  async function updateProviderModels(prov: ResolvedProvider, nextModels: string[], toastMsg?: string) {
    const provInput = buildProviderInput(prov, { models: nextModels });
    const payload: UpdateRuntimeSettingsInput = {
      llmProviders: [provInput]
    };
    await onSaveSettings(payload, toastMsg);
    if (editDrafts[prov.id]) {
      clearCurrentEdit(prov.id);
    }
  }

  async function handleQuickSwitch(val: string) {
    const sep = val.indexOf('::');
    if (sep <= 0) return;
    const provId = val.slice(0, sep);
    const modelId = val.slice(sep + 2);
    const prov = providers.find(p => p.id === provId);
    if (!prov) return;
    await activateProviderModel(prov, modelId);
  }

  async function handleAddManualModel() {
    const id = manualModelInput.trim();
    if (!id) return;
    if (selectedProvider.models.includes(id)) {
      toast.info('该模型已在列表中');
      setManualModelInput('');
      setAddingManualModel(false);
      return;
    }
    await updateProviderModels(selectedProvider, [id, ...selectedProvider.models], `已添加模型 ${id}`);
    setManualModelInput('');
    setAddingManualModel(false);
  }

  async function handleRemoveModel(modelId: string) {
    const nextModels = selectedProvider.models.filter(m => m !== modelId);
    await updateProviderModels(selectedProvider, nextModels, `已移除 ${modelId}`);
  }

  async function handleTestModel(prov: ResolvedProvider, modelId?: string) {
    const ed = editDrafts[prov.id];
    const targetModel =
      modelId ||
      (prov.id === activeProviderId ? settings.llm.model : prov.models[0]) ||
      '';
    const key = modelId ? `${prov.id}::${modelId}` : `${prov.id}::__provider__`;
    setTestingModelKey(key);
    try {
      const res = await companionApi.testSetting({
        kind: 'llm',
        providerId: prov.id,
        baseUrl: ed?.baseUrl ?? prov.baseUrl,
        model: targetModel,
        ...(typeof ed?.apiKey === 'string' && ed.apiKey.trim() ? { apiKey: ed.apiKey.trim() } : {})
      });
      if (modelId) {
        setModelTestMap(prev => ({ ...prev, [`${prov.id}::${modelId}`]: res }));
      } else {
        setProviderTestResult(res);
      }
      if (res.ok) {
        toast.success(`${res.message}（${res.latencyMs}ms）`);
      } else {
        toast.error(res.message);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '连接测试失败';
      const failRes: SettingsTestResult = { ok: false, latencyMs: 0, message: msg };
      if (modelId) {
        setModelTestMap(prev => ({ ...prev, [`${prov.id}::${modelId}`]: failRes }));
      } else {
        setProviderTestResult(failRes);
      }
      toast.error(msg);
    } finally {
      setTestingModelKey(null);
    }
  }

  async function openAndFetchModels() {
    setFetchDialogOpen(true);
    setFetchSearch('');
    setFetchFilter('all');
    await triggerFetchModels();
  }

  async function triggerFetchModels() {
    const baseUrl = normalizeUrl(currentEdit.baseUrl || selectedProvider.baseUrl);
    setFetchingModels(true);
    setFetchError(null);
    try {
      const res = await companionApi.fetchRemoteModels({
        providerId: selectedProvider.id,
        baseUrl,
        ...(typeof currentEdit.apiKey === 'string' && currentEdit.apiKey.trim()
          ? { apiKey: currentEdit.apiKey.trim() }
          : {}),
        target: 'llm'
      });
      if (res.ok) {
        setFetchedModels(res.models);
      } else {
        setFetchedModels([]);
        setFetchError(res.message);
      }
    } catch (err) {
      setFetchedModels([]);
      setFetchError(err instanceof Error ? err.message : '拉取模型列表失败');
    } finally {
      setFetchingModels(false);
    }
  }

  async function handleToggleFetchedModel(modelId: string) {
    const exists = selectedProvider.models.includes(modelId);
    const nextModels = exists
      ? selectedProvider.models.filter(m => m !== modelId)
      : [modelId, ...selectedProvider.models];
    await updateProviderModels(
      selectedProvider,
      nextModels,
      exists ? `已移除 ${modelId}` : `已添加 ${modelId}`
    );
  }

  async function handleCreateCustomProvider() {
    const name = newProvName.trim();
    const baseUrl = normalizeUrl(newProvUrl);
    if (!name || !baseUrl) return;
    const id = `custom_${Date.now().toString(36)}`;
    const models = newProvModel.trim() ? [newProvModel.trim()] : [];
    const newProv: UpdateLlmProviderInput = {
      id,
      name,
      baseUrl,
      models,
      isCustom: true,
      ...(newProvKey.trim() ? { apiKey: newProvKey.trim() } : {})
    };
    await onSaveSettings({ llmProviders: [newProv] }, `已添加服务商「${name}」`);
    setSelectedId(id);
    setAddProviderOpen(false);
    setNewProvName('');
    setNewProvUrl('');
    setNewProvKey('');
    setNewProvModel('');
  }

  async function handleDeleteCustomProvider(prov: ResolvedProvider) {
    if (!prov.isCustom) return;
    await onSaveSettings({ deleteProviderIds: [prov.id] }, `已删除服务商「${prov.name}」`);
    clearCurrentEdit(prov.id);
    setSelectedId('deepseek');
  }

  // Fetched modal filtering
  const filteredFetchedModels = useMemo(() => {
    const q = fetchSearch.trim().toLowerCase();
    return fetchedModels.filter(m => {
      if (q && !m.id.toLowerCase().includes(q)) return false;
      if (fetchFilter === 'chat') return m.kind === 'chat';
      if (fetchFilter === 'vision') return m.capabilities.includes('vision');
      if (fetchFilter === 'reasoning') return m.capabilities.includes('reasoning');
      if (fetchFilter === 'other') return m.kind !== 'chat';
      return true;
    });
  }, [fetchedModels, fetchSearch, fetchFilter]);

  const activeProviderName =
    providers.find(p => p.id === activeProviderId)?.name ?? '自定义';

  const resolvedChatEndpoint = currentEdit.baseUrl
    ? `${normalizeUrl(currentEdit.baseUrl)}/chat/completions`
    : '填写后自动拼接 /chat/completions';

  return (
    <div className="space-y-5">
      {/* Top Pane Header with Active Model Quick Switcher */}
      <SettingsPaneHeader
        title="大模型"
        help="支持多服务商独立配置 Key、一键拉取远程模型列表并随时切换当前推理模型。"
        badge={
          <StatusPill
            tone={settings.llm.apiKey.configured ? 'ready' : 'pending'}
            label={
              settings.llm.apiKey.configured
                ? `${activeProviderName} · ${settings.llm.model}`
                : '待配置'
            }
          />
        }
        action={
          <div className="flex flex-wrap items-center gap-2">
            {quickSwitchOptions.length > 0 ? (
              <Select
                size="sm"
                align="end"
                value={activeSwitchValue}
                placeholder="快速切换模型…"
                ariaLabel="快速切换当前生效模型"
                className="w-[210px]"
                options={quickSwitchOptions}
                onValueChange={val => void handleQuickSwitch(val)}
              />
            ) : null}
            <Button
              variant="secondary"
              size="sm"
              disabled={testingModelKey !== null || isSaving}
              onClick={() => {
                const activeProv = providers.find(p => p.id === activeProviderId) ?? selectedProvider;
                void handleTestModel(activeProv, settings.llm.model || undefined);
              }}
            >
              {testingModelKey === `${activeProviderId}::${settings.llm.model}` ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Wand2 className="h-3.5 w-3.5" />
              )}
              测试当前
            </Button>
          </div>
        }
      />

      {/* Mobile Provider Selector */}
      <div className="flex items-center gap-2 lg:hidden">
        <div className="flex-1">
          <Select
            size="sm"
            value={selectedProvider.id}
            onValueChange={id => {
              setSelectedId(id);
              setProviderTestResult(null);
            }}
            ariaLabel="选择模型服务商"
            options={filteredProviders.map(p => ({
              value: p.id,
              label: `${p.name}${p.id === activeProviderId ? '（使用中）' : p.apiKey.configured ? '（已配）' : ''}`
            }))}
          />
        </div>
        <Button variant="secondary" size="sm" onClick={() => setAddProviderOpen(true)}>
          <Plus className="h-3.5 w-3.5" />
          自定义
        </Button>
      </div>

      {/* Cherry Studio / LobeChat Style Two-Pane Model Hub */}
      <div className="grid gap-5 lg:grid-cols-[204px_minmax(0,1fr)]">
        {/* Left: Provider Catalog List */}
        <div className="hidden lg:flex lg:flex-col rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)]/55 overflow-hidden self-start">
          <div className="border-b border-[var(--border-subtle)] p-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
              <input
                type="text"
                value={providerQuery}
                onChange={e => setProviderQuery(e.target.value)}
                placeholder="搜索服务商…"
                className="h-8 w-full rounded-lg border border-transparent bg-[var(--surface-card)]/80 pl-8 pr-2.5 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--brand)] focus:bg-[var(--surface-card)] focus:outline-none"
              />
            </div>
          </div>

          <div className="max-h-[430px] overflow-y-auto p-1.5 space-y-0.5">
            {filteredProviders.map(prov => {
              const selected = prov.id === selectedProvider.id;
              const isActive = prov.id === activeProviderId;
              const hasUnsaved = Boolean(editDrafts[prov.id]);
              return (
                <button
                  key={prov.id}
                  type="button"
                  onClick={() => {
                    setSelectedId(prov.id);
                    setProviderTestResult(null);
                    setModelQuery('');
                  }}
                  className={cn(
                    'pressable flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition-colors',
                    selected
                      ? 'bg-[var(--surface-card)] text-[var(--text-primary)] shadow-[var(--shadow-xs)] ring-1 ring-[var(--border-subtle)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]/70 hover:text-[var(--text-primary)]'
                  )}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <span
                      className={cn(
                        'flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-[10px] font-semibold',
                        prov.badgeClass
                      )}
                    >
                      {prov.short}
                    </span>
                    <span className={cn('truncate text-[12.5px]', selected && 'font-medium')}>
                      {prov.name}
                    </span>
                  </span>

                  <span className="flex shrink-0 items-center gap-1">
                    {hasUnsaved ? (
                      <span
                        title="有未保存更改"
                        className="h-1.5 w-1.5 rounded-full bg-amber-500"
                      />
                    ) : null}
                    {isActive ? (
                      <span className="rounded bg-[var(--brand-soft)] px-1 py-0.5 text-[9.5px] font-medium text-[var(--brand)]">
                        当前
                      </span>
                    ) : prov.apiKey.configured ? (
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                    ) : null}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="border-t border-[var(--border-subtle)] p-1.5">
            <button
              type="button"
              onClick={() => setAddProviderOpen(true)}
              className="pressable flex w-full items-center justify-center gap-1.5 rounded-lg py-1.5 text-[12px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
            >
              <Plus className="h-3.5 w-3.5" />
              添加自定义服务商
            </button>
          </div>
        </div>

        {/* Right: Selected Provider Config & Model List */}
        <div className="min-w-0 space-y-5">
          {/* Provider Header */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2.5">
              <span
                className={cn(
                  'flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[11px] font-semibold',
                  selectedProvider.badgeClass
                )}
              >
                {selectedProvider.short}
              </span>
              <div className="flex min-w-0 items-center gap-2">
                <h3 className="truncate text-[14.5px] font-semibold text-[var(--text-primary)]">
                  {selectedProvider.name}
                </h3>
                {selectedProvider.id === activeProviderId ? (
                  <StatusPill tone="brand" label="当前使用" />
                ) : selectedProvider.apiKey.configured || selectedProvider.noKeyRequired ? (
                  <StatusPill tone="ready" label="已就绪" />
                ) : null}
              </div>
            </div>

            <div className="flex items-center gap-1.5">
              {selectedProvider.isCustom && selectedProvider.isStored ? (
                <HelpTip content="删除此自定义服务商">
                  <Button
                    variant="ghost"
                    size="icon"
                    disabled={isSaving}
                    onClick={() => void handleDeleteCustomProvider(selectedProvider)}
                    className="h-8 w-8 text-[var(--text-muted)] hover:text-rose-500"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </HelpTip>
              ) : null}

              <Button
                variant="secondary"
                size="sm"
                disabled={testingModelKey !== null || isSaving}
                onClick={() => void handleTestModel(selectedProvider)}
              >
                {testingModelKey === `${selectedProvider.id}::__provider__` ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Zap className="h-3.5 w-3.5" />
                )}
                检测
              </Button>

              {isProviderDirty ? (
                <Button
                  variant="primary"
                  size="sm"
                  disabled={isSaving}
                  onClick={() => void saveSelectedProvider()}
                >
                  {isSaving ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Save className="h-3.5 w-3.5" />
                  )}
                  保存
                </Button>
              ) : null}
            </div>
          </div>

          {/* Credentials Group */}
          <SettingGroup>
            <SecretFieldRow
              label="API Key"
              help={
                selectedProvider.noKeyRequired
                  ? '本地 Ollama 通常无需填写 Key，如配置了反代鉴权可在此填入'
                  : `仅保存在本地库，独立对应「${selectedProvider.name}」`
              }
              status={selectedProvider.apiKey}
              draftValue={currentEdit.apiKey}
              onChange={val => patchCurrentEdit({ apiKey: val })}
              placeholder={selectedProvider.noKeyRequired ? '本地可留空' : 'sk-...'}
            />

            <SettingRow
              label="Base URL"
              help={`实际对话请求地址：${resolvedChatEndpoint}`}
            >
              <input
                type="text"
                value={currentEdit.baseUrl}
                onChange={e => patchCurrentEdit({ baseUrl: e.target.value })}
                placeholder="https://api.example.com/v1"
                className={SETTING_INPUT_CLASS}
              />
            </SettingRow>
          </SettingGroup>

          <TestResultBanner
            result={providerTestResult ?? undefined}
            onDismiss={() => setProviderTestResult(null)}
          />

          {/* Models Section (Cherry Studio + LobeChat style) */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <span className="text-[12.5px] font-medium text-[var(--text-primary)]">
                  模型列表
                </span>
                <span className="rounded-full bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10.5px] font-medium tabular-nums text-[var(--text-muted)]">
                  {selectedProvider.models.length}
                </span>
                <HelpTip content="点击「拉取模型」可从服务商 /models 接口实时发现全部可用模型；点击行内「启用」即可一键切换为当前推理模型。" />
              </div>

              <div className="flex items-center gap-1.5">
                <Button
                  variant="secondary"
                  size="xs"
                  disabled={isSaving}
                  onClick={() => void openAndFetchModels()}
                >
                  <RefreshCw className="h-3 w-3" />
                  拉取模型
                </Button>
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={isSaving}
                  onClick={() => setAddingManualModel(v => !v)}
                >
                  <Plus className="h-3 w-3" />
                  手动添加
                </Button>
              </div>
            </div>

            {/* Inline Manual Model Add */}
            {addingManualModel ? (
              <div className="flex items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)]/70 p-2">
                <input
                  type="text"
                  autoFocus
                  value={manualModelInput}
                  onChange={e => setManualModelInput(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleAddManualModel();
                    } else if (e.key === 'Escape') {
                      setAddingManualModel(false);
                    }
                  }}
                  placeholder="输入模型 ID（如 qwen3-max / ep-xxxx），回车添加…"
                  className="h-8 flex-1 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-card)] px-2.5 font-mono text-[12px] text-[var(--text-primary)] placeholder:font-sans placeholder:text-[var(--text-muted)] focus:border-[var(--brand)] focus:outline-none"
                />
                <Button
                  variant="primary"
                  size="xs"
                  disabled={!manualModelInput.trim() || isSaving}
                  onClick={() => void handleAddManualModel()}
                >
                  添加
                </Button>
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => {
                    setAddingManualModel(false);
                    setManualModelInput('');
                  }}
                >
                  取消
                </Button>
              </div>
            ) : null}

            {/* Model Filter Search when list is long */}
            {selectedProvider.models.length > 6 ? (
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                <input
                  type="text"
                  value={modelQuery}
                  onChange={e => setModelQuery(e.target.value)}
                  placeholder="筛选已添加模型…"
                  className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)]/60 pl-8 pr-3 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--brand)] focus:bg-[var(--surface-card)] focus:outline-none"
                />
              </div>
            ) : null}

            {/* Model Rows */}
            <div className="divide-y divide-[var(--border-subtle)] overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)]/40 max-h-[300px] overflow-y-auto">
              {filteredModels.length === 0 ? (
                <div className="flex flex-col items-center justify-center gap-2 py-8 text-center">
                  <span className="text-[12px] text-[var(--text-muted)]">
                    {modelQuery ? '未找到匹配模型' : '暂无已添加模型'}
                  </span>
                  {!modelQuery ? (
                    <Button
                      variant="secondary"
                      size="xs"
                      onClick={() => void openAndFetchModels()}
                    >
                      <RefreshCw className="h-3 w-3" />
                      从服务商拉取模型
                    </Button>
                  ) : null}
                </div>
              ) : (
                filteredModels.map(modelId => {
                  const isActiveModel =
                    selectedProvider.id === activeProviderId && settings.llm.model === modelId;
                  const caps = inferBadgeCaps(modelId);
                  const testKey = `${selectedProvider.id}::${modelId}`;
                  const testRes = modelTestMap[testKey];
                  const isTestingThis = testingModelKey === testKey;

                  return (
                    <div
                      key={modelId}
                      className={cn(
                        'group flex items-center justify-between gap-2 px-3 py-2 transition-colors hover:bg-[var(--surface-hover)]/50',
                        isActiveModel && 'bg-[var(--brand-soft)]/45'
                      )}
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          className={cn(
                            'truncate font-mono text-[12.5px]',
                            isActiveModel
                              ? 'font-semibold text-[var(--brand)]'
                              : 'text-[var(--text-primary)]'
                          )}
                        >
                          {modelId}
                        </span>
                        {caps.includes('vision') ? (
                          <HelpTip content="支持视觉/多模态理解">
                            <span className="inline-flex items-center gap-0.5 rounded bg-violet-500/10 px-1.5 py-0.5 text-[10px] font-medium text-violet-600 dark:text-violet-300">
                              <Eye className="h-2.5 w-2.5" />
                              视觉
                            </span>
                          </HelpTip>
                        ) : null}
                        {caps.includes('reasoning') ? (
                          <HelpTip content="深度推理模型">
                            <span className="inline-flex items-center gap-0.5 rounded bg-amber-500/12 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                              <Brain className="h-2.5 w-2.5" />
                              推理
                            </span>
                          </HelpTip>
                        ) : null}
                        {testRes ? (
                          <HelpTip content={testRes.detail || testRes.message}>
                            <span
                              className={cn(
                                'rounded px-1.5 py-0.5 font-mono text-[10px] tabular-nums',
                                testRes.ok
                                  ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                                  : 'bg-rose-500/12 text-rose-600 dark:text-rose-400'
                              )}
                            >
                              {testRes.ok ? `${testRes.latencyMs}ms` : '失败'}
                            </span>
                          </HelpTip>
                        ) : null}
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
                        {isActiveModel ? (
                          <span className="inline-flex items-center gap-1 rounded-md bg-[var(--brand-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--brand)]">
                            <Check className="h-3 w-3" />
                            使用中
                          </span>
                        ) : (
                          <Button
                            variant="ghost"
                            size="xs"
                            disabled={isSaving}
                            onClick={() => void activateProviderModel(selectedProvider, modelId)}
                            className="h-6 px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--brand-soft)] hover:text-[var(--brand)]"
                          >
                            启用
                          </Button>
                        )}

                        <HelpTip content="测试该模型连通性">
                          <button
                            type="button"
                            disabled={testingModelKey !== null || isSaving}
                            onClick={() => void handleTestModel(selectedProvider, modelId)}
                            className="rounded-md p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
                          >
                            {isTestingThis ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--brand)]" />
                            ) : (
                              <Zap className="h-3.5 w-3.5" />
                            )}
                          </button>
                        </HelpTip>

                        {!isActiveModel ? (
                          <HelpTip content="从列表移除">
                            <button
                              type="button"
                              disabled={isSaving}
                              onClick={() => void handleRemoveModel(modelId)}
                              className="rounded-md p-1 text-[var(--text-muted)] opacity-0 transition-opacity hover:bg-rose-500/10 hover:text-rose-500 group-hover:opacity-100 focus:opacity-100"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </HelpTip>
                        ) : null}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Cherry Studio Style Fetch & Manage Models Dialog */}
      <Dialog open={fetchDialogOpen} onOpenChange={setFetchDialogOpen}>
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>拉取模型 · {selectedProvider.name}</DialogTitle>
            <DialogDescription>
              点击「+」将模型添加到服务商列表，或点击「立即使用」直接切换。
            </DialogDescription>
          </DialogHeader>

          <div className="mt-3 space-y-3">
            {/* Search & Refresh */}
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                <input
                  type="text"
                  value={fetchSearch}
                  onChange={e => setFetchSearch(e.target.value)}
                  placeholder="搜索模型 ID…"
                  className="h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-canvas)] pl-8 pr-3 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--brand)] focus:bg-[var(--surface-card)] focus:outline-none"
                />
              </div>
              <Button
                variant="secondary"
                size="md"
                disabled={fetchingModels}
                onClick={() => void triggerFetchModels()}
              >
                {fetchingModels ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                重新拉取
              </Button>
            </div>

            {/* Category Filter Pills */}
            {fetchedModels.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { id: 'all', label: `全部 (${fetchedModels.length})` },
                    {
                      id: 'chat',
                      label: `对话 (${fetchedModels.filter(m => m.kind === 'chat').length})`
                    },
                    {
                      id: 'vision',
                      label: `视觉 (${fetchedModels.filter(m => m.capabilities.includes('vision')).length})`
                    },
                    {
                      id: 'reasoning',
                      label: `推理 (${fetchedModels.filter(m => m.capabilities.includes('reasoning')).length})`
                    },
                    {
                      id: 'other',
                      label: `向量/重排 (${fetchedModels.filter(m => m.kind !== 'chat').length})`
                    }
                  ] as const
                ).map(tab => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setFetchFilter(tab.id)}
                    className={cn(
                      'rounded-lg px-2.5 py-1 text-[11.5px] font-medium transition-colors',
                      fetchFilter === tab.id
                        ? 'bg-[var(--brand-soft)] text-[var(--brand)]'
                        : 'bg-[var(--surface-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    )}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            ) : null}

            {/* Results List */}
            <div className="max-h-[340px] min-h-[180px] overflow-y-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)]/50">
              {fetchingModels ? (
                <div className="flex h-[180px] items-center justify-center gap-2 text-xs text-[var(--text-muted)]">
                  <Loader2 className="h-4 w-4 animate-spin text-[var(--brand)]" />
                  <span>正在从 {selectedProvider.name} 拉取模型列表…</span>
                </div>
              ) : fetchError ? (
                <div className="flex h-[180px] flex-col items-center justify-center gap-2 px-4 text-center">
                  <span className="text-xs font-medium text-rose-600 dark:text-rose-400">
                    {fetchError}
                  </span>
                  <span className="text-[11px] text-[var(--text-muted)]">
                    部分厂商不支持 /models 接口时，可关闭弹窗直接点击「手动添加」。
                  </span>
                </div>
              ) : filteredFetchedModels.length === 0 ? (
                <div className="flex h-[180px] items-center justify-center text-xs text-[var(--text-muted)]">
                  没有符合条件的模型
                </div>
              ) : (
                <div className="divide-y divide-[var(--border-subtle)]">
                  {filteredFetchedModels.map(item => {
                    const added = selectedProvider.models.includes(item.id);
                    const isActive =
                      selectedProvider.id === activeProviderId && settings.llm.model === item.id;
                    return (
                      <div
                        key={item.id}
                        className="flex items-center justify-between gap-2 px-3 py-2 hover:bg-[var(--surface-hover)]/50"
                      >
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className="truncate font-mono text-[12px] text-[var(--text-primary)]">
                            {item.id}
                          </span>
                          {item.capabilities.includes('vision') ? (
                            <span className="rounded bg-violet-500/10 px-1.5 py-0.5 text-[10px] text-violet-600 dark:text-violet-300">
                              视觉
                            </span>
                          ) : null}
                          {item.capabilities.includes('reasoning') ? (
                            <span className="rounded bg-amber-500/12 px-1.5 py-0.5 text-[10px] text-amber-700 dark:text-amber-300">
                              推理
                            </span>
                          ) : null}
                          {item.kind === 'embedding' ? (
                            <span className="rounded bg-sky-500/10 px-1.5 py-0.5 text-[10px] text-sky-600 dark:text-sky-300">
                              向量
                            </span>
                          ) : null}
                          {item.kind === 'rerank' ? (
                            <span className="rounded bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-600 dark:text-emerald-300">
                              重排
                            </span>
                          ) : null}
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          {item.kind === 'chat' && !isActive ? (
                            <Button
                              variant="ghost"
                              size="xs"
                              disabled={isSaving}
                              onClick={async () => {
                                await activateProviderModel(selectedProvider, item.id);
                                setFetchDialogOpen(false);
                              }}
                              className="h-6 px-2 text-[11px] text-[var(--brand)] hover:bg-[var(--brand-soft)]"
                            >
                              立即使用
                            </Button>
                          ) : isActive ? (
                            <span className="text-[11px] font-medium text-[var(--brand)]">
                              使用中
                            </span>
                          ) : null}

                          <button
                            type="button"
                            disabled={isSaving}
                            onClick={() => void handleToggleFetchedModel(item.id)}
                            className={cn(
                              'pressable inline-flex h-6 w-6 items-center justify-center rounded-md border transition-colors',
                              added
                                ? 'border-emerald-500/30 bg-emerald-500/12 text-emerald-600 dark:text-emerald-300'
                                : 'border-[var(--border-strong)] bg-[var(--surface-card)] text-[var(--text-secondary)] hover:border-[var(--brand)] hover:text-[var(--brand)]'
                            )}
                            title={added ? '移出列表' : '添加到列表'}
                          >
                            {added ? <Check className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          <DialogFooter className="mt-3 flex items-center justify-between sm:justify-between">
            <span className="text-[11.5px] text-[var(--text-muted)]">
              已启用 {selectedProvider.models.length} 个模型
            </span>
            <Button variant="primary" size="sm" onClick={() => setFetchDialogOpen(false)}>
              完成
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Add Custom Provider Dialog */}
      <Dialog open={addProviderOpen} onOpenChange={setAddProviderOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>添加自定义服务商</DialogTitle>
            <DialogDescription>
              接入任意 OpenAI 兼容网关（如 New API、One API、自建 vLLM / LiteLLM 等）。
            </DialogDescription>
          </DialogHeader>

          <div className="mt-3 space-y-3">
            <label className="block space-y-1">
              <span className="text-[12px] font-medium text-[var(--text-primary)]">服务商名称</span>
              <input
                type="text"
                autoFocus
                value={newProvName}
                onChange={e => setNewProvName(e.target.value)}
                placeholder="例如：公司 New API 网关"
                className={SETTING_INPUT_CLASS}
              />
            </label>

            <label className="block space-y-1">
              <span className="text-[12px] font-medium text-[var(--text-primary)]">Base URL</span>
              <input
                type="text"
                value={newProvUrl}
                onChange={e => setNewProvUrl(e.target.value)}
                placeholder="https://api.example.com/v1"
                className={SETTING_INPUT_CLASS}
              />
            </label>

            <label className="block space-y-1">
              <span className="text-[12px] font-medium text-[var(--text-primary)]">
                API Key（可选）
              </span>
              <input
                type="password"
                autoComplete="new-password"
                value={newProvKey}
                onChange={e => setNewProvKey(e.target.value)}
                placeholder="sk-..."
                className={cn(SETTING_INPUT_CLASS, 'font-mono text-[12.5px]')}
              />
            </label>

            <label className="block space-y-1">
              <span className="text-[12px] font-medium text-[var(--text-primary)]">
                初始模型 ID（可选，添加后也可一键拉取）
              </span>
              <input
                type="text"
                value={newProvModel}
                onChange={e => setNewProvModel(e.target.value)}
                placeholder="例如：gpt-4o"
                className={cn(SETTING_INPUT_CLASS, 'font-mono text-[12.5px]')}
              />
            </label>
          </div>

          <DialogFooter className="mt-4">
            <Button variant="ghost" size="sm" onClick={() => setAddProviderOpen(false)}>
              取消
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={!newProvName.trim() || !newProvUrl.trim() || isSaving}
              onClick={() => void handleCreateCustomProvider()}
            >
              添加服务商
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
