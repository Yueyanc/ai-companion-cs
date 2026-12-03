import { createHash, randomUUID } from 'node:crypto';

export interface EmbeddingConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  dimensions: number;
}

export interface RerankConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface MultimodalContentPart {
  text?: string;
  image?: string;
  video?: string;
  multi_images?: string[];
}

export function isDashScopeMultimodalEmbedding(baseUrl: string, model: string): boolean {
  return (
    /\/multimodal-embedding/i.test(baseUrl) ||
    /(?:vl-embedding|embedding-vision)/i.test(model)
  );
}

export function isDashScopeMultimodalRerank(baseUrl: string, model: string): boolean {
  return /\/services\/rerank\//i.test(baseUrl) || /vl-rerank/i.test(model);
}

function extractOrigin(rawBaseUrl: string): string {
  try {
    return new URL(rawBaseUrl).origin;
  } catch {
    return rawBaseUrl.trim().replace(/\/+$/, '');
  }
}

export function resolveDashScopeMultimodalEmbeddingEndpoint(rawBaseUrl: string): string {
  const base = rawBaseUrl.trim().replace(/\/+$/, '');
  if (/\/multimodal-embedding$/i.test(base)) return base;
  if (/\/api\/v1$/i.test(base)) {
    return `${base}/services/embeddings/multimodal-embedding/multimodal-embedding`;
  }
  return `${extractOrigin(base)}/api/v1/services/embeddings/multimodal-embedding/multimodal-embedding`;
}

export function resolveDashScopeUploadsEndpoint(rawBaseUrl: string): string {
  return `${extractOrigin(rawBaseUrl)}/api/v1/uploads`;
}

export function resolveRerankEndpoint(rawBaseUrl: string, model = ''): string {
  const base = rawBaseUrl.trim().replace(/\/+$/, '');
  if (isDashScopeMultimodalRerank(base, model)) {
    if (/\/text-rerank$/i.test(base)) return base;
    if (/\/api\/v1$/i.test(base)) {
      return `${base}/services/rerank/text-rerank/text-rerank`;
    }
    return `${extractOrigin(base)}/api/v1/services/rerank/text-rerank/text-rerank`;
  }
  if (/\/reranks?$/i.test(base)) return base;
  if (/dashscope|maas\.aliyuncs\.com/i.test(base)) {
    if (/\/compatible-api\/v1$/i.test(base)) return `${base}/reranks`;
    if (/\/compatible-mode\/v1$/i.test(base)) {
      return `${base.replace(/\/compatible-mode\/v1$/i, '/compatible-api/v1')}/reranks`;
    }
    if (/\/api\/v1$/i.test(base)) {
      return `${extractOrigin(base)}/compatible-api/v1/reranks`;
    }
  }
  return `${base}/rerank`;
}

export function extractRerankItems(
  json: Record<string, unknown>
): Array<{ index: number; relevance_score?: number; score?: number }> | null {
  const direct = json.results ?? json.data;
  if (Array.isArray(direct)) {
    return direct as Array<{ index: number; relevance_score?: number; score?: number }>;
  }
  const output = json.output as Record<string, unknown> | undefined;
  if (output && Array.isArray(output.results)) {
    return output.results as Array<{ index: number; relevance_score?: number; score?: number }>;
  }
  return null;
}

export async function callRerankApi(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  query: string;
  documents: string[];
  topN: number;
  signal?: AbortSignal;
}): Promise<Array<{ index: number; relevance_score?: number; score?: number }>> {
  const endpoint = resolveRerankEndpoint(params.baseUrl, params.model);
  const useDashScopeNative = isDashScopeMultimodalRerank(params.baseUrl, params.model);
  const body = useDashScopeNative
    ? {
        model: params.model,
        input: {
          query: { text: params.query },
          documents: params.documents.map(text => ({ text }))
        },
        parameters: {
          top_n: Math.min(params.topN, params.documents.length)
        }
      }
    : {
        model: params.model,
        query: params.query,
        documents: params.documents,
        top_n: Math.min(params.topN, params.documents.length)
      };

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(body),
    signal: params.signal
  });

  const json = (await res.json()) as Record<string, unknown>;
  const results = extractRerankItems(json);
  if (!res.ok || !results) {
    const errObj = json.error as { message?: string } | undefined;
    throw new Error(
      errObj?.message ||
        (typeof json.message === 'string' ? json.message : '') ||
        `Rerank API 请求失败 (${res.status})`
    );
  }
  return results;
}

