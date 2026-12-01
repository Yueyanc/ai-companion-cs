import { createHash } from 'node:crypto';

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
        body: JSON.stringify(payload)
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
      })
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
   * Native multimodal fused embedding helper (text + image URL + video URL) for DashScope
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

    const endpoint = resolveDashScopeMultimodalEmbeddingEndpoint(this.embeddingCfg.baseUrl);
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.embeddingCfg.apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: this.embeddingCfg.model,
        input: { contents },
        parameters: {
          dimension: this.embeddingCfg.dimensions,
          ...(enableFusion ? { enable_fusion: true } : {})
        }
      })
    });
    const json = (await res.json()) as {
      output?: { embeddings?: Array<{ embedding?: number[] }> };
      message?: string;
    };
    const first = json.output?.embeddings?.[0]?.embedding;
    if (!res.ok || !Array.isArray(first)) {
      throw new Error(json.message || `多模态融合向量请求失败 (${res.status})`);
    }
    return this.fitVectorDimensions(first, fallbackText);
  }

  /**
   * Calls an OpenAI/SiliconFlow/DashScope/Jina/Voyage/Cohere-compatible `/rerank` (or `/reranks`
   * or DashScope native multimodal rerank) endpoint to re-score retrieved candidates.
   */
  async rerank<T>(
    query: string,
    items: T[],
    getText: (item: T) => string,
    topN = items.length
  ): Promise<Array<{ item: T; score: number }>> {
    if (items.length === 0) return [];
    if (!this.isRerankApiConfigured()) {
      return items.slice(0, topN).map((item, idx) => ({
        item,
        score: Number(Math.max(0.1, 1 - idx * 0.08).toFixed(4))
      }));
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

      return results
        .filter(r => r.index >= 0 && r.index < items.length)
        .map(r => ({
          item: items[r.index]!,
          score: Number((r.relevance_score ?? r.score ?? 0.5).toFixed(4))
        }));
    } catch {
      return items.slice(0, topN).map((item, idx) => ({
        item,
        score: Number(Math.max(0.1, 1 - idx * 0.08).toFixed(4))
      }));
    }
  }
}
