import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { readFile, rm, stat } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, delimiter, join } from 'node:path';
import type { Readable } from 'node:stream';
import * as Lark from '@larksuiteoapi/node-sdk';
import { convertFeishuBlocksToMarkdown, type FeishuDocxBlock } from './feishu-docx-markdown.js';

export interface FeishuSyncConfig {
  mode: 'auto' | 'openapi' | 'lark-cli' | 'disabled';
  larkCliProfile: string;
  appId: string;
  appSecret: string;
  alertChatId: string;
}

export interface FetchedFeishuDocument {
  docToken: string;
  docType: string;
  title: string;
  url: string;
  revisionId: string | null;
  remoteUpdatedAt: string | null;
  contentMarkdown: string;
}

export interface FetchedFeishuMediaRef {
  kind: 'image' | 'video';
  fileKey: string;
  resourceType: 'image' | 'file';
  filename?: string;
}

export interface FetchedFeishuChatMessage {
  messageId: string;
  senderName: string;
  content: string;
  sentAt: string;
  mediaRefs?: FetchedFeishuMediaRef[];
}

export interface DiscoveredFeishuDocItem {
  docToken: string;
  docRef: string;
  docType: string;
  title: string;
  url: string;
  remoteUpdatedAt: string | null;
  folderPath: string[];
}

export interface DiscoveredFeishuChatItem {
  chatId: string;
  name: string;
  description: string;
  external: boolean;
  chatMode: string;
}

export function buildEnhancedPath(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const home = homedir();
  const extraDirs: string[] = [];
  const nvmDir = join(home, '.nvm', 'versions', 'node');
  if (existsSync(nvmDir)) {
    try {
      const versions = readdirSync(nvmDir)
        .filter(d => d.startsWith('v'))
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
      for (const v of versions) extraDirs.push(join(nvmDir, v, 'bin'));
    } catch {
      // Ignore
    }
  }
  extraDirs.push(
    join(home, '.local', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin'
  );
  const current = String(baseEnv.PATH || '').split(delimiter).filter(Boolean);
  return { ...baseEnv, PATH: [...new Set([...current, ...extraDirs])].join(delimiter) };
}

export function resolveLarkCliBinary(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.LARK_CLI_BIN && existsSync(env.LARK_CLI_BIN)) return env.LARK_CLI_BIN;
  const enhanced = buildEnhancedPath(env);
  for (const dir of String(enhanced.PATH || '').split(delimiter).filter(Boolean)) {
    const candidate = join(dir, 'lark-cli');
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export function runLarkCli(
  bin: string,
  profile: string,
  args: string[],
  timeoutMs = 25_000
): Promise<{ ok: boolean; stdout: string; stderr: string; json: Record<string, unknown> | null }> {
  return new Promise(resolve => {
    const fullArgs = profile ? ['--profile', profile, ...args] : args;
    const child = spawn(bin, fullArgs, {
      env: { ...buildEnhancedPath(process.env), LARK_CLI_NO_PROXY_WARN: '1' },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    const timer = setTimeout(() => {
      try {
        child.kill('SIGTERM');
      } catch {
        // Ignore
      }
    }, timeoutMs);

    child.stdout.on('data', c => out.push(c));
    child.stderr.on('data', c => err.push(c));
    child.on('error', e => {
      clearTimeout(timer);
      resolve({ ok: false, stdout: '', stderr: e.message, json: null });
    });
    child.on('close', code => {
      clearTimeout(timer);
      const stdout = Buffer.concat(out).toString('utf8').trim();
      const stderr = Buffer.concat(err).toString('utf8').trim();
      let json: Record<string, unknown> | null = null;
      const parseCandidate = (raw: string): Record<string, unknown> | null => {
        const trimmed = raw.trim();
        if (!trimmed) return null;
        try {
          const parsed = JSON.parse(trimmed);
          return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
        } catch {
          const braceIdx = trimmed.indexOf('{');
          if (braceIdx >= 0) {
            try {
              const parsed = JSON.parse(trimmed.slice(braceIdx));
              return parsed && typeof parsed === 'object'
                ? (parsed as Record<string, unknown>)
                : null;
            } catch {
              return null;
            }
          }
          return null;
        }
      };
      json = parseCandidate(stdout) ?? parseCandidate(stderr);
      const ok = code === 0 && (!json || json.ok !== false) && (json?.code === undefined || json.code === 0);
      resolve({ ok, stdout, stderr, json });
    });
  });
}

function parseFeishuDocRef(rawRef: string): { docToken: string; docType: string; url: string } {
  const trimmed = rawRef.trim();
  const match = trimmed.match(/^https?:\/\/[^/\s]+\/(docx|wiki|docs|sheets)\/([A-Za-z0-9_-]+)/i);
  if (match?.[1] && match[2]) {
    return {
      docType: match[1].toLowerCase() === 'docs' ? 'doc' : match[1].toLowerCase(),
      docToken: match[2],
      url: trimmed.split('#')[0] ?? trimmed
    };
  }
  return { docType: 'docx', docToken: trimmed, url: '' };
}

function resolveLarkCliTmpDir(): string {
  // lark-cli restricts --output to allowed roots (cwd, /tmp, ~/files); on macOS os.tmpdir()
  // returns /var/folders/... which lark-cli rejects, so prefer /tmp when available.
  return existsSync('/tmp') ? '/tmp' : tmpdir();
}

const DEFAULT_DOC_MEDIA_MAX_BYTES = 200 * 1024 * 1024;

async function runDynamicQueue<T>(
  initialItems: T[],
  concurrency: number,
  worker: (item: T, enqueue: (next: T) => void) => Promise<void>
): Promise<void> {
  if (initialItems.length === 0) return;
  const queue: T[] = [...initialItems];
  let active = 0;

  await new Promise<void>(resolve => {
    const pump = () => {
      if (queue.length === 0 && active === 0) {
        resolve();
        return;
      }
      while (active < concurrency && queue.length > 0) {
        const nextItem = queue.shift()!;
        active += 1;
        void worker(nextItem, child => queue.push(child))
          .catch(() => {})
          .finally(() => {
            active -= 1;
            pump();
          });
      }
    };
    pump();
  });
}

function buildMediaTooLargeError(maxBytes: number): Error & { code: string } {
  const mb = Math.round(maxBytes / (1024 * 1024));
  const err = new Error(`飞书素材体积超过 ${mb}MB 限制，已跳过下载`) as Error & { code: string };
  err.code = 'MEDIA_TOO_LARGE';
  return err;
}

async function readableToBuffer(stream: Readable, maxBytes?: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (maxBytes && totalBytes > maxBytes) {
      stream.destroy();
      throw buildMediaTooLargeError(maxBytes);
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

function extractCliMediaRefs(msgType: string, content: string): FetchedFeishuMediaRef[] {
  const refs: FetchedFeishuMediaRef[] = [];
  const seen = new Set<string>();
  const pushRef = (ref: FetchedFeishuMediaRef) => {
    if (!ref.fileKey || seen.has(ref.fileKey)) return;
    seen.add(ref.fileKey);
    refs.push(ref);
  };

  // Markdown image markers emitted by lark-cli: ![Image](img_v3_xxx)
  for (const m of content.matchAll(/!\[[^\]]*\]\((img_[A-Za-z0-9_-]+)\)/g)) {
    if (m[1]) pushRef({ kind: 'image', fileKey: m[1], resourceType: 'image' });
  }
  // XML image markers: <image key="img_xxx" /> or key="img_xxx"
  for (const m of content.matchAll(/<image\b[^>]*\bkey="([^"]+)"[^>]*\/?>/gi)) {
    if (m[1]?.startsWith('img_')) {
      pushRef({ kind: 'image', fileKey: m[1], resourceType: 'image' });
    }
  }
  // Video / media markers: <video key="file_xxx" .../> or <media key="file_xxx" .../>
  for (const m of content.matchAll(/<(?:video|media)\b([^>]*)\/?>/gi)) {
    const attrs = m[1] ?? '';
    const key = attrs.match(/\b(?:key|file_key|file-key)="([^"]+)"/i)?.[1];
    const name = attrs.match(/\bname="([^"]+)"/i)?.[1];
    if (key) {
      pushRef({ kind: 'video', fileKey: key, resourceType: 'file', filename: name });
    }
  }
  // File tags whose filename is a video or image (e.g. <file key="file_v3_xxx" name="demo.mp4"/>)
  for (const m of content.matchAll(/<file\b([^>]*)\/?>/gi)) {
    const attrs = m[1] ?? '';
    const key = attrs.match(/\b(?:key|file_key|file-key)="([^"]+)"/i)?.[1];
    const name = attrs.match(/\bname="([^"]+)"/i)?.[1] ?? '';
    if (!key) continue;
    if (/\.(mp4|mov|webm|m4v|mkv|avi)$/i.test(name)) {
      pushRef({ kind: 'video', fileKey: key, resourceType: 'file', filename: name });
    } else if (/\.(png|jpe?g|webp|gif)$/i.test(name)) {
      pushRef({ kind: 'image', fileKey: key, resourceType: 'file', filename: name });
    }
  }

  // Fallback when msg_type is explicitly image/media/video and key is bare in content
  const lowerType = msgType.toLowerCase();
  if (refs.length === 0 && lowerType === 'image') {
    const key = content.match(/\b(img_[A-Za-z0-9_-]{8,})\b/)?.[1];
    if (key) pushRef({ kind: 'image', fileKey: key, resourceType: 'image' });
  }
  if (refs.length === 0 && (lowerType === 'media' || lowerType === 'video')) {
    const key = content.match(/\b(file_[A-Za-z0-9_-]{8,})\b/)?.[1];
    if (key) pushRef({ kind: 'video', fileKey: key, resourceType: 'file' });
  }

  return refs;
}