function l2Normalize(vec: number[]): number[] {
  let normSq = 0;
  for (let i = 0; i < vec.length; i += 1) {
    const v = vec[i] ?? 0;
    normSq += v * v;
  }
  const norm = Math.sqrt(normSq);
  if (!norm) return vec;
  return vec.map(v => Number((v / norm).toFixed(6)));
}

/**
 * Deterministic CJK-bigram + ASCII token hash embedding used ONLY as an offline/dev
 * fallback when EMBEDDING_API_KEY is not configured. Ensures local dev & CI tests
 * exercise real pgvector cosine search seamlessly.
 */
export function buildDeterministicFallbackEmbedding(text: string, dimensions: number): number[] {
  const vec = new Float64Array(dimensions);
  const normalized = text.toLowerCase().replace(/\s+/g, ' ').trim();
  if (!normalized) {
    vec[0] = 1;
    return Array.from(vec);
  }

  const features: string[] = [];
  // Word tokens
  for (const token of normalized.split(/[^\p{L}\p{N}]+/u).filter(Boolean)) {
    features.push(`w:${token}`);
    // CJK character bigrams & unigrams so Chinese phrases match semantically close substrings
    if (/[\u4e00-\u9fff]/.test(token)) {
      for (let i = 0; i < token.length; i += 1) {
        features.push(`c1:${token[i]}`);
        if (i + 1 < token.length) {
          features.push(`c2:${token.slice(i, i + 2)}`);
        }
      }
    }
  }

  for (const feat of features) {
    const digest = createHash('sha256').update(feat).digest();
    const bucket = digest.readUInt32BE(0) % dimensions;
    const sign = (digest[4]! & 1) === 0 ? 1 : -1;
    vec[bucket] = (vec[bucket] ?? 0) + sign;
  }

  let normSq = 0;
  for (let i = 0; i < dimensions; i += 1) {
    normSq += (vec[i] ?? 0) * (vec[i] ?? 0);
  }
  const norm = Math.sqrt(normSq) || 1;
  return Array.from(vec, v => Number((v / norm).toFixed(6)));
}

export class EmbeddingAndRerankClient {
  constructor(
    private readonly embeddingCfg: EmbeddingConfig,
    private readonly rerankCfg: RerankConfig
  ) {}

  isEmbeddingApiConfigured(): boolean {
    return Boolean(this.embeddingCfg.apiKey && this.embeddingCfg.baseUrl);
  }

  isMultimodalEmbeddingEnabled(): boolean {
    return (
      this.isEmbeddingApiConfigured() &&
      isDashScopeMultimodalEmbedding(this.embeddingCfg.baseUrl, this.embeddingCfg.model)
    );
  }

  isRerankApiConfigured(): boolean {
    return Boolean(this.rerankCfg.apiKey && this.rerankCfg.baseUrl);
  }

  async embedOne(text: string): Promise<number[]> {
    const [vec] = await this.embedBatch([text]);
    return vec!;
  }

  async embedBatch(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];

    if (!this.isEmbeddingApiConfigured()) {
      return texts.map(t =>
        buildDeterministicFallbackEmbedding(t, this.embeddingCfg.dimensions)
      );
    }

    if (isDashScopeMultimodalEmbedding(this.embeddingCfg.baseUrl, this.embeddingCfg.model)) {
      return this.embedDashScopeMultimodalBatch(texts);
    }

    // Split into provider-safe sub-batches (DashScope / OpenAI-compatible APIs cap at 10-32 inputs)
    const BATCH_SIZE = 20;
    if (texts.length > BATCH_SIZE) {
      const all: number[][] = [];
      for (let i = 0; i < texts.length; i += BATCH_SIZE) {
        const sub = await this.embedBatch(texts.slice(i, i + BATCH_SIZE));
        all.push(...sub);
      }
      return all;
    }

