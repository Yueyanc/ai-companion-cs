import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const EnvSchema = z.object({
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().min(0).max(65535).default(3800),
  WEB_DIST_DIR: z.string().default(''),
  ADMIN_USERNAME: z.string().default('admin'),
  ADMIN_PASSWORD: z.string().default('Ht123456!'),
  SESSION_SECRET: z.string().default(''),
  DATABASE_URL: z.string().default('pglite://./data/pglite'),
  EMBEDDING_DIMENSIONS: z.coerce.number().int().min(16).max(3072).default(1024),

  LLM_BASE_URL: z.string().default('https://api.deepseek.com/v1'),
  LLM_API_KEY: z.string().default(''),
  LLM_MODEL: z.string().default('deepseek-chat'),

  EMBEDDING_BASE_URL: z.string().default('https://api.siliconflow.cn/v1'),
  EMBEDDING_API_KEY: z.string().default(''),
  EMBEDDING_MODEL: z.string().default('Qwen/Qwen3-Embedding-4B'),

  RERANK_BASE_URL: z.string().default('https://api.siliconflow.cn/v1'),
  RERANK_API_KEY: z.string().default(''),
  RERANK_MODEL: z.string().default('Qwen/Qwen3-Reranker-4B'),

  FEISHU_MODE: z.enum(['auto', 'openapi', 'lark-cli', 'disabled']).default('auto'),
  FEISHU_LARK_CLI_PROFILE: z.string().default('brain'),
  FEISHU_APP_ID: z.string().default(''),
  FEISHU_APP_SECRET: z.string().default(''),
  FEISHU_ALERT_CHAT_ID: z.string().default(''),

  WECOM_CORP_ID: z.string().default(''),
  WECOM_KF_SECRET: z.string().default(''),
  WECOM_KF_TOKEN: z.string().default(''),
  WECOM_KF_ENCODING_AES_KEY: z.string().default(''),
  WECOM_DEFAULT_OPEN_KFID: z.string().default(''),
  WECOM_DEFAULT_SERVICER_USERID: z.string().default(''),
  WECOM_DEBOUNCE_MS: z.coerce.number().int().min(0).max(15000).default(2800),

  LANGFUSE_PUBLIC_KEY: z.string().default(''),
  LANGFUSE_SECRET_KEY: z.string().default(''),
  LANGFUSE_BASE_URL: z.string().default(''),

  AGENT_BRAND_NAME: z.string().default('绘唐 / 漫像工坊'),
  AGENT_CUSTOM_SYSTEM_PROMPT: z.string().default(''),
  AGENT_EXTRA_HANDOFF_KEYWORDS: z.string().default(''),

  APP_VERSION: z.string().default('v1.0.0'),
  APP_COMMIT_SHA: z.string().default('local'),
  APP_BUILD_DATE: z.string().default(''),
  APP_BUILD_TYPE: z.enum(['release', 'source']).default('source'),
  APP_GITHUB_REPO: z.string().default('Yueyanc/ai-companion-cs'),
  OPS_DATA_DIR: z.string().default('')
});

export interface ServerConfig {
  host: string;
  port: number;
  webDistDir: string | null;
  adminUsername: string;
  adminPassword: string;
  sessionSecret: string;
  databaseUrl: string;
  embeddingDimensions: number;
  llm: {
    baseUrl: string;
    apiKey: string;
    model: string;
  };
  embedding: {
    baseUrl: string;
    apiKey: string;
    model: string;
    dimensions: number;
  };
  rerank: {
    baseUrl: string;
    apiKey: string;
    model: string;
  };
  feishu: {
    mode: 'auto' | 'openapi' | 'lark-cli' | 'disabled';
    larkCliProfile: string;
    appId: string;
    appSecret: string;
    alertChatId: string;
  };
  wecom: {
    corpId: string;
    kfSecret: string;
    token: string;
    encodingAesKey: string;
    defaultOpenKfId: string;
    defaultServicerUserId: string;
    debounceMs: number;
  };
  langfuse: {
    publicKey: string;
    secretKey: string;
    baseUrl: string;
  };
  agent: {
    brandName: string;
    customSystemPrompt: string;
    extraHandoffKeywords: string;
  };
  build: {
    version: string;
    commitSha: string;
    buildDate: string;
    buildType: 'release' | 'source';
    githubRepo: string;
    opsDataDir: string | null;
  };
}