function parseOpenApiMessage(
  msgType: string,
  rawContent: string
): { text: string; mediaRefs: FetchedFeishuMediaRef[] } {
  const mediaRefs: FetchedFeishuMediaRef[] = [];
  const lowerType = msgType.toLowerCase();
  try {
    const parsed = JSON.parse(rawContent) as Record<string, unknown>;
    if (lowerType === 'text' && typeof parsed.text === 'string') {
      return { text: parsed.text.trim(), mediaRefs };
    }
    if (lowerType === 'image' && typeof parsed.image_key === 'string' && parsed.image_key.trim()) {
      mediaRefs.push({
        kind: 'image',
        fileKey: parsed.image_key.trim(),
        resourceType: 'image'
      });
      return { text: '[图片消息]', mediaRefs };
    }
    if (
      (lowerType === 'media' || lowerType === 'video') &&
      typeof parsed.file_key === 'string' &&
      parsed.file_key.trim()
    ) {
      mediaRefs.push({
        kind: 'video',
        fileKey: parsed.file_key.trim(),
        resourceType: 'file',
        filename: typeof parsed.file_name === 'string' ? parsed.file_name.trim() : undefined
      });
      return { text: '[视频消息]', mediaRefs };
    }
    if (lowerType === 'post') {
      const locale =
        (parsed.zh_cn as Record<string, unknown> | undefined) ??
        (parsed.en_us as Record<string, unknown> | undefined) ??
        parsed;
      const parts: string[] = [];
      if (typeof locale.title === 'string' && locale.title.trim()) parts.push(locale.title.trim());
      const rows = Array.isArray(locale.content) ? locale.content : [];
      for (const row of rows) {
        if (!Array.isArray(row)) continue;
        const lineParts: string[] = [];
        for (const node of row) {
          if (!node || typeof node !== 'object') continue;
          const obj = node as Record<string, unknown>;
          if (typeof obj.text === 'string') {
            lineParts.push(obj.text);
          } else if (obj.tag === 'img' && typeof obj.image_key === 'string' && obj.image_key.trim()) {
            mediaRefs.push({
              kind: 'image',
              fileKey: obj.image_key.trim(),
              resourceType: 'image'
            });
          } else if (
            obj.tag === 'media' &&
            typeof obj.file_key === 'string' &&
            obj.file_key.trim()
          ) {
            mediaRefs.push({
              kind: 'video',
              fileKey: obj.file_key.trim(),
              resourceType: 'file'
            });
          }
        }
        const line = lineParts.join('').trim();
        if (line) parts.push(line);
      }
      return { text: parts.join('\n').trim(), mediaRefs };
    }
    return { text: '', mediaRefs };
  } catch {
    return { text: rawContent.trim(), mediaRefs };
  }
}

function normalizeFeishuTimestamp(raw: unknown): string {
  if (raw === null || raw === undefined || raw === '') return new Date().toISOString();
  const str = String(raw).trim();
  if (/^\d{10}$/.test(str)) {
    return new Date(Number(str) * 1000).toISOString();
  }
  if (/^\d{13}$/.test(str)) {
    return new Date(Number(str)).toISOString();
  }
  const parsed = Date.parse(str);
  if (Number.isFinite(parsed)) {
    return new Date(parsed).toISOString();
  }
  return new Date().toISOString();
}

export class FeishuSyncClient {
  private sdkClient: Lark.Client | null = null;
  private userTokenProvider: (() => Promise<string | null>) | null = null;

  constructor(private readonly config: FeishuSyncConfig) {
    this.refreshSdkClient();
  }

  refreshSdkClient(): void {
    this.sdkClient =
      this.config.appId && this.config.appSecret
        ? new Lark.Client({
            appId: this.config.appId,
            appSecret: this.config.appSecret,
            loggerLevel: Lark.LoggerLevel.error
          })
        : null;
  }

  setUserTokenProvider(provider: () => Promise<string | null>): void {
    this.userTokenProvider = provider;
  }