    const callEmbeddingsApi = async (includeDimensions: boolean) => {
      const payload: Record<string, unknown> = {
        model: this.embeddingCfg.model,
        input: texts
      };
      if (includeDimensions) {
        payload.dimensions = this.embeddingCfg.dimensions;
      }
      const res = await fetch(`${this.embeddingCfg.baseUrl}/embeddings`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.embeddingCfg.apiKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(60_000)
      });
      const json = (await res.json()) as {
        data?: Array<{ index?: number; embedding?: number[] }>;
        error?: { message?: string };
        message?: string;
      };
      return { res, json };
    };

    // Pass `dimensions` natively for MRL models (Qwen3-Embedding-8B/4B, text-embedding-v4, Voyage, OpenAI).
    // If a legacy provider rejects the `dimensions` parameter with 400/422, transparently retry without it.
    let { res, json } = await callEmbeddingsApi(true);
    if (!res.ok && (res.status === 400 || res.status === 422)) {
      const errText = `${json.error?.message ?? ''} ${json.message ?? ''}`.toLowerCase();
      if (/dimension|unsupported|unknown|invalid|extra/i.test(errText) || !errText.trim()) {
        ({ res, json } = await callEmbeddingsApi(false));
      }
    }

    if (!res.ok || !Array.isArray(json.data)) {
      throw new Error(
        json.error?.message || json.message || `Embedding API 请求失败 (${res.status})`
      );
    }

    const sorted = [...json.data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    return sorted.map((item, idx) => {
      const emb = item.embedding;
      if (!Array.isArray(emb) || emb.length === 0) {
        return buildDeterministicFallbackEmbedding(
          texts[idx] ?? '',
          this.embeddingCfg.dimensions
        );
      }
      if (emb.length === this.embeddingCfg.dimensions) return emb;
      // Truncate MRL vector & L2-renormalize so cosine similarity stays mathematically accurate
      if (emb.length > this.embeddingCfg.dimensions) {
        return l2Normalize(emb.slice(0, this.embeddingCfg.dimensions));
      }
      return [...emb, ...new Array<number>(this.embeddingCfg.dimensions - emb.length).fill(0)];
    });
  }

  private fitVectorDimensions(emb: number[] | undefined, fallbackText: string): number[] {
    if (!Array.isArray(emb) || emb.length === 0) {
      return buildDeterministicFallbackEmbedding(fallbackText, this.embeddingCfg.dimensions);
    }
    if (emb.length === this.embeddingCfg.dimensions) return emb;
    if (emb.length > this.embeddingCfg.dimensions) {
      return l2Normalize(emb.slice(0, this.embeddingCfg.dimensions));
    }
    return [...emb, ...new Array<number>(this.embeddingCfg.dimensions - emb.length).fill(0)];
  }

  private async embedDashScopeMultimodalBatch(texts: string[]): Promise<number[][]> {
    const BATCH_SIZE = 10;
    if (texts.length > BATCH_SIZE) {
      const all: number[][] = [];
      for (let i = 0; i < texts.length; i += BATCH_SIZE) {
        const sub = await this.embedDashScopeMultimodalBatch(texts.slice(i, i + BATCH_SIZE));
        all.push(...sub);
      }
      return all;
    }

    const endpoint = resolveDashScopeMultimodalEmbeddingEndpoint(this.embeddingCfg.baseUrl);
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.embeddingCfg.apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: this.embeddingCfg.model,
        input: { contents: texts.map(text => ({ text })) },
        parameters: { dimension: this.embeddingCfg.dimensions }
      }),
      signal: AbortSignal.timeout(60_000)
    });

    const json = (await res.json()) as {
      output?: { embeddings?: Array<{ index?: number; embedding?: number[] }> };
      message?: string;
      code?: string;
    };
    const items = json.output?.embeddings;
    if (!res.ok || !Array.isArray(items)) {
      throw new Error(
        json.message || `百炼多模态 Embedding 请求失败 (${res.status}${json.code ? `: ${json.code}` : ''})`
      );
    }

    const sorted = [...items].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    return sorted.map((item, idx) => this.fitVectorDimensions(item.embedding, texts[idx] ?? ''));
  }

  /**
   * Uploads a local media buffer to DashScope's temporary OSS staging storage
   * (`GET /api/v1/uploads?action=getPolicy` -> multipart POST -> `oss://...` URI valid for 48h).
   * Required for videos and large images when calling DashScope `qwen3-vl-embedding` without
   * public HTTP URLs.
   */
  async uploadToDashScopeTempOss(params: {
    buffer: Buffer;
    filename: string;
    mediaType: string;
  }): Promise<string> {
    if (!this.isEmbeddingApiConfigured()) {
      throw new Error('未配置百炼 Embedding API Key，无法上传临时多模态素材');
    }

    const uploadsUrl = `${resolveDashScopeUploadsEndpoint(this.embeddingCfg.baseUrl)}?action=getPolicy&model=${encodeURIComponent(this.embeddingCfg.model)}`;
    const policyRes = await fetch(uploadsUrl, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${this.embeddingCfg.apiKey}`,
        'Content-Type': 'application/json'
      },
      signal: AbortSignal.timeout(20_000)
    });

    const policyJson = (await policyRes.json().catch(() => ({}))) as {
      data?: {
        upload_host?: string;
        upload_dir?: string;
        oss_access_key_id?: string;
        policy?: string;
        signature?: string;
        x_oss_object_acl?: string;
        x_oss_forbid_overwrite?: string | boolean;
      };
      message?: string;
      code?: string;
    };

    const policy = policyJson.data;
    if (
      !policyRes.ok ||
      !policy?.upload_host ||
      !policy.upload_dir ||
      !policy.oss_access_key_id ||
      !policy.policy ||
      !policy.signature
    ) {
      throw new Error(
        policyJson.message ||
          `获取百炼临时文件上传凭证失败 (${policyRes.status}${policyJson.code ? `: ${policyJson.code}` : ''})`
      );
    }

    const cleanName = params.filename
      .trim()
      .replace(/[\\/\s?#%]+/g, '_')
      .replace(/[^a-zA-Z0-9._-]/g, '_')
      .slice(-80) || 'media.bin';
    const uniqueName = `${randomUUID().replace(/-/g, '').slice(0, 10)}_${cleanName}`;
    const key = `${policy.upload_dir.replace(/\/+$/, '')}/${uniqueName}`;

    const form = new FormData();
    form.append('OSSAccessKeyId', policy.oss_access_key_id);
    form.append('Signature', policy.signature);
    form.append('policy', policy.policy);
    form.append('x-oss-object-acl', policy.x_oss_object_acl || 'private');
    form.append(
      'x-oss-forbid-overwrite',
      policy.x_oss_forbid_overwrite === undefined ? 'true' : String(policy.x_oss_forbid_overwrite)
    );
    form.append('key', key);
    form.append('success_action_status', '200');
    form.append(
      'file',
      new Blob([new Uint8Array(params.buffer)], {
        type: params.mediaType || 'application/octet-stream'
      }),
      uniqueName
    );

    const uploadRes = await fetch(policy.upload_host, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(120_000)
    });
    if (!uploadRes.ok) {
      const errBody = (await uploadRes.text().catch(() => '')).slice(0, 240);
      throw new Error(`百炼临时 OSS 上传失败 (${uploadRes.status})${errBody ? `: ${errBody}` : ''}`);
    }

    return `oss://${key}`;
  }

  /**
   * Native multimodal fused embedding helper (text + image/whiteboard + video) for DashScope
   * `qwen3-vl-embedding` / `tongyi-embedding-vision-plus`.
   */
  async embedMultimodal(
    contents: MultimodalContentPart[],
    enableFusion = true
  ): Promise<number[]> {
    const fallbackText = contents.map(c => c.text ?? '').join('\n');
    if (!this.isEmbeddingApiConfigured()) {
      return buildDeterministicFallbackEmbedding(fallbackText, this.embeddingCfg.dimensions);
    }
    if (!isDashScopeMultimodalEmbedding(this.embeddingCfg.baseUrl, this.embeddingCfg.model)) {
      return this.embedOne(fallbackText);
    }

    const usesTempOss = contents.some(
      part =>
        Boolean(part.image?.startsWith('oss://')) ||
        Boolean(part.video?.startsWith('oss://')) ||
        Boolean(part.multi_images?.some(uri => uri.startsWith('oss://')))
    );

    const endpoint = resolveDashScopeMultimodalEmbeddingEndpoint(this.embeddingCfg.baseUrl);
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.embeddingCfg.apiKey}`,
      'Content-Type': 'application/json'
    };
    if (usesTempOss) {
      headers['X-DashScope-OssResourceResolve'] = 'enable';
    }

    const res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: this.embeddingCfg.model,
        input: { contents },
        parameters: {
          dimension: this.embeddingCfg.dimensions,
          ...(enableFusion && contents.length > 1 ? { enable_fusion: true } : {})
        }
      }),
      signal: AbortSignal.timeout(60_000)
    });
    const json = (await res.json().catch(() => ({}))) as {
      output?: { embeddings?: Array<{ embedding?: number[] }> };
      message?: string;
      code?: string;
    };
    const first = json.output?.embeddings?.[0]?.embedding;
    if (!res.ok || !Array.isArray(first)) {
      throw new Error(
        json.message ||
          `多模态融合向量请求失败 (${res.status}${json.code ? `: ${json.code}` : ''})`
      );
    }
    return this.fitVectorDimensions(first, fallbackText);
  }

  /**
   * Calls an OpenAI/SiliconFlow/DashScope/Jina/Voyage/Cohere-compatible `/rerank` (or `/reranks`
   * or DashScope native multimodal rerank) endpoint to re-score retrieved candidates.
   */
  async rerankWithMeta<T>(
    query: string,
    items: T[],
    getText: (item: T) => string,
    options?: {
      topN?: number;
      minScore?: number;
      keepTop1Above?: number;
    }
  ): Promise<{
    items: Array<{ item: T; score: number }>;
    usedRerankApi: boolean;
    filteredCount: number;
    model: string;
    error?: string;
  }> {
    const topN = options?.topN ?? items.length;
    const model = this.rerankCfg.model;
    if (items.length === 0) {
      return { items: [], usedRerankApi: false, filteredCount: 0, model };
    }
    if (!this.isRerankApiConfigured()) {
      return {
        items: items.slice(0, topN).map((item, idx) => ({
          item,
          score: Number(Math.max(0.1, 1 - idx * 0.08).toFixed(4))
        })),
        usedRerankApi: false,
        filteredCount: 0,
        model
      };
    }

    try {
      const results = await callRerankApi({
        baseUrl: this.rerankCfg.baseUrl,
        apiKey: this.rerankCfg.apiKey,
        model: this.rerankCfg.model,
        query,
        documents: items.map(getText),
        topN
      });

      const scored = results
        .filter(r => r.index >= 0 && r.index < items.length)
        .map(r => ({
          item: items[r.index]!,
          score: Number((r.relevance_score ?? r.score ?? 0.5).toFixed(4))
        }))
        .sort((a, b) => b.score - a.score);

      const minScore = options?.minScore;
      if (minScore !== undefined && minScore > 0) {
        let kept = scored.filter(entry => entry.score >= minScore);
        if (
          kept.length === 0 &&
          scored.length > 0 &&
          options?.keepTop1Above !== undefined &&
          scored[0]!.score >= options.keepTop1Above
        ) {
          kept = [scored[0]!];
        }
        return {
          items: kept,
          usedRerankApi: true,
          filteredCount: Math.max(0, scored.length - kept.length),
          model
        };
      }

      return { items: scored, usedRerankApi: true, filteredCount: 0, model };
    } catch (err) {
      return {
        items: items.slice(0, topN).map((item, idx) => ({
          item,
          score: Number(Math.max(0.1, 1 - idx * 0.08).toFixed(4))
        })),
        usedRerankApi: false,
        filteredCount: 0,
        model,
        error: err instanceof Error ? err.message : 'Rerank 调用失败'
      };
    }
  }

  async rerank<T>(
    query: string,
    items: T[],
    getText: (item: T) => string,
    topN = items.length
  ): Promise<Array<{ item: T; score: number }>> {
    const res = await this.rerankWithMeta(query, items, getText, { topN });
    return res.items;
  }
}
