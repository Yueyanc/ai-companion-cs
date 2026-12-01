import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import * as Lark from '@larksuiteoapi/node-sdk';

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

export interface FetchedFeishuChatMessage {
  messageId: string;
  senderName: string;
  content: string;
  sentAt: string;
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
      if (stdout) {
        try {
          json = JSON.parse(stdout) as Record<string, unknown>;
        } catch {
          // Non-JSON
        }
      }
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

function parseOpenApiMessageText(msgType: string, rawContent: string): string {
  try {
    const parsed = JSON.parse(rawContent) as Record<string, unknown>;
    if (msgType === 'text' && typeof parsed.text === 'string') return parsed.text.trim();
    if (msgType === 'post') {
      const locale =
        (parsed.zh_cn as Record<string, unknown> | undefined) ??
        (parsed.en_us as Record<string, unknown> | undefined) ??
        parsed;
      const parts: string[] = [];
      if (typeof locale.title === 'string' && locale.title.trim()) parts.push(locale.title.trim());
      const rows = Array.isArray(locale.content) ? locale.content : [];
      for (const row of rows) {
        if (!Array.isArray(row)) continue;
        const line = row
          .map(node =>
            node && typeof node === 'object' && typeof (node as Record<string, unknown>).text === 'string'
              ? String((node as Record<string, unknown>).text)
              : ''
          )
          .join('')
          .trim();
        if (line) parts.push(line);
      }
      return parts.join('\n').trim();
    }
    return '';
  } catch {
    return rawContent.trim();
  }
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
      const md = rawMd.replace(/^\s*<title>[\s\S]*?<\/title>\s*/i, '').trim();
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

    const [metaRes, rawRes] = await Promise.all([
      client.docx.document.get({ path: { document_id: targetDocId } }, userAuth),
      client.docx.document.rawContent({ path: { document_id: targetDocId } }, userAuth)
    ]);

    const contentMarkdown = String(rawRes.data?.content ?? '').trim();
    if (!contentMarkdown && rawRes.code !== 0) {
      throw new Error(rawRes.msg || '读取飞书文档正文失败，请检查 docx:document:readonly 权限');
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

      // 1. Discover all Wiki spaces -> recursively traverse nodes
      const spacesRes = await runLarkCli(
        bin,
        this.config.larkCliProfile,
        ['wiki', '+space-list', '--as', 'user'],
        20_000
      );
      const spacesData = (spacesRes.json?.data as Record<string, unknown> | undefined) ?? {};
      const spaces = (spacesData.items ?? spacesData.spaces ?? []) as Array<Record<string, unknown>>;

      const walkCliWiki = async (
        spaceId: string,
        pathPrefix: string[],
        parentNodeToken?: string,
        depth = 0
      ) => {
        if (depth > 5 || discovered.size >= maxDocs) return;
        const args = ['wiki', '+node-list', '--space-id', spaceId, '--as', 'user'];
        if (parentNodeToken) args.push('--parent-node-token', parentNodeToken);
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
              folderPath: pathPrefix
            });
          }
          if (node.has_child && nodeToken) {
            await walkCliWiki(spaceId, [...pathPrefix, title || '子节点'], nodeToken, depth + 1);
          }
        }
      };

      for (const space of spaces) {
        const spaceId = String(space.space_id ?? '').trim();
        const spaceName = String(space.name ?? '').trim() || `知识库 ${spaceId.slice(0, 6)}`;
        if (spaceId) await walkCliWiki(spaceId, [spaceName]);
      }

      // 2. Recursively walk Drive root and subfolders
      const visitedFolders = new Set<string>();
      const walkCliDrive = async (
        folderToken?: string,
        pathPrefix: string[] = ['飞书云盘'],
        depth = 0
      ) => {
        if (depth > 5 || discovered.size >= maxDocs) return;
        const key = folderToken || '__root__';
        if (visitedFolders.has(key)) return;
        visitedFolders.add(key);

        let pageToken = '';
        for (let page = 0; page < 5 && discovered.size < maxDocs; page += 1) {
          const params: Record<string, unknown> = { page_size: 50 };
          if (folderToken) params.folder_token = folderToken;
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
              await walkCliDrive(token, [...pathPrefix, title || '未命名文件夹'], depth + 1);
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
                folderPath: pathPrefix
              });
            }
          }
          pageToken = String(data.next_page_token ?? '');
          if (!data.has_more || !pageToken) break;
        }
      };

      await walkCliDrive();
      return [...discovered.values()];
    }

    // OpenAPI mode (using scanned User Access Token when available!)
    const client = this.sdkClient!;
    const userAuth = await this.withOptionalUserToken();

    // 1. All Wiki spaces -> recursive nodes
    try {
      const spacesRes = await client.wiki.space.list({ params: { page_size: 50 } }, userAuth);
      const walkOpenApiWiki = async (
        spaceId: string,
        pathPrefix: string[],
        parentNodeToken?: string,
        depth = 0
      ) => {
        if (depth > 5 || discovered.size >= maxDocs) return;
        const res = await client.wiki.spaceNode.list(
          {
            path: { space_id: spaceId },
            params: { page_size: 50, parent_node_token: parentNodeToken }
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
              folderPath: pathPrefix
            });
          }
          if (node.has_child && node.node_token) {
            await walkOpenApiWiki(spaceId, [...pathPrefix, title], node.node_token, depth + 1);
          }
        }
      };
      for (const space of spacesRes.data?.items ?? []) {
        if (space.space_id) {
          const spaceName = space.name?.trim() || `知识库 ${space.space_id.slice(0, 6)}`;
          await walkOpenApiWiki(space.space_id, [spaceName]);
        }
      }
    } catch {
      // Continue to Drive scan even if Wiki permission isn't enabled
    }

    // 2. Drive root & recursive folders
    const visitedFolders = new Set<string>();
    const walkOpenApiDrive = async (
      folderToken?: string,
      pathPrefix: string[] = ['飞书云盘'],
      depth = 0
    ) => {
      if (depth > 5 || discovered.size >= maxDocs) return;
      const key = folderToken || '__root__';
      if (visitedFolders.has(key)) return;
      visitedFolders.add(key);

      try {
        let pageToken: string | undefined;
        for (let page = 0; page < 5 && discovered.size < maxDocs; page += 1) {
          const res = await client.drive.file.list(
            {
              params: {
                folder_token: folderToken,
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
              await walkOpenApiDrive(
                file.token,
                [...pathPrefix, file.name?.trim() || '未命名文件夹'],
                depth + 1
              );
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
                folderPath: pathPrefix
              });
            }
          }
          pageToken = res.data?.next_page_token;
          if (!res.data?.has_more || !pageToken) break;
        }
      } catch {
        // Ignore inaccessible folder
      }
    };

    await walkOpenApiDrive();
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
   * Fetches recent messages from an internal Feishu ops chat for sanitized Q&A distillation.
   */
  async listGroupChatMessages(
    chatId: string,
    sinceIso?: string | null,
    limit = 40
  ): Promise<FetchedFeishuChatMessage[]> {
    const driver = this.resolveDriver();
    if (driver === 'disabled') return [];

    if (driver === 'lark-cli') {
      const bin = resolveLarkCliBinary()!;
      const buildArgs = (asIdentity: 'user' | 'bot') => {
        const args = [
          'im',
          '+chat-messages-list',
          '--chat-id',
          chatId,
          '--no-reactions',
          '--order',
          'desc',
          '--page-size',
          String(Math.min(limit, 50)),
          '--as',
          asIdentity
        ];
        if (sinceIso) args.push('--start', sinceIso);
        return args;
      };
      let res = await runLarkCli(bin, this.config.larkCliProfile, buildArgs('user'));
      if (!res.ok) {
        res = await runLarkCli(bin, this.config.larkCliProfile, buildArgs('bot'));
      }
      if (!res.ok) return [];
      const list = ((res.json?.data as { messages?: Array<Record<string, unknown>> } | undefined)
        ?.messages ?? []) as Array<Record<string, unknown>>;
      return list
        .filter(m => !m.deleted && typeof m.content === 'string' && m.content.trim().length > 0)
        .map(m => {
          const sender = (m.sender as Record<string, unknown> | undefined) ?? {};
          return {
            messageId: String(m.message_id ?? ''),
            senderName: String(sender.name ?? '内部成员'),
            content: String(m.content ?? '').trim(),
            sentAt: String(m.create_time ?? new Date().toISOString())
          };
        })
        .reverse();
    }

    const client = this.sdkClient!;
    const userAuth = await this.withOptionalUserToken();
    const params: {
      container_id_type: 'chat';
      container_id: string;
      sort_type: 'ByCreateTimeDesc';
      page_size: number;
      start_time?: string;
    } = {
      container_id_type: 'chat',
      container_id: chatId,
      sort_type: 'ByCreateTimeDesc',
      page_size: Math.min(limit, 50)
    };
    if (sinceIso) {
      const sec = Math.floor(Date.parse(sinceIso) / 1000);
      if (Number.isFinite(sec) && sec > 0) params.start_time = String(sec);
    }

    let res = await client.im.message.list({ params }, userAuth).catch(() => null);
    if (!res || res.code !== 0) {
      res = await client.im.message.list({ params });
    }
    const items = res.data?.items ?? [];
    return items
      .filter(m => !m.deleted && m.body?.content)
      .map(m => ({
        messageId: String(m.message_id ?? ''),
        senderName: String(m.sender?.id ?? '内部成员'),
        content: parseOpenApiMessageText(String(m.msg_type ?? 'text'), String(m.body?.content ?? '')),
        sentAt: m.create_time
          ? new Date(Number(m.create_time)).toISOString()
          : new Date().toISOString()
      }))
      .filter(m => m.content.length > 0)
      .reverse();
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