  private async withOptionalUserToken(): Promise<ReturnType<typeof Lark.withUserAccessToken> | undefined> {
    if (!this.userTokenProvider) return undefined;
    const token = await this.userTokenProvider();
    return token ? Lark.withUserAccessToken(token) : undefined;
  }

  resolveDriver(): 'openapi' | 'lark-cli' | 'disabled' {
    if (this.config.mode === 'disabled') return 'disabled';
    if (this.config.mode === 'openapi') return this.sdkClient ? 'openapi' : 'disabled';
    if (this.config.mode === 'lark-cli') return resolveLarkCliBinary() ? 'lark-cli' : 'disabled';
    if (this.sdkClient) return 'openapi';
    return resolveLarkCliBinary() ? 'lark-cli' : 'disabled';
  }

  async fetchSingleDoc(docRef: string): Promise<FetchedFeishuDocument> {
    const driver = this.resolveDriver();
    if (driver === 'disabled') {
      throw new Error('未配置飞书应用凭据（FEISHU_APP_ID / FEISHU_APP_SECRET），也未检测到本机 lark-cli');
    }

    if (driver === 'lark-cli') {
      const bin = resolveLarkCliBinary()!;
      const parsed = parseFeishuDocRef(docRef);
      let res = await runLarkCli(bin, this.config.larkCliProfile, [
        'docs',
        '+fetch',
        '--doc',
        docRef.trim(),
        '--doc-format',
        'markdown',
        '--as',
        'user'
      ]);
      if (!res.ok) {
        res = await runLarkCli(bin, this.config.larkCliProfile, [
          'docs',
          '+fetch',
          '--doc',
          docRef.trim(),
          '--doc-format',
          'markdown',
          '--as',
          'bot'
        ]);
      }
      if (!res.ok) {
        const errObj = res.json?.error as { message?: string } | undefined;
        throw new Error(errObj?.message || res.stderr || res.stdout || 'lark-cli 拉取文档失败');
      }
      const docObj =
        ((res.json?.data as Record<string, unknown> | undefined)?.document as
          | Record<string, unknown>
          | undefined) ?? {};
      const rawMd = String(docObj.content ?? '').trim();
      const xmlTitleMatch = rawMd.match(/<title>([\s\S]*?)<\/title>/i);
      const xmlTitle = xmlTitleMatch?.[1]?.replace(/&amp;/g, '&').trim() || '';
      const md = rawMd
        .replace(/^\s*<title>[\s\S]*?<\/title>\s*/i, '')
        .replace(
          /!\[([^\]]*)\]\(https?:\/\/(?:[^/\s]+\.)?(?:feishu\.cn|larksuite\.com)\/file\/([a-zA-Z0-9_%-]+)(?:\?[^)#\s]*)?(#video)?\)/gi,
          (_m, alt: string, token: string, hash?: string) =>
            `![${alt}](/api/media/feishu/doc/${encodeURIComponent(token)}${hash ?? ''})`
        )
        .replace(
          /!\[([^\]]*)\]\(https?:\/\/(?:[^/\s]+\.)?(?:feishu\.cn|larksuite\.com)\/board\/([a-zA-Z0-9_%-]+)(?:\?[^)\s]*)?\)/gi,
          (_m, alt: string, token: string) =>
            `![${alt}](/api/media/feishu/whiteboard/${encodeURIComponent(token)})`
        )
        .trim();
      const firstH1 = md.match(/^#\s+(.+)$/m)?.[1]?.replace(/\*+/g, '').trim();
      const resolvedTitle =
        String(docObj.title || '').trim() ||
        xmlTitle ||
        firstH1 ||
        `飞书文档 ${parsed.docToken.slice(0, 8)}`;
      return {
        docToken: String(docObj.document_id ?? parsed.docToken),
        docType: parsed.docType,
        title: resolvedTitle,
        url: String(docObj.url || parsed.url),
        revisionId: docObj.revision_id != null ? String(docObj.revision_id) : null,
        remoteUpdatedAt: null,
        contentMarkdown: md
      };
    }

    // Official `@larksuiteoapi/node-sdk` OpenAPI flow (uses scanned User Token when available!)
    const client = this.sdkClient!;
    const userAuth = await this.withOptionalUserToken();
    const parsed = parseFeishuDocRef(docRef);
    let targetDocId = parsed.docToken;
    let title = '';
    let docType = parsed.docType;

    if (docType === 'wiki') {
      const nodeRes = await client.wiki.space.getNode(
        { params: { token: targetDocId } },
        userAuth
      );
      const node = nodeRes.data?.node;
      if (!node?.obj_token) {
        throw new Error(nodeRes.msg || '无法解析飞书 Wiki 节点（请先在页面点击「飞书扫码授权」）');
      }
      targetDocId = node.obj_token;
      title = node.title ?? '';
      docType = node.obj_type ?? 'docx';
    }

    const metaRes = await client.docx.document.get({ path: { document_id: targetDocId } }, userAuth);

    // Fetch full structured Docx blocks (preserving headings, bold/italic, lists, callouts, tables, links, and image tokens)
    let contentMarkdown = '';
    try {
      const allBlocks: FeishuDocxBlock[] = [];
      let pageToken: string | undefined;
      for (let page = 0; page < 20; page += 1) {
        const blocksRes = await client.docx.documentBlock.list(
          {
            path: { document_id: targetDocId },
            params: {
              page_size: 500,
              ...(pageToken ? { page_token: pageToken } : {})
            }
          },
          userAuth
        );
        if (blocksRes.code !== 0) break;
        const items = (blocksRes.data?.items ?? []) as FeishuDocxBlock[];
        allBlocks.push(...items);
        if (!blocksRes.data?.has_more || !blocksRes.data?.page_token) break;
        pageToken = blocksRes.data.page_token;
      }
      if (allBlocks.length > 0) {
        contentMarkdown = convertFeishuBlocksToMarkdown(allBlocks);
      }
    } catch {
      // Fall through to rawContent below if structured block listing fails (e.g., legacy doc format)
    }

    if (!contentMarkdown) {
      const rawRes = await client.docx.document.rawContent(
        { path: { document_id: targetDocId } },
        userAuth
      );
      contentMarkdown = String(rawRes.data?.content ?? '').trim();
      if (!contentMarkdown && rawRes.code !== 0) {
        throw new Error(rawRes.msg || '读取飞书文档正文失败，请检查 docx:document:readonly 权限');
      }
    }

    const resolvedTitle =
      metaRes.data?.document?.title?.trim() ||
      title ||
      contentMarkdown.match(/^#\s+(.+)$/m)?.[1]?.trim() ||
      `飞书文档 ${targetDocId.slice(0, 8)}`;

    return {
      docToken: parsed.docType === 'wiki' ? parsed.docToken : targetDocId,
      docType: parsed.docType,
      title: resolvedTitle,
      url: parsed.url || `https://feishu.cn/docx/${targetDocId}`,
      revisionId:
        metaRes.data?.document?.revision_id != null
          ? String(metaRes.data.document.revision_id)
          : null,
      remoteUpdatedAt: null,
      contentMarkdown
    };
  }

  /**
   * Lists child document tokens under a Wiki Space ID or Drive Folder Token.
   */
  async listDocsInContainer(
    sourceType: 'feishu_wiki' | 'feishu_folder',
    externalRef: string
  ): Promise<Array<{ docRef: string; title: string }>> {
    const driver = this.resolveDriver();
    if (driver === 'disabled') {
      throw new Error('飞书通道未启用');
    }

    if (sourceType === 'feishu_wiki' && this.sdkClient) {
      const results: Array<{ docRef: string; title: string }> = [];
      const walk = async (parentNodeToken?: string, depth = 0) => {
        if (depth > 4 || results.length >= 100) return;
        const res = await this.sdkClient!.wiki.spaceNode.list({
          path: { space_id: externalRef.trim() },
          params: { page_size: 50, parent_node_token: parentNodeToken }
        });
        for (const node of res.data?.items ?? []) {
          if (node.node_token && (node.obj_type === 'docx' || node.obj_type === 'doc')) {
            results.push({
              docRef: `https://feishu.cn/wiki/${node.node_token}`,
              title: node.title || node.node_token
            });
          }
          if (node.has_child && node.node_token) {
            await walk(node.node_token, depth + 1);
          }
        }
      };
      await walk();
      return results;
    }

    if (sourceType === 'feishu_folder' && this.sdkClient) {
      const results: Array<{ docRef: string; title: string }> = [];
      const walkFolder = async (folderToken: string, depth = 0) => {
        if (depth > 4 || results.length >= 100) return;
        const res = await this.sdkClient!.drive.file.list({
          params: { folder_token: folderToken, page_size: 50 }
        });
        for (const file of res.data?.files ?? []) {
          if (file.type === 'folder' && file.token) {
            await walkFolder(file.token, depth + 1);
          } else if ((file.type === 'docx' || file.type === 'doc') && file.token) {
            results.push({
              docRef: file.url || `https://feishu.cn/docx/${file.token}`,
              title: file.name || file.token
            });
          }
        }
      };
      await walkFolder(externalRef.trim());
      return results;
    }

    // Local lark-cli fallback for folder listing
    if (driver === 'lark-cli') {
      const bin = resolveLarkCliBinary()!;
      const cmd =
        sourceType === 'feishu_wiki'
          ? ['wiki', '+node-list', '--space-id', externalRef.trim(), '--as', 'user']
          : [
              'drive',
              'files',
              'list',
              '--as',
              'user',
              '--params',
              JSON.stringify({ folder_token: externalRef.trim(), page_size: 50 })
            ];
      const res = await runLarkCli(bin, this.config.larkCliProfile, cmd);
      if (!res.ok) {
        const errObj = res.json?.error as { message?: string } | undefined;
        throw new Error(errObj?.message || res.stderr || '遍历飞书目录失败');
      }
      const data = (res.json?.data as Record<string, unknown> | undefined) ?? {};
      const items = (data.files ?? data.items ?? data.nodes ?? []) as Array<Record<string, unknown>>;
      return items
        .filter(item => item.type !== 'folder')
        .map(item => ({
          docRef: String(item.url || item.node_token || item.token || ''),
          title: String(item.name || item.title || '')
        }))
        .filter(x => Boolean(x.docRef));
    }

    return [];
  }

  /**
   * Automatically discovers ALL accessible Feishu Wiki pages and Drive documents recursively
   * using the authorized user's permissions (both lark-cli and OpenAPI modes).
   */
  async discoverAllAccessibleDocs(maxDocs = 300): Promise<DiscoveredFeishuDocItem[]> {
    const driver = this.resolveDriver();
    if (driver === 'disabled') {
      throw new Error('飞书通道未启用');
    }

    const discovered = new Map<string, DiscoveredFeishuDocItem>();
    const addDoc = (item: DiscoveredFeishuDocItem) => {
      if (!item.docToken || discovered.size >= maxDocs) return;
      if (!discovered.has(item.docToken)) {
        discovered.set(item.docToken, item);
      }
    };

    if (driver === 'lark-cli') {
      const bin = resolveLarkCliBinary();
      if (!bin) throw new Error('本机未找到 lark-cli');

      type CliTask =
        | { kind: 'wiki'; spaceId: string; pathPrefix: string[]; parentNodeToken?: string; depth: number }
        | { kind: 'drive'; folderToken?: string; pathPrefix: string[]; depth: number };

      const spacesRes = await runLarkCli(
        bin,
        this.config.larkCliProfile,
        ['wiki', '+space-list', '--as', 'user'],
        20_000
      );
      const spacesData = (spacesRes.json?.data as Record<string, unknown> | undefined) ?? {};
      const spaces = (spacesData.items ?? spacesData.spaces ?? []) as Array<Record<string, unknown>>;

      const initialTasks: CliTask[] = [];
      for (const space of spaces) {
        const spaceId = String(space.space_id ?? '').trim();
        const spaceName = String(space.name ?? '').trim() || `知识库 ${spaceId.slice(0, 6)}`;
        if (spaceId) {
          initialTasks.push({ kind: 'wiki', spaceId, pathPrefix: [spaceName], depth: 0 });
        }
      }
      initialTasks.push({ kind: 'drive', pathPrefix: ['飞书云盘'], depth: 0 });

      const visitedFolders = new Set<string>();

      // Parallel traversal (6 concurrent lark-cli workers) cuts 40s+ serial scans down to ~5-7s
      await runDynamicQueue<CliTask>(initialTasks, 6, async (task, enqueue) => {
        if (task.depth > 5 || discovered.size >= maxDocs) return;

        if (task.kind === 'wiki') {
          const args = ['wiki', '+node-list', '--space-id', task.spaceId, '--as', 'user'];
          if (task.parentNodeToken) args.push('--parent-node-token', task.parentNodeToken);
          const res = await runLarkCli(bin, this.config.larkCliProfile, args, 20_000);
          if (!res.ok) return;
          const data = (res.json?.data as Record<string, unknown> | undefined) ?? {};
          const nodes = (data.items ?? data.nodes ?? []) as Array<Record<string, unknown>>;
          for (const node of nodes) {
            const objType = String(node.obj_type ?? 'docx').toLowerCase();
            const nodeToken = String(node.node_token ?? '').trim();
            const objToken = String(node.obj_token ?? nodeToken).trim();
            const title = String(node.title ?? objToken).trim();
            if (nodeToken && (objType === 'docx' || objType === 'doc')) {
              addDoc({
                docToken: nodeToken,
                docRef: `https://feishu.cn/wiki/${nodeToken}`,
                docType: 'wiki',
                title,
                url: String(node.url || `https://feishu.cn/wiki/${nodeToken}`),
                remoteUpdatedAt: node.obj_edit_time
                  ? new Date(Number(node.obj_edit_time) * 1000).toISOString()
                  : null,
                folderPath: task.pathPrefix
              });
            }
            if (node.has_child && nodeToken && task.depth + 1 <= 5 && discovered.size < maxDocs) {
              enqueue({
                kind: 'wiki',
                spaceId: task.spaceId,
                pathPrefix: [...task.pathPrefix, title || '子节点'],
                parentNodeToken: nodeToken,
                depth: task.depth + 1
              });
            }
          }
          return;
        }

        // Drive folder task
        const key = task.folderToken || '__root__';
        if (visitedFolders.has(key)) return;
        visitedFolders.add(key);

        let pageToken = '';
        for (let page = 0; page < 5 && discovered.size < maxDocs; page += 1) {
          const params: Record<string, unknown> = { page_size: 50 };
          if (task.folderToken) params.folder_token = task.folderToken;
          if (pageToken) params.page_token = pageToken;
          const res = await runLarkCli(
            bin,
            this.config.larkCliProfile,
            ['drive', 'files', 'list', '--as', 'user', '--params', JSON.stringify(params)],
            20_000
          );
          if (!res.ok) break;
          const data = (res.json?.data as Record<string, unknown> | undefined) ?? {};
          const files = (data.files ?? []) as Array<Record<string, unknown>>;
          for (const file of files) {
            const typeRaw = String(file.type ?? '').toLowerCase();
            const token = String(file.token ?? '').trim();
            const title = String(file.name ?? token).trim();
            if (!token) continue;
            if (typeRaw === 'folder') {
              if (task.depth + 1 <= 5 && discovered.size < maxDocs) {
                enqueue({
                  kind: 'drive',
                  folderToken: token,
                  pathPrefix: [...task.pathPrefix, title || '未命名文件夹'],
                  depth: task.depth + 1
                });
              }
            } else if (typeRaw === 'docx' || typeRaw === 'doc') {
              const url = String(file.url || `https://feishu.cn/docx/${token}`);
              addDoc({
                docToken: token,
                docRef: url,
                docType: typeRaw,
                title,
                url,
                remoteUpdatedAt: file.modified_time
                  ? new Date(Number(file.modified_time) * 1000).toISOString()
                  : null,
                folderPath: task.pathPrefix
              });
            }
          }
          pageToken = String(data.next_page_token ?? '');
          if (!data.has_more || !pageToken) break;
        }
      });

      return [...discovered.values()];
    }

    // OpenAPI mode (using scanned User Access Token when available!)
    const client = this.sdkClient!;
    const userAuth = await this.withOptionalUserToken();

    type OpenApiTask =
      | { kind: 'wiki'; spaceId: string; pathPrefix: string[]; parentNodeToken?: string; depth: number }
      | { kind: 'drive'; folderToken?: string; pathPrefix: string[]; depth: number };

    const initialTasks: OpenApiTask[] = [];
    try {
      const spacesRes = await client.wiki.space.list({ params: { page_size: 50 } }, userAuth);
      for (const space of spacesRes.data?.items ?? []) {
        if (space.space_id) {
          const spaceName = space.name?.trim() || `知识库 ${space.space_id.slice(0, 6)}`;
          initialTasks.push({ kind: 'wiki', spaceId: space.space_id, pathPrefix: [spaceName], depth: 0 });
        }
      }
    } catch {
      // Continue to Drive scan even if Wiki permission isn't enabled
    }
    initialTasks.push({ kind: 'drive', pathPrefix: ['飞书云盘'], depth: 0 });

    const visitedFolders = new Set<string>();

    // Parallel OpenAPI traversal (8 concurrent workers) across Wiki spaces & Drive folders
    await runDynamicQueue<OpenApiTask>(initialTasks, 8, async (task, enqueue) => {
      if (task.depth > 5 || discovered.size >= maxDocs) return;

      if (task.kind === 'wiki') {
        try {
          const res = await client.wiki.spaceNode.list(
            {
              path: { space_id: task.spaceId },
              params: { page_size: 50, parent_node_token: task.parentNodeToken }
            },
            userAuth
          );
          for (const node of res.data?.items ?? []) {
            const objType = String(node.obj_type ?? '').toLowerCase();
            const title = node.title || node.node_token || '未命名文档';
            if (node.node_token && (objType === 'docx' || objType === 'doc')) {
              addDoc({
                docToken: node.node_token,
                docRef: `https://feishu.cn/wiki/${node.node_token}`,
                docType: 'wiki',
                title,
                url: `https://feishu.cn/wiki/${node.node_token}`,
                remoteUpdatedAt: node.obj_edit_time
                  ? new Date(Number(node.obj_edit_time) * 1000).toISOString()
                  : null,
                folderPath: task.pathPrefix
              });
            }
            if (node.has_child && node.node_token && task.depth + 1 <= 5 && discovered.size < maxDocs) {
              enqueue({
                kind: 'wiki',
                spaceId: task.spaceId,
                pathPrefix: [...task.pathPrefix, title],
                parentNodeToken: node.node_token,
                depth: task.depth + 1
              });
            }
          }
        } catch {
          // Ignore inaccessible wiki branch
        }
        return;
      }

      const key = task.folderToken || '__root__';
      if (visitedFolders.has(key)) return;
      visitedFolders.add(key);

      try {
        let pageToken: string | undefined;
        for (let page = 0; page < 5 && discovered.size < maxDocs; page += 1) {
          const res = await client.drive.file.list(
            {
              params: {
                folder_token: task.folderToken,
                page_size: 50,
                page_token: pageToken
              }
            },
            userAuth
          );
          for (const file of res.data?.files ?? []) {
            const typeRaw = String(file.type ?? '').toLowerCase();
            if (!file.token) continue;
            if (typeRaw === 'folder') {
              if (task.depth + 1 <= 5 && discovered.size < maxDocs) {
                enqueue({
                  kind: 'drive',
                  folderToken: file.token,
                  pathPrefix: [...task.pathPrefix, file.name?.trim() || '未命名文件夹'],
                  depth: task.depth + 1
                });
              }
            } else if (typeRaw === 'docx' || typeRaw === 'doc') {
              const url = file.url || `https://feishu.cn/docx/${file.token}`;
              addDoc({
                docToken: file.token,
                docRef: url,
                docType: typeRaw,
                title: file.name || file.token,
                url,
                remoteUpdatedAt: file.modified_time
                  ? new Date(Number(file.modified_time) * 1000).toISOString()
                  : null,
                folderPath: task.pathPrefix
              });
            }
          }
          pageToken = res.data?.next_page_token;
          if (!res.data?.has_more || !pageToken) break;
        }
      } catch {
        // Ignore inaccessible folder
      }
    });

    return [...discovered.values()];
  }

  /**
   * Lists visible Feishu group chats so admins can 1-click bind internal ops / project groups
   * for Autonomous AI Q&A curation without hunting for `oc_xxx` chat IDs.
   */
  async listGroupChats(query = '', limit = 50): Promise<DiscoveredFeishuChatItem[]> {
    const driver = this.resolveDriver();
    if (driver === 'disabled') return [];
    const trimmed = query.trim();

    if (driver === 'lark-cli') {
      const bin = resolveLarkCliBinary()!;
      const runForIdentity = async (asIdentity: 'user' | 'bot') => {
        const args = trimmed
          ? [
              'im',
              '+chat-search',
              '--query',
              trimmed,
              '--page-size',
              String(Math.min(limit, 50)),
              '--as',
              asIdentity
            ]
          : [
              'im',
              '+chat-list',
              '--sort',
              'active_time',
              '--page-size',
              String(Math.min(limit, 50)),
              '--as',
              asIdentity
            ];
        return runLarkCli(bin, this.config.larkCliProfile, args);
      };

      let res = await runForIdentity('user');
      if (!res.ok) {
        res = await runForIdentity('bot');
      }
      if (!res.ok) return [];

      const data = (res.json?.data as Record<string, unknown> | undefined) ?? {};
      const rawList = (
        Array.isArray(data.chats)
          ? data.chats
          : Array.isArray(data.items)
            ? data.items
            : []
      ) as Array<Record<string, unknown>>;

      return rawList
        .filter(c => typeof c.chat_id === 'string' && c.chat_id.trim().length > 0)
        .filter(c => String(c.chat_status ?? 'normal') !== 'dissolved')
        .map(c => ({
          chatId: String(c.chat_id),
          name: String(c.name ?? '').trim() || `未命名群聊 (${String(c.chat_id).slice(-6)})`,
          description: String(c.description ?? '').trim(),
          external: Boolean(c.external),
          chatMode: String(c.chat_mode ?? 'group')
        }));
    }

    const client = this.sdkClient!;
    const userAuth = await this.withOptionalUserToken();
    try {
      const rawItems = trimmed
        ? (
            await client.im.chat.search(
              { params: { query: trimmed, page_size: Math.min(limit, 50) } },
              userAuth
            )
          ).data?.items ?? []
        : (
            await client.im.chat.list(
              { params: { page_size: Math.min(limit, 50), sort_type: 'ByActiveTimeDesc' } },
              userAuth
            )
          ).data?.items ?? [];

      return rawItems
        .filter(c => Boolean(c.chat_id))
        .map(c => ({
          chatId: String(c.chat_id),
          name: String(c.name ?? '').trim() || `未命名群聊 (${String(c.chat_id).slice(-6)})`,
          description: String(c.description ?? '').trim(),
          external: Boolean(c.external),
          chatMode: 'group'
        }));
    } catch {
      return [];
    }
  }

  /**
   * Fetches messages from a Feishu group chat with full pagination support for both
   * incremental sync and historical / since-date backfill.
   * Always returns messages in strict chronological order (oldest -> newest) so newer
   * rules naturally supersede older ones during AI curation.
   */
  async listGroupChatMessagesPaginated(params: {
    chatId: string;
    sinceIso?: string | null;
    untilIso?: string | null;
    maxMessages?: number;
    onPage?: (fetchedSoFar: number) => void;
    shouldAbort?: () => boolean;
  }): Promise<FetchedFeishuChatMessage[]> {
    const driver = this.resolveDriver();
    if (driver === 'disabled') return [];

    const maxMessages = Math.min(Math.max(params.maxMessages ?? 500, 1), 3000);
    const maxPages = Math.min(Math.ceil(maxMessages / 50) + 1, 65);

    const normalizeBoundary = (raw: string | null | undefined, endOfDay: boolean): string | null => {
      const trimmed = raw?.trim();
      if (!trimmed) return null;
      if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
        return endOfDay ? `${trimmed}T23:59:59+08:00` : `${trimmed}T00:00:00+08:00`;
      }
      const parsed = Date.parse(trimmed);
      if (!Number.isFinite(parsed)) return null;
      return new Date(parsed).toISOString();
    };

    const startIso = normalizeBoundary(params.sinceIso, false);
    const endIso = normalizeBoundary(params.untilIso, true);
    // With a start boundary, walk forward (asc) from that date;
    // for unbounded full history, walk backward (desc) up to maxMessages then reverse so we get the latest N messages!
    const fetchAsc = Boolean(startIso);
    const seen = new Set<string>();
    const collected: FetchedFeishuChatMessage[] = [];

    if (driver === 'lark-cli') {
      const bin = resolveLarkCliBinary()!;
      let resolvedIdentity: 'user' | 'bot' | null = null;
      let pageToken: string | null = null;

      for (let page = 0; page < maxPages && collected.length < maxMessages; page += 1) {
        if (params.shouldAbort?.()) break;
        const pageSize = Math.min(50, maxMessages - collected.length);
        const buildArgs = (asIdentity: 'user' | 'bot') => {
          const args = [
            'im',
            '+chat-messages-list',
            '--chat-id',
            params.chatId,
            '--no-reactions',
            '--order',
            fetchAsc ? 'asc' : 'desc',
            '--page-size',
            String(pageSize),
            '--as',
            asIdentity
          ];
          if (startIso) args.push('--start', startIso);
          if (endIso) args.push('--end', endIso);
          if (pageToken) args.push('--page-token', pageToken);
          return args;
        };

        let res;
        let userErrObj: Record<string, unknown> | undefined;
        if (resolvedIdentity) {
          res = await runLarkCli(bin, this.config.larkCliProfile, buildArgs(resolvedIdentity), 30_000);
        } else {
          const userRes = await runLarkCli(bin, this.config.larkCliProfile, buildArgs('user'), 30_000);
          if (userRes.ok) {
            resolvedIdentity = 'user';
            res = userRes;
          } else {
            userErrObj = userRes.json?.error as Record<string, unknown> | undefined;
            const botRes = await runLarkCli(bin, this.config.larkCliProfile, buildArgs('bot'), 30_000);
            if (botRes.ok) {
              resolvedIdentity = 'bot';
              res = botRes;
            } else {
              res = botRes;
            }
          }
        }
        if (!res.ok) {
          if (page === 0) {
            const botErrObj = res.json?.error as Record<string, unknown> | undefined;
            const userMissingScope =
              userErrObj?.subtype === 'missing_scope' ||
              String(userErrObj?.message ?? '').includes('missing required scope');
            const botNotInChat =
              Number(botErrObj?.code) === 230002 ||
              String(botErrObj?.message ?? '').includes('out of the chat');

            if (userMissingScope && botNotInChat) {
              throw new Error(
                '当前飞书账号尚未授予「读取群消息」权限（im:message.group_msg:get_as_user），且飞书机器人不在该群内。请重新扫码补授群消息权限，或先将飞书机器人拉进该群后重试。'
              );
            }
            if (userMissingScope) {
              const missing = Array.isArray(userErrObj?.missing_scopes)
                ? userErrObj.missing_scopes.join(', ')
                : 'im:message.group_msg:get_as_user';
              throw new Error(`飞书用户身份缺少群消息读取权限（${missing}），请扫码补授权限后重试。`);
            }
            if (botNotInChat) {
              throw new Error('飞书机器人不在该群内，无法以机器人身份读取历史消息，请先将机器人拉入群聊或完成用户扫码授权。');
            }
            throw new Error(
              String(botErrObj?.message || userErrObj?.message || res.stderr || res.stdout || '读取飞书群历史消息失败')
            );
          }
          break;
        }

        const data = (res.json?.data as Record<string, unknown> | undefined) ?? {};
        const list = (Array.isArray(data.messages) ? data.messages : []) as Array<
          Record<string, unknown>
        >;

        for (const m of list) {
          if (m.deleted) continue;
          const rawContent = typeof m.content === 'string' ? m.content.trim() : '';
          const msgType = String(m.msg_type ?? 'text');
          const mediaRefs = extractCliMediaRefs(msgType, rawContent);
          if (!rawContent && mediaRefs.length === 0) continue;
          const msgId = String(m.message_id ?? '');
          if (msgId && seen.has(msgId)) continue;
          if (msgId) seen.add(msgId);
          const sender = (m.sender as Record<string, unknown> | undefined) ?? {};
          collected.push({
            messageId: msgId,
            senderName: String(sender.name ?? '内部成员'),
            content: rawContent || (mediaRefs[0]?.kind === 'video' ? '[视频消息]' : '[图片消息]'),
            sentAt: normalizeFeishuTimestamp(m.create_time),
            mediaRefs: mediaRefs.length > 0 ? mediaRefs : undefined
          });
          if (collected.length >= maxMessages) break;
        }

        params.onPage?.(collected.length);

        const hasMore = Boolean(data.has_more);
        const nextToken = typeof data.page_token === 'string' && data.page_token.trim()
          ? data.page_token.trim()
          : null;
        if (!hasMore || !nextToken || list.length === 0) break;
        pageToken = nextToken;
      }
    } else {
      const client = this.sdkClient!;
      const userAuth = await this.withOptionalUserToken();
      let useUserAuth = Boolean(userAuth);
      let pageToken: string | undefined;

      const startSec = startIso ? Math.floor(Date.parse(startIso) / 1000) : null;
      const endSec = endIso ? Math.floor(Date.parse(endIso) / 1000) : null;

      for (let page = 0; page < maxPages && collected.length < maxMessages; page += 1) {
        if (params.shouldAbort?.()) break;
        const reqParams: {
          container_id_type: 'chat';
          container_id: string;
          sort_type: 'ByCreateTimeAsc' | 'ByCreateTimeDesc';
          page_size: number;
          start_time?: string;
          end_time?: string;
          page_token?: string;
        } = {
          container_id_type: 'chat',
          container_id: params.chatId,
          sort_type: fetchAsc ? 'ByCreateTimeAsc' : 'ByCreateTimeDesc',
          page_size: Math.min(50, maxMessages - collected.length)
        };
        if (startSec && Number.isFinite(startSec) && startSec > 0) {
          reqParams.start_time = String(startSec);
        }
        if (endSec && Number.isFinite(endSec) && endSec > 0) {
          reqParams.end_time = String(endSec);
        }
        if (pageToken) reqParams.page_token = pageToken;

        let res = useUserAuth
          ? await client.im.message.list({ params: reqParams }, userAuth).catch(() => null)
          : null;
        if (!res || res.code !== 0) {
          useUserAuth = false;
          res = await client.im.message.list({ params: reqParams });
        }
        if (res.code !== 0) {
          if (page === 0) {
            throw new Error(res.msg || '读取飞书群历史消息失败，请检查群权限');
          }
          break;
        }

        const items = res.data?.items ?? [];
        for (const m of items) {
          if (m.deleted || !m.body?.content) continue;
          const parsedMsg = parseOpenApiMessage(
            String(m.msg_type ?? 'text'),
            String(m.body?.content ?? '')
          );
          if (!parsedMsg.text && parsedMsg.mediaRefs.length === 0) continue;
          const msgId = String(m.message_id ?? '');
          if (msgId && seen.has(msgId)) continue;
          if (msgId) seen.add(msgId);
          collected.push({
            messageId: msgId,
            senderName: String(m.sender?.id ?? '内部成员'),
            content:
              parsedMsg.text ||
              (parsedMsg.mediaRefs[0]?.kind === 'video' ? '[视频消息]' : '[图片消息]'),
            sentAt: normalizeFeishuTimestamp(m.create_time),
            mediaRefs: parsedMsg.mediaRefs.length > 0 ? parsedMsg.mediaRefs : undefined
          });
          if (collected.length >= maxMessages) break;
        }

        params.onPage?.(collected.length);

        const nextToken = res.data?.page_token;
        if (!res.data?.has_more || !nextToken || items.length === 0) break;
        pageToken = nextToken;
      }
    }

    if (!fetchAsc) collected.reverse();
    return collected.sort((a, b) => Date.parse(a.sentAt) - Date.parse(b.sentAt));
  }

