import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { FollowupRepository } from '@companion/db';
import type {
  RuntimeSettingsView,
  SecretFieldStatus,
  SettingsTestKind,
  SettingsTestResult,
  UpdateRuntimeSettingsInput
} from '@companion/protocol';
import { generateText } from 'ai';
import { callRerankApi, type EmbeddingAndRerankClient } from '../ai/embedding-rerank.js';
import type { FeishuSyncClient } from '../channels/feishu-sync-client.js';
import type { WeComKfClient } from '../channels/wecom-kf-client.js';
import type { ServerConfig } from '../config.js';

const SETTINGS_KV_KEY = 'system:runtime_settings';

interface StoredRuntimeOverrides {
  llm?: {
    baseUrl?: string;
    model?: string;
    apiKey?: string;
  };
  embedding?: {
    baseUrl?: string;
    model?: string;
    apiKey?: string;
  };
  rerank?: {
    baseUrl?: string;
    model?: string;
    apiKey?: string;
  };
  feishu?: {
    mode?: 'auto' | 'openapi' | 'lark-cli' | 'disabled';
    larkCliProfile?: string;
    appId?: string;
    appSecret?: string;
    alertChatId?: string;
  };
  wecom?: {
    corpId?: string;
    kfSecret?: string;
    token?: string;
    encodingAesKey?: string;
    defaultOpenKfId?: string;
    defaultServicerUserId?: string;
    debounceMs?: number;
  };
  agent?: {
    brandName?: string;
    customSystemPrompt?: string;
    extraHandoffKeywords?: string;
  };
  updatedAt?: string;
}

interface EnvBaseline {
  llm: ServerConfig['llm'];
  embedding: ServerConfig['embedding'];
  rerank: ServerConfig['rerank'];
  feishu: ServerConfig['feishu'];
  wecom: ServerConfig['wecom'];
  agent: ServerConfig['agent'];
}

export function maskSecret(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (trimmed.length >= 10) {
    return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
  }
  if (trimmed.length >= 6) {
    return `${trimmed.slice(0, 2)}••••${trimmed.slice(-2)}`;
  }
  return '••••';
}

function normalizeUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

function buildSecretStatus(uiValue: string | undefined, envValue: string): SecretFieldStatus {
  if (uiValue && uiValue.trim()) {
    return { configured: true, masked: maskSecret(uiValue), source: 'ui' };
  }
  if (envValue && envValue.trim()) {
    return { configured: true, masked: maskSecret(envValue), source: 'env' };
  }
  return { configured: false, masked: '', source: 'none' };
}

function mergeSecretOverride<T extends Record<string, unknown>, K extends keyof T>(
  target: T,
  key: K,
  incoming: string | null | undefined
): void {
  if (incoming === undefined) return;
  if (incoming === null || incoming.trim() === '') {
    delete target[key];
    return;
  }
  target[key] = incoming.trim() as T[K];
}

export class SettingsManager {
  private readonly envBaseline: EnvBaseline;
  private overrides: StoredRuntimeOverrides = {};

  constructor(
    private readonly config: ServerConfig,
    private readonly followupRepo: FollowupRepository,
    private readonly deps: {
      embedder: EmbeddingAndRerankClient;
      feishuClient: FeishuSyncClient;
      wecomClient: WeComKfClient;
      onApplied: () => void;
    }
  ) {
    this.envBaseline = {
      llm: { ...config.llm },
      embedding: { ...config.embedding },
      rerank: { ...config.rerank },
      feishu: { ...config.feishu },
      wecom: { ...config.wecom },
      agent: { ...config.agent }
    };
  }