export function loadServerConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const parsed = EnvSchema.parse(env);
  const currentDir = dirname(fileURLToPath(import.meta.url));
  const defaultWebDist = resolve(currentDir, '../../web/dist');
  const candidateWebDist = parsed.WEB_DIST_DIR ? resolve(parsed.WEB_DIST_DIR) : defaultWebDist;

  return {
    host: parsed.HOST,
    port: parsed.PORT,
    webDistDir: existsSync(candidateWebDist) ? candidateWebDist : null,
    adminUsername: parsed.ADMIN_USERNAME.trim() || 'admin',
    adminPassword: parsed.ADMIN_PASSWORD.trim() || 'Ht123456!',
    sessionSecret: parsed.SESSION_SECRET.trim(),
    databaseUrl: parsed.DATABASE_URL.trim(),
    embeddingDimensions: parsed.EMBEDDING_DIMENSIONS,
    llm: {
      baseUrl: parsed.LLM_BASE_URL.trim().replace(/\/+$/, ''),
      apiKey: parsed.LLM_API_KEY.trim(),
      model: parsed.LLM_MODEL.trim() || 'deepseek-chat'
    },
    embedding: {
      baseUrl: parsed.EMBEDDING_BASE_URL.trim().replace(/\/+$/, ''),
      apiKey: parsed.EMBEDDING_API_KEY.trim(),
      model: parsed.EMBEDDING_MODEL.trim() || 'Qwen/Qwen3-Embedding-4B',
      dimensions: parsed.EMBEDDING_DIMENSIONS
    },
    rerank: {
      baseUrl: parsed.RERANK_BASE_URL.trim().replace(/\/+$/, ''),
      apiKey: parsed.RERANK_API_KEY.trim(),
      model: parsed.RERANK_MODEL.trim() || 'Qwen/Qwen3-Reranker-4B'
    },
    feishu: {
      mode: parsed.FEISHU_MODE,
      larkCliProfile: parsed.FEISHU_LARK_CLI_PROFILE.trim() || 'brain',
      appId: parsed.FEISHU_APP_ID.trim(),
      appSecret: parsed.FEISHU_APP_SECRET.trim(),
      alertChatId: parsed.FEISHU_ALERT_CHAT_ID.trim()
    },
    wecom: {
      corpId: parsed.WECOM_CORP_ID.trim(),
      kfSecret: parsed.WECOM_KF_SECRET.trim(),
      token: parsed.WECOM_KF_TOKEN.trim(),
      encodingAesKey: parsed.WECOM_KF_ENCODING_AES_KEY.trim(),
      defaultOpenKfId: parsed.WECOM_DEFAULT_OPEN_KFID.trim(),
      defaultServicerUserId: parsed.WECOM_DEFAULT_SERVICER_USERID.trim(),
      debounceMs: parsed.WECOM_DEBOUNCE_MS
    },
    langfuse: {
      publicKey: parsed.LANGFUSE_PUBLIC_KEY.trim(),
      secretKey: parsed.LANGFUSE_SECRET_KEY.trim(),
      baseUrl: parsed.LANGFUSE_BASE_URL.trim()
    },
    agent: {
      brandName: parsed.AGENT_BRAND_NAME.trim() || '绘唐 / 漫像工坊',
      customSystemPrompt: parsed.AGENT_CUSTOM_SYSTEM_PROMPT.trim(),
      extraHandoffKeywords: parsed.AGENT_EXTRA_HANDOFF_KEYWORDS.trim()
    },
    build: {
      version: parsed.APP_VERSION.trim() || 'v1.0.0',
      commitSha: parsed.APP_COMMIT_SHA.trim() || 'local',
      buildDate: parsed.APP_BUILD_DATE.trim() || new Date().toISOString(),
      buildType: parsed.APP_BUILD_TYPE,
      githubRepo: parsed.APP_GITHUB_REPO.trim() || 'Yueyanc/ai-companion-cs',
      opsDataDir: parsed.OPS_DATA_DIR.trim()
        ? resolve(parsed.OPS_DATA_DIR.trim())
        : resolve(process.cwd(), 'data')
    }
  };
}