  /**
   * Fetches recent messages from an internal Feishu ops chat for incremental Q&A curation.
   */
  async listGroupChatMessages(
    chatId: string,
    sinceIso?: string | null,
    limit = 50
  ): Promise<FetchedFeishuChatMessage[]> {
    try {
      return await this.listGroupChatMessagesPaginated({
        chatId,
        sinceIso,
        maxMessages: limit
      });
    } catch {
      return [];
    }
  }

  /**
   * Downloads an embedded image, video, or whiteboard thumbnail from a Feishu document.
   * Enforces a maximum byte limit (default 200MB) to prevent OOM on oversized attachments.
   */
  async downloadDocMedia(
    token: string,
    type: 'media' | 'whiteboard' = 'media',
    options?: { maxBytes?: number }
  ): Promise<{ buffer: Buffer; contentType: string; filename: string }> {
    const maxBytes = options?.maxBytes ?? DEFAULT_DOC_MEDIA_MAX_BYTES;
    const driver = this.resolveDriver();
    if (driver === 'disabled') {
      throw new Error('飞书通道未启用，无法拉取文档素材');
    }

    if (driver === 'lark-cli') {
      const bin = resolveLarkCliBinary()!;
      const tmpBase = join(
        resolveLarkCliTmpDir(),
        `feishu_doc_${randomUUID().replace(/-/g, '').slice(0, 12)}`
      );
      const args = [
        'docs',
        '+media-download',
        '--token',
        token,
        '--type',
        type,
        '--output',
        tmpBase,
        '--overwrite'
      ];
      let res = await runLarkCli(bin, this.config.larkCliProfile, [...args, '--as', 'user'], 90_000);
      if (!res.ok && type === 'media') {
        // View-only Feishu docs restrict `+media-download` (export permission); fall back to official `+media-preview`
        res = await runLarkCli(
          bin,
          this.config.larkCliProfile,
          ['docs', '+media-preview', '--token', token, '--output', tmpBase, '--overwrite', '--as', 'user'],
          90_000
        );
      }
      if (!res.ok) {
        res = await runLarkCli(bin, this.config.larkCliProfile, [...args, '--as', 'bot'], 90_000);
      }
      if (!res.ok) {
        const errObj = res.json?.error as { message?: string } | undefined;
        throw new Error(errObj?.message || res.stderr || res.stdout || '下载飞书文档素材失败');
      }
      const data = (res.json?.data as Record<string, unknown> | undefined) ?? {};
      const savedPath = String(data.saved_path ?? '').trim() || tmpBase;
      try {
        const fileStat = await stat(savedPath);
        if (maxBytes && fileStat.size > maxBytes) {
          throw buildMediaTooLargeError(maxBytes);
        }
        const buffer = await readFile(savedPath);
        return {
          buffer,
          contentType: String(data.content_type ?? 'application/octet-stream'),
          filename: basename(savedPath)
        };
      } finally {
        await rm(savedPath, { force: true }).catch(() => {});
      }
    }

    const client = this.sdkClient!;
    const userAuth = await this.withOptionalUserToken();
    try {
      const res =
        type === 'whiteboard'
          ? await client.board.v1.whiteboard.downloadAsImage(
              { path: { whiteboard_id: token } },
              userAuth
            )
          : await client.drive.media.download({ path: { file_token: token } }, userAuth);
      const headers = (res.headers ?? {}) as Record<string, string | undefined>;
      const rawLength = Number(headers['content-length'] ?? headers['Content-Length'] ?? 0);
      const stream = res.getReadableStream();
      if (maxBytes && Number.isFinite(rawLength) && rawLength > maxBytes) {
        stream.destroy();
        throw buildMediaTooLargeError(maxBytes);
      }
      const buffer = await readableToBuffer(stream, maxBytes);
      return {
        buffer,
        contentType:
          headers['content-type'] ??
          (type === 'whiteboard' ? 'image/png' : 'application/octet-stream'),
        filename: `feishu_${type}_${token.slice(0, 12)}`
      };
    } catch (err) {
      const rawStatus =
        (err as { response?: { status?: number }; statusCode?: number })?.response?.status ??
        (err as { statusCode?: number })?.statusCode;
      const errMsg = err instanceof Error ? err.message : String(err);
      if (rawStatus === 403 || /\b403\b/.test(errMsg)) {
        const forbidden = new Error(
          '飞书原文档限制了该图片的下载权限（通常为文档仅允许编辑者下载/复制），请点击右上角「打开飞书原文档」查看'
        ) as Error & { statusCode?: number };
        forbidden.statusCode = 403;
        throw forbidden;
      }
      throw err;
    }
  }