  async hydrateFromDb(): Promise<void> {
    const raw = await this.followupRepo.getCursor(SETTINGS_KV_KEY);
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as StoredRuntimeOverrides;
      if (parsed && typeof parsed === 'object') {
        this.overrides = parsed;
        this.applyToLiveConfig();
      }
    } catch {
      // Ignore corrupt persisted settings and keep env baseline
    }
  }

  getMaskedView(): RuntimeSettingsView {
    return {
      llm: {
        baseUrl: this.config.llm.baseUrl,
        model: this.config.llm.model,
        apiKey: buildSecretStatus(this.overrides.llm?.apiKey, this.envBaseline.llm.apiKey)
      },
      embedding: {
        baseUrl: this.config.embedding.baseUrl,
        model: this.config.embedding.model,
        dimensions: this.config.embedding.dimensions,
        apiKey: buildSecretStatus(
          this.overrides.embedding?.apiKey,
          this.envBaseline.embedding.apiKey
        )
      },
      rerank: {
        baseUrl: this.config.rerank.baseUrl,
        model: this.config.rerank.model,
        apiKey: buildSecretStatus(this.overrides.rerank?.apiKey, this.envBaseline.rerank.apiKey)
      },
      feishu: {
        mode: this.config.feishu.mode,
        larkCliProfile: this.config.feishu.larkCliProfile,
        appId: this.config.feishu.appId,
        appSecret: buildSecretStatus(
          this.overrides.feishu?.appSecret,
          this.envBaseline.feishu.appSecret
        ),
        alertChatId: this.config.feishu.alertChatId
      },
      wecom: {
        corpId: this.config.wecom.corpId,
        kfSecret: buildSecretStatus(
          this.overrides.wecom?.kfSecret,
          this.envBaseline.wecom.kfSecret
        ),
        token: buildSecretStatus(this.overrides.wecom?.token, this.envBaseline.wecom.token),
        encodingAesKey: buildSecretStatus(
          this.overrides.wecom?.encodingAesKey,
          this.envBaseline.wecom.encodingAesKey
        ),
        defaultOpenKfId: this.config.wecom.defaultOpenKfId,
        defaultServicerUserId: this.config.wecom.defaultServicerUserId,
        debounceMs: this.config.wecom.debounceMs
      },
      agent: {
        brandName: this.config.agent.brandName,
        customSystemPrompt: this.config.agent.customSystemPrompt,
        extraHandoffKeywords: this.config.agent.extraHandoffKeywords
      },
      updatedAt: this.overrides.updatedAt ?? null
    };
  }

  async updateSettings(input: UpdateRuntimeSettingsInput): Promise<RuntimeSettingsView> {
    if (input.llm) {
      const target = (this.overrides.llm ??= {});
      if (input.llm.baseUrl !== undefined) target.baseUrl = normalizeUrl(input.llm.baseUrl);
      if (input.llm.model !== undefined) target.model = input.llm.model.trim();
      mergeSecretOverride(target, 'apiKey', input.llm.apiKey);
    }

    if (input.embedding) {
      const target = (this.overrides.embedding ??= {});
      if (input.embedding.baseUrl !== undefined) {
        target.baseUrl = normalizeUrl(input.embedding.baseUrl);
      }
      if (input.embedding.model !== undefined) target.model = input.embedding.model.trim();
      mergeSecretOverride(target, 'apiKey', input.embedding.apiKey);
    }

    if (input.rerank) {
      const target = (this.overrides.rerank ??= {});
      if (input.rerank.baseUrl !== undefined) {
        target.baseUrl = normalizeUrl(input.rerank.baseUrl);
      }
      if (input.rerank.model !== undefined) target.model = input.rerank.model.trim();
      mergeSecretOverride(target, 'apiKey', input.rerank.apiKey);
    }

    if (input.feishu) {
      const target = (this.overrides.feishu ??= {});
      if (input.feishu.mode !== undefined) target.mode = input.feishu.mode;
      if (input.feishu.larkCliProfile !== undefined) {
        target.larkCliProfile = input.feishu.larkCliProfile.trim();
      }
      if (input.feishu.appId !== undefined) target.appId = input.feishu.appId.trim();
      if (input.feishu.alertChatId !== undefined) {
        target.alertChatId = input.feishu.alertChatId.trim();
      }
      mergeSecretOverride(target, 'appSecret', input.feishu.appSecret);
    }

    if (input.wecom) {
      const target = (this.overrides.wecom ??= {});
      if (input.wecom.corpId !== undefined) target.corpId = input.wecom.corpId.trim();
      if (input.wecom.defaultOpenKfId !== undefined) {
        target.defaultOpenKfId = input.wecom.defaultOpenKfId.trim();
      }
      if (input.wecom.defaultServicerUserId !== undefined) {
        target.defaultServicerUserId = input.wecom.defaultServicerUserId.trim();
      }
      if (input.wecom.debounceMs !== undefined) target.debounceMs = input.wecom.debounceMs;
      mergeSecretOverride(target, 'kfSecret', input.wecom.kfSecret);
      mergeSecretOverride(target, 'token', input.wecom.token);
      mergeSecretOverride(target, 'encodingAesKey', input.wecom.encodingAesKey);
    }

    if (input.agent) {
      const target = (this.overrides.agent ??= {});
      if (input.agent.brandName !== undefined) target.brandName = input.agent.brandName.trim();
      if (input.agent.customSystemPrompt !== undefined) {
        target.customSystemPrompt = input.agent.customSystemPrompt.trim();
      }
      if (input.agent.extraHandoffKeywords !== undefined) {
        target.extraHandoffKeywords = input.agent.extraHandoffKeywords.trim();
      }
    }

    this.overrides.updatedAt = new Date().toISOString();
    this.applyToLiveConfig();
    await this.followupRepo.setCursor(SETTINGS_KV_KEY, JSON.stringify(this.overrides));
    return this.getMaskedView();
  }

  private applyToLiveConfig(): void {
    const o = this.overrides;
    const e = this.envBaseline;

    this.config.llm.baseUrl = o.llm?.baseUrl || e.llm.baseUrl;
    this.config.llm.model = o.llm?.model || e.llm.model;
    this.config.llm.apiKey = o.llm?.apiKey ?? e.llm.apiKey;

    this.config.embedding.baseUrl = o.embedding?.baseUrl || e.embedding.baseUrl;
    this.config.embedding.model = o.embedding?.model || e.embedding.model;
    this.config.embedding.apiKey = o.embedding?.apiKey ?? e.embedding.apiKey;

    this.config.rerank.baseUrl = o.rerank?.baseUrl || e.rerank.baseUrl;
    this.config.rerank.model = o.rerank?.model || e.rerank.model;
    this.config.rerank.apiKey = o.rerank?.apiKey ?? e.rerank.apiKey;

    this.config.feishu.mode = o.feishu?.mode ?? e.feishu.mode;
    this.config.feishu.larkCliProfile =
      o.feishu?.larkCliProfile !== undefined && o.feishu.larkCliProfile !== ''
        ? o.feishu.larkCliProfile
        : e.feishu.larkCliProfile;
    this.config.feishu.appId = o.feishu?.appId !== undefined ? o.feishu.appId : e.feishu.appId;
    this.config.feishu.appSecret = o.feishu?.appSecret ?? e.feishu.appSecret;
    this.config.feishu.alertChatId =
      o.feishu?.alertChatId !== undefined ? o.feishu.alertChatId : e.feishu.alertChatId;

    this.config.wecom.corpId = o.wecom?.corpId !== undefined ? o.wecom.corpId : e.wecom.corpId;
    this.config.wecom.kfSecret = o.wecom?.kfSecret ?? e.wecom.kfSecret;
    this.config.wecom.token = o.wecom?.token ?? e.wecom.token;
    this.config.wecom.encodingAesKey = o.wecom?.encodingAesKey ?? e.wecom.encodingAesKey;
    this.config.wecom.defaultOpenKfId =
      o.wecom?.defaultOpenKfId !== undefined ? o.wecom.defaultOpenKfId : e.wecom.defaultOpenKfId;
    this.config.wecom.defaultServicerUserId =
      o.wecom?.defaultServicerUserId !== undefined
        ? o.wecom.defaultServicerUserId
        : e.wecom.defaultServicerUserId;
    this.config.wecom.debounceMs = o.wecom?.debounceMs ?? e.wecom.debounceMs;

    this.config.agent.brandName =
      o.agent?.brandName !== undefined && o.agent.brandName !== ''
        ? o.agent.brandName
        : e.agent.brandName;
    this.config.agent.customSystemPrompt =
      o.agent?.customSystemPrompt !== undefined
        ? o.agent.customSystemPrompt
        : e.agent.customSystemPrompt;
    this.config.agent.extraHandoffKeywords =
      o.agent?.extraHandoffKeywords !== undefined
        ? o.agent.extraHandoffKeywords
        : e.agent.extraHandoffKeywords;

    this.deps.onApplied();
  }

  async testConnection(kind: SettingsTestKind): Promise<SettingsTestResult> {
    const started = Date.now();
    try {
      if (kind === 'llm') {
        if (!this.config.llm.apiKey || !this.config.llm.baseUrl) {
          return {
            ok: false,
            latencyMs: 0,
            message: '请先填写并保存 LLM API Key 与 Base URL'
          };
        }
        const provider = createOpenAICompatible({
          name: 'companion-llm-test',
          baseURL: this.config.llm.baseUrl,
          apiKey: this.config.llm.apiKey
        });
        const res = await generateText({
          model: provider(this.config.llm.model),
          prompt: '请只回复 OK',
          maxOutputTokens: 16,
          temperature: 0,
          abortSignal: AbortSignal.timeout(15_000)
        });
        return {
          ok: true,
          latencyMs: Date.now() - started,
          message: `大模型连接成功（${this.config.llm.model}）`,
          detail: `模型回复：${res.text.trim().slice(0, 60) || 'OK'}`
        };
      }

      if (kind === 'embedding') {
        if (!this.deps.embedder.isEmbeddingApiConfigured()) {
          return {
            ok: false,
            latencyMs: 0,
            message: '请先填写并保存 Embedding API Key（未配置时使用离线兜底向量）'
          };
        }
        const vec = await this.deps.embedder.embedOne('绘唐漫像工坊拉新陪跑连通性测试');
        return {
          ok: true,
          latencyMs: Date.now() - started,
          message: `Embedding 向量接口连通成功（输出 ${vec.length} 维）`,
          detail: this.config.embedding.model
        };
      }

      if (kind === 'rerank') {
        if (!this.deps.embedder.isRerankApiConfigured()) {
          return {
            ok: false,
            latencyMs: 0,
            message: '请先填写并保存 Rerank API Key'
          };
        }
        const results = await callRerankApi({
          baseUrl: this.config.rerank.baseUrl,
          apiKey: this.config.rerank.apiKey,
          model: this.config.rerank.model,
          query: 'CapCut海外拉新怎么报备',
          documents: ['CapCut海外剪辑拉新报备与回填操作教程', '今天下午开会讨论行政制度'],
          topN: 2,
          signal: AbortSignal.timeout(15_000)
        });
        const top = results[0];
        return {
          ok: true,
          latencyMs: Date.now() - started,
          message: `Rerank 重排接口连通成功（${this.config.rerank.model}）`,
          detail:
            top != null
              ? `最相关文档得分：${Number(top.relevance_score ?? top.score ?? 0).toFixed(4)}`
              : undefined
        };
      }

      if (kind === 'feishu_alert') {
        const res = await this.deps.feishuClient.sendOpsAlert(
          `🔔 【${this.config.agent.brandName}】中控台连通性测试：飞书运维告警通道已就绪！`
        );
        return {
          ok: res.ok,
          latencyMs: Date.now() - started,
          message: res.ok ? '测试告警已成功发送至飞书群' : res.error || '飞书告警发送失败'
        };
      }

      if (kind === 'wecom_token') {
        if (!this.deps.wecomClient.isConfigured()) {
          return {
            ok: false,
            latencyMs: 0,
            message: '请先填写并保存企业微信 CorpID 与微信客服 Secret'
          };
        }
        await this.deps.wecomClient.testAccessToken();
        return {
          ok: true,
          latencyMs: Date.now() - started,
          message: '企业微信「微信客服」凭据验证通过，已成功获取 access_token'
        };
      }

      return { ok: false, latencyMs: 0, message: '未知的检测类型' };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        message: err instanceof Error ? err.message : '连接测试失败'
      };
    }
  }
}