  /**
   * Downloads an image or video resource attached to a Feishu group chat message.
   */
  async downloadChatMessageResource(params: {
    messageId: string;
    fileKey: string;
    resourceType: 'image' | 'file';
  }): Promise<{ buffer: Buffer; contentType: string; filename: string }> {
    const driver = this.resolveDriver();
    if (driver === 'disabled') {
      throw new Error('飞书通道未启用，无法下载群消息媒体');
    }

    if (driver === 'lark-cli') {
      const bin = resolveLarkCliBinary()!;
      const tmpBase = join(
        resolveLarkCliTmpDir(),
        `feishu_im_${randomUUID().replace(/-/g, '').slice(0, 12)}`
      );
      const args = [
        'im',
        '+messages-resources-download',
        '--message-id',
        params.messageId,
        '--file-key',
        params.fileKey,
        '--type',
        params.resourceType,
        '--output',
        tmpBase
      ];
      let res = await runLarkCli(bin, this.config.larkCliProfile, [...args, '--as', 'user'], 45_000);
      if (!res.ok) {
        res = await runLarkCli(bin, this.config.larkCliProfile, [...args, '--as', 'bot'], 45_000);
      }
      if (!res.ok) {
        const errObj = res.json?.error as { message?: string } | undefined;
        throw new Error(errObj?.message || res.stderr || res.stdout || '下载飞书群消息资源失败');
      }
      const data = (res.json?.data as Record<string, unknown> | undefined) ?? {};
      const savedPath = String(data.saved_path ?? data.path ?? '').trim() || tmpBase;
      try {
        const buffer = await readFile(savedPath);
        return {
          buffer,
          contentType: String(data.content_type ?? 'application/octet-stream'),
          filename: basename(savedPath)
        };
      } finally {
        await rm(savedPath, { force: true }).catch(() => {});
      }
    }

    const client = this.sdkClient!;
    const userAuth = await this.withOptionalUserToken();
    let res;
    try {
      res = await client.im.messageResource.get(
        {
          path: { message_id: params.messageId, file_key: params.fileKey },
          params: { type: params.resourceType }
        },
        userAuth
      );
    } catch {
      res = await client.im.messageResource.get({
        path: { message_id: params.messageId, file_key: params.fileKey },
        params: { type: params.resourceType }
      });
    }
    const buffer = await readableToBuffer(res.getReadableStream());
    const headers = (res.headers ?? {}) as Record<string, string | undefined>;
    return {
      buffer,
      contentType: headers['content-type'] ?? 'application/octet-stream',
      filename: `${params.fileKey.slice(0, 16)}`
    };
  }

  /**
   * Sends a human-handoff or 48h-wakeup operational alert to the configured Feishu ops group.
   */
  async sendOpsAlert(text: string): Promise<{ ok: boolean; error?: string }> {
    if (!this.config.alertChatId) {
      return { ok: false, error: '未配置 FEISHU_ALERT_CHAT_ID' };
    }
    const driver = this.resolveDriver();
    if (driver === 'disabled') {
      return { ok: false, error: '飞书通道未启用' };
    }

    try {
      if (driver === 'openapi' && this.sdkClient) {
        const res = await this.sdkClient.im.message.create({
          params: { receive_id_type: 'chat_id' },
          data: {
            receive_id: this.config.alertChatId,
            msg_type: 'text',
            content: JSON.stringify({ text })
          }
        });
        return { ok: res.code === 0, error: res.msg };
      }

      if (driver === 'lark-cli') {
        const bin = resolveLarkCliBinary()!;
        let res = await runLarkCli(bin, this.config.larkCliProfile, [
          'im',
          '+messages-send',
          '--chat-id',
          this.config.alertChatId,
          '--text',
          text,
          '--as',
          'bot'
        ]);
        if (!res.ok) {
          res = await runLarkCli(bin, this.config.larkCliProfile, [
            'im',
            '+messages-send',
            '--chat-id',
            this.config.alertChatId,
            '--text',
            text,
            '--as',
            'user'
          ]);
        }
        return { ok: res.ok, error: res.stderr || res.stdout };
      }
      return { ok: false, error: '无可用飞书发送方式' };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : '飞书告警发送失败' };
    }
  }
}
