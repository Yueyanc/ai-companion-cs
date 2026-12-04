import { decrypt, getSignature } from '@wecom/crypto';
import { XMLParser } from 'fast-xml-parser';

export interface WeComKfConfig {
  corpId: string;
  kfSecret: string;
  token: string;
  encodingAesKey: string;
  defaultOpenKfId: string;
  defaultServicerUserId: string;
}

export interface WeComSyncedMessage {
  msgid: string;
  open_kfid: string;
  external_userid?: string;
  send_time: number;
  origin: number; // 3 = customer, 4 = system event, 5 = servicer
  servicer_userid?: string;
  msgtype: string;
  text?: { content?: string; menu_id?: string };
  image?: { media_id?: string };
  video?: { media_id?: string };
  event?: {
    event_type?: string;
    open_kfid?: string;
    external_userid?: string;
    scene?: string;
    welcome_code?: string;
    fail_msgid?: string;
    fail_type?: number;
  };
}

export const WECOM_FAIL_TYPE_LABELS: Record<number, string> = {
  0: '未知原因',
  1: '客服账号已删除',
  2: '应用已关闭',
  4: '会话已过期（超过 48 小时未互动）',
  5: '会话已关闭',
  6: '超过 48 小时 5 条回复上限',
  7: '未绑定视频号',
  8: '主体未验证',
  9: '未绑定视频号且主体未验证',
  10: '客户拒收消息',
  11: '企业微信内部错误',
  12: '企业未认证或接待人数达上限',
  13: '触发微信安全风控限制（含敏感词或外部链接）',
  14: '其他下发失败'
};

export function describeWeComFailType(failType?: number | null): string {
  if (typeof failType !== 'number' || !Number.isFinite(failType)) {
    return '微信下发失败';
  }
  return WECOM_FAIL_TYPE_LABELS[failType] ?? `微信下发失败（错误码 ${failType}）`;
}

const WECOM_URL_REGEX = /https?:\/\/[^\s\u4e00-\u9fff<>'"）)】」》]+/gi;
const WECOM_NAKED_DOMAIN_REGEX =
  /(?<![@\w/])(?:www\.)?[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.(?:com|cn|net|org|io|one|tel|cc|top|xyz|app|me|co|vip|shop|site|store|info|biz|tv|gg|hk|tw|uk|us|de|jp)(?:\/[^\s\u4e00-\u9fff<>'"）)】」》]*)?/gi;

const WECOM_RISKY_TERM_REPLACEMENTS: Array<[RegExp, string]> = [
  [/苹果\s*ID\s*购买|买苹果\s*ID|海外\s*Apple\s*ID\s*购买/gi, '海外 Apple 账号准备'],
  [/邮箱和?账号购买|账号购买|买号|卖号/gi, '账号准备'],
  [/满月白号|白号/gi, '常用稳定邮箱号'],
  [/电脑端?的?魔法|魔法工具|魔法上网|魔法/gi, '合规海外网络环境'],
  [/机场共享网络|机场线路|机场/gi, '公共共享线路'],
  [/科学上网|翻墙|梯子|小火箭|VPN/gi, '海外网络工具'],
  [/破解版|盗版/gi, '常用历史版本'],
  [/接码平台|海外接码|接码/gi, '海外手机号验证'],
  [/提取码\s*[:：]?\s*[a-zA-Z0-9]{4,8}/gi, '']
];

export interface WeComSafetySanitizeResult {
  text: string;
  changed: boolean;
  strippedUrlCount: number;
  replacedTerms: string[];
}

/**
 * Deterministically removes external URLs / naked domains and replaces high-risk
 * keywords that trigger Enterprise WeChat `msg_send_fail` (`fail_type=13`).
 */
export function sanitizeForWeComSafety(input: string): WeComSafetySanitizeResult {
  let text = input.replace(/\r\n?/g, '\n');
  let strippedUrlCount = 0;
  const replacedTerms: string[] = [];

  text = text.replace(WECOM_URL_REGEX, () => {
    strippedUrlCount += 1;
    return '';
  });

  text = text.replace(WECOM_NAKED_DOMAIN_REGEX, () => {
    strippedUrlCount += 1;
    return '';
  });

  for (const [pattern, replacement] of WECOM_RISKY_TERM_REPLACEMENTS) {
    text = text.replace(pattern, matched => {
      if (!replacedTerms.includes(matched)) replacedTerms.push(matched);
      return replacement;
    });
  }

  // Clean up lines that became empty label stubs after stripping URLs (e.g. "备用：" or "或者  或")
  const cleanedLines: string[] = [];
  for (const rawLine of text.split('\n')) {
    let line = rawLine
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/^\s*(?:或者|或|以及|和)\s*(?:或者|或)?\s*$/u, '')
      .replace(/\s*(?:或者|或)\s*$/u, '')
      .trim();

    if (!line) {
      if (cleanedLines.length > 0 && cleanedLines[cleanedLines.length - 1] !== '') {
        cleanedLines.push('');
      }
      continue;
    }

    // Drop dangling stub lines like "备用：" / "苹果 ID 购买：" / "下载地址：" that only introduced a URL
    if (
      /^(?:备用|地址|链接|入口|下载地址|电脑[^\n：:]{0,12}地址|[^\n：:]{1,12}购买|[^\n：:]{1,12}准备|[^\n：:]{1,12}验证|剪映[^\n：:]{0,8}|剪流)\s*[:：]\s*$/u.test(
        line
      )
    ) {
      continue;
    }

    // Trim trailing colon left when URL was stripped at end of a sentence
    line = line.replace(/(?:可以用|参考|见|打开|访问|下载)\s*[:：]?\s*$/u, '（具体入口请在教程文档里查看）');
    cleanedLines.push(line);
  }

  const finalText = cleanedLines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return {
    text: finalText,
    changed: finalText !== input.replace(/\r\n?/g, '\n').trim(),
    strippedUrlCount,
    replacedTerms
  };
}

export interface WeComCallbackEvent {
  token: string;
  openKfId: string;
  msgType?: string;
  eventType?: string;
}

export const WECOM_TEXT_MAX_UTF8_BYTES = 2048;
export const WECOM_TEXT_CHUNK_MAX_UTF8_BYTES = 1900;

/**
 * Truncates a string so its UTF-8 byte length never exceeds `maxBytes`,
 * iterating by Unicode code points to avoid splitting multi-byte chars or surrogate pairs.
 */
export function truncateUtf8Bytes(input: string, maxBytes = WECOM_TEXT_MAX_UTF8_BYTES): string {
  if (maxBytes <= 0 || !input) return '';
  if (Buffer.byteLength(input, 'utf8') <= maxBytes) return input;
  let out = '';
  let usedBytes = 0;
  for (const ch of input) {
    const chBytes = Buffer.byteLength(ch, 'utf8');
    if (usedBytes + chBytes > maxBytes) break;
    out += ch;
    usedBytes += chBytes;
  }
  return out;
}

function splitCodepointsByUtf8Bytes(input: string, maxBytes: number): string[] {
  const chunks: string[] = [];
  let current = '';
  let usedBytes = 0;
  for (const ch of input) {
    const chBytes = Buffer.byteLength(ch, 'utf8');
    if (current && usedBytes + chBytes > maxBytes) {
      chunks.push(current);
      current = ch;
      usedBytes = chBytes;
    } else {
      current += ch;
      usedBytes += chBytes;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

function packSegmentsByUtf8Bytes(
  segments: string[],
  joiner: string,
  maxBytes: number,
  splitOversized: (segment: string) => string[]
): string[] {
  const result: string[] = [];
  let current = '';

  const flush = () => {
    const trimmed = current.trim();
    if (trimmed) result.push(trimmed);
    current = '';
  };

  for (const raw of segments) {
    const seg = raw.trim();
    if (!seg) continue;

    if (Buffer.byteLength(seg, 'utf8') > maxBytes) {
      flush();
      for (const sub of splitOversized(seg)) {
        const subTrimmed = sub.trim();
        if (subTrimmed) result.push(subTrimmed);
      }
      continue;
    }

    if (!current) {
      current = seg;
      continue;
    }

    const candidate = `${current}${joiner}${seg}`;
    if (Buffer.byteLength(candidate, 'utf8') <= maxBytes) {
      current = candidate;
    } else {
      flush();
      current = seg;
    }
  }

  flush();
  return result;
}

/**
 * Splits a long WeCom KF text message into UTF-8 byte-safe chunks (<= maxBytes, default 1900B
 * under WeCom's hard 2048-byte limit) at paragraph -> line -> URL-safe sentence -> codepoint boundaries.
 */
export function splitWeComTextByUtf8Bytes(
  input: string,
  maxBytes = WECOM_TEXT_CHUNK_MAX_UTF8_BYTES
): string[] {
  const normalized = input.replace(/\r\n?/g, '\n').trim();
  if (!normalized) return [];
  const limit = Math.max(16, Math.min(maxBytes, WECOM_TEXT_MAX_UTF8_BYTES));
  if (Buffer.byteLength(normalized, 'utf8') <= limit) {
    return [normalized];
  }

  const splitBySentenceOrCodepoint = (line: string): string[] => {
    const sentences = line
      .split(/(?<=[。！？；])|(?<=[!?])\s+/)
      .map(s => s.trim())
      .filter(Boolean);
    if (sentences.length <= 1) {
      return splitCodepointsByUtf8Bytes(line, limit);
    }
    return packSegmentsByUtf8Bytes(sentences, '', limit, seg =>
      splitCodepointsByUtf8Bytes(seg, limit)
    );
  };

  const splitByLine = (para: string): string[] => {
    const lines = para.split('\n');
    if (lines.length <= 1) {
      return splitBySentenceOrCodepoint(para);
    }
    return packSegmentsByUtf8Bytes(lines, '\n', limit, splitBySentenceOrCodepoint);
  };

  const paragraphs = normalized.split(/\n{2,}/);
  return packSegmentsByUtf8Bytes(paragraphs, '\n\n', limit, splitByLine);
}

const WECOM_API_BASE = 'https://qyapi.weixin.qq.com/cgi-bin';
const xmlParser = new XMLParser({ ignoreAttributes: true, parseTagValue: false });

export class WeComKfClient {
  private accessTokenCache: { token: string; expiresAtMs: number } | null = null;

  constructor(private readonly config: WeComKfConfig) {}

  isConfigured(): boolean {
    return Boolean(this.config.corpId && this.config.kfSecret);
  }

  isCallbackConfigured(): boolean {
    return Boolean(this.config.token && this.config.encodingAesKey);
  }

  resetTokenCache(): void {
    this.accessTokenCache = null;
  }

  async testAccessToken(): Promise<void> {
    this.resetTokenCache();
    await this.getAccessToken();
  }

  /**
   * Handles WeCom GET URL verification using official `@wecom/crypto`.
   */
  verifyCallbackUrl(params: {
    msgSignature: string;
    timestamp: string;
    nonce: string;
    echostr: string;
  }): string {
    if (!this.isCallbackConfigured()) {
      throw new Error('未配置 WECOM_KF_TOKEN / WECOM_KF_ENCODING_AES_KEY');
    }
    const expected = getSignature(
      this.config.token,
      params.timestamp,
      params.nonce,
      params.echostr
    );
    if (expected !== params.msgSignature) {
      throw new Error('企业微信回调签名校验失败');
    }
    const decoded = decrypt(this.config.encodingAesKey, params.echostr);
    return decoded.message;
  }

  /**
   * Verifies and decrypts WeCom POST XML callback using official `@wecom/crypto`.
   */
  parseCallbackEvent(params: {
    msgSignature: string;
    timestamp: string;
    nonce: string;
    rawXmlBody: string;
  }): WeComCallbackEvent {
    if (!this.isCallbackConfigured()) {
      throw new Error('未配置 WECOM_KF_TOKEN / WECOM_KF_ENCODING_AES_KEY');
    }
    const outer = xmlParser.parse(params.rawXmlBody) as { xml?: { Encrypt?: string } };
    const encrypted = String(outer.xml?.Encrypt ?? '');
    if (!encrypted) {
      throw new Error('回调 XML 缺少 Encrypt 字段');
    }

    const expected = getSignature(this.config.token, params.timestamp, params.nonce, encrypted);
    if (expected !== params.msgSignature) {
      throw new Error('企业微信回调消息签名校验失败');
    }

    const decoded = decrypt(this.config.encodingAesKey, encrypted);
    const inner = xmlParser.parse(decoded.message) as {
      xml?: { MsgType?: string; Event?: string; Token?: string; OpenKfId?: string };
    };
    return {
      token: String(inner.xml?.Token ?? ''),
      openKfId: String(inner.xml?.OpenKfId ?? this.config.defaultOpenKfId),
      msgType: inner.xml?.MsgType ? String(inner.xml.MsgType) : undefined,
      eventType: inner.xml?.Event ? String(inner.xml.Event) : undefined
    };
  }

  private async getAccessToken(): Promise<string> {
    if (!this.isConfigured()) {
      throw new Error('未配置 WECOM_CORP_ID / WECOM_KF_SECRET');
    }
    const now = Date.now();
    if (this.accessTokenCache && this.accessTokenCache.expiresAtMs > now) {
      return this.accessTokenCache.token;
    }

    const url = `${WECOM_API_BASE}/gettoken?corpid=${encodeURIComponent(
      this.config.corpId
    )}&corpsecret=${encodeURIComponent(this.config.kfSecret)}`;
    const res = await fetch(url);
    const json = (await res.json()) as {
      errcode?: number;
      errmsg?: string;
      access_token?: string;
      expires_in?: number;
    };
    if (!res.ok || json.errcode !== 0 || !json.access_token) {
      throw new Error(json.errmsg || `获取企业微信 access_token 失败 (${res.status})`);
    }

    this.accessTokenCache = {
      token: json.access_token,
      expiresAtMs: now + (json.expires_in ?? 7200) * 1000 - 180_000
    };
    return this.accessTokenCache.token;
  }

  /**
   * 1. `kf/sync_msg`: Pulls encrypted message events using persistent cursor pagination.
   */
  async syncMessages(params: {
    cursor?: string | null;
    token?: string;
    openKfId?: string;
    limit?: number;
  }): Promise<{
    nextCursor: string;
    hasMore: boolean;
    messages: WeComSyncedMessage[];
  }> {
    const accessToken = await this.getAccessToken();
    const body: Record<string, unknown> = {
      limit: Math.min(Math.max(params.limit ?? 100, 1), 1000)
    };
    if (params.cursor) body.cursor = params.cursor;
    if (params.token) body.token = params.token;
    if (params.openKfId) body.open_kfid = params.openKfId;

    const res = await fetch(`${WECOM_API_BASE}/kf/sync_msg?access_token=${encodeURIComponent(accessToken)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const json = (await res.json()) as {
      errcode?: number;
      errmsg?: string;
      next_cursor?: string;
      has_more?: number;
      msg_list?: WeComSyncedMessage[];
    };
    if (!res.ok || json.errcode !== 0) {
      throw new Error(json.errmsg || `kf/sync_msg 调用失败 (${json.errcode ?? res.status})`);
    }
    return {
      nextCursor: json.next_cursor ?? params.cursor ?? '',
      hasMore: json.has_more === 1,
      messages: Array.isArray(json.msg_list) ? json.msg_list : []
    };
  }

  /**
   * 1b. `media/get`: Downloads temporary image or video sent by a WeChat customer / servicer.
   */
  async downloadMedia(mediaId: string): Promise<{
    buffer: Buffer;
    contentType: string;
    filename: string;
  }> {
    const accessToken = await this.getAccessToken();
    const res = await fetch(
      `${WECOM_API_BASE}/media/get?access_token=${encodeURIComponent(accessToken)}&media_id=${encodeURIComponent(mediaId)}`
    );
    const contentType = res.headers.get('content-type') ?? 'application/octet-stream';
    if (!res.ok) {
      throw new Error(`企微临时素材下载失败 (${res.status})`);
    }
    if (contentType.includes('application/json') || contentType.includes('text/plain')) {
      const json = (await res.json().catch(() => ({}))) as { errcode?: number; errmsg?: string };
      throw new Error(json.errmsg || `企微临时素材下载失败 (${json.errcode ?? res.status})`);
    }
    const disposition = res.headers.get('content-disposition') ?? '';
    const fnMatch = disposition.match(/filename\*?=(?:UTF-8''|")?([^";\r\n]+)/i);
    const filename = fnMatch?.[1]
      ? decodeURIComponent(fnMatch[1].replace(/"/g, '').trim())
      : `wecom_${mediaId.slice(0, 10)}`;
    const arrayBuf = await res.arrayBuffer();
    return {
      buffer: Buffer.from(arrayBuf),
      contentType,
      filename
    };
  }

  /**
   * 2. `kf/send_msg`: Sends a text reply to a customer within their 48h / 5-msg window.
   */
  async sendTextMessage(params: {
    openKfId: string;
    externalUserId: string;
    content: string;
    msgid?: string;
  }): Promise<{ ok: boolean; msgid?: string; error?: string }> {
    if (!this.isConfigured()) {
      return { ok: false, error: '未配置企业微信「微信客服」凭据' };
    }
    try {
      const accessToken = await this.getAccessToken();
      const payload: Record<string, unknown> = {
        touser: params.externalUserId,
        open_kfid: params.openKfId,
        msgtype: 'text',
        text: { content: truncateUtf8Bytes(params.content, WECOM_TEXT_MAX_UTF8_BYTES) }
      };
      if (params.msgid) payload.msgid = params.msgid;

      const res = await fetch(
        `${WECOM_API_BASE}/kf/send_msg?access_token=${encodeURIComponent(accessToken)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        }
      );
      const json = (await res.json()) as { errcode?: number; errmsg?: string; msgid?: string };
      if (!res.ok || json.errcode !== 0) {
        const friendly95018 =
          json.errcode === 95018
            ? '会话当前已转交企微人工接待或已超 48h 窗口，无法再通过 API 发消息（请到企微客户端回复，或先点「交还 AI 陪跑」）'
            : null;
        return {
          ok: false,
          error:
            friendly95018 ??
            `kf/send_msg 返回错误 (${json.errcode ?? res.status})${json.errmsg ? `: ${json.errmsg}` : ''}`
        };
      }
      return { ok: true, msgid: json.msgid };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : '微信客服发消息异常' };
    }
  }

  /**
   * 2b. `media/upload`: Uploads a temporary image (<=10MB) or MP4 video (<=10MB) to Enterprise WeChat
   * and returns the temporary `media_id` (valid for 3 days) for `kf/send_msg`.
   */
  async uploadTempMedia(params: {
    type: 'image' | 'video';
    buffer: Buffer;
    filename: string;
    mediaType: string;
  }): Promise<{ ok: boolean; mediaId?: string; error?: string }> {
    if (!this.isConfigured()) {
      return { ok: false, error: '未配置企业微信「微信客服」凭据' };
    }
    try {
      const accessToken = await this.getAccessToken();
      const form = new FormData();
      const safeName =
        params.filename.trim().replace(/["\r\n]/g, '') ||
        (params.type === 'video' ? 'video.mp4' : 'image.jpg');
      form.append(
        'media',
        new Blob([new Uint8Array(params.buffer)], {
          type: params.mediaType || (params.type === 'video' ? 'video/mp4' : 'image/jpeg')
        }),
        safeName
      );

      const res = await fetch(
        `${WECOM_API_BASE}/media/upload?access_token=${encodeURIComponent(accessToken)}&type=${encodeURIComponent(params.type)}`,
        {
          method: 'POST',
          body: form
        }
      );
      const json = (await res.json()) as {
        errcode?: number;
        errmsg?: string;
        media_id?: string;
      };
      if (!res.ok || json.errcode !== 0 || !json.media_id) {
        return {
          ok: false,
          error: json.errmsg || `media/upload 上传失败 (${json.errcode ?? res.status})`
        };
      }
      return { ok: true, mediaId: json.media_id };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : '企微临时素材上传异常'
      };
    }
  }

  /**
   * 2c. `kf/send_msg` (image / video): Sends a previously uploaded temporary image or video to a customer.
   */
  async sendMediaMessage(params: {
    openKfId: string;
    externalUserId: string;
    kind: 'image' | 'video';
    mediaId: string;
    msgid?: string;
  }): Promise<{ ok: boolean; msgid?: string; error?: string }> {
    if (!this.isConfigured()) {
      return { ok: false, error: '未配置企业微信「微信客服」凭据' };
    }
    try {
      const accessToken = await this.getAccessToken();
      const payload: Record<string, unknown> = {
        touser: params.externalUserId,
        open_kfid: params.openKfId,
        msgtype: params.kind,
        [params.kind]: { media_id: params.mediaId }
      };
      if (params.msgid) payload.msgid = params.msgid;

      const res = await fetch(
        `${WECOM_API_BASE}/kf/send_msg?access_token=${encodeURIComponent(accessToken)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        }
      );
      const json = (await res.json()) as { errcode?: number; errmsg?: string; msgid?: string };
      if (!res.ok || json.errcode !== 0) {
        return {
          ok: false,
          error: json.errmsg || `kf/send_msg (${params.kind}) 返回错误 (${json.errcode ?? res.status})`
        };
      }
      return { ok: true, msgid: json.msgid };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : '微信客服发送媒体消息异常'
      };
    }
  }

  sendImageMessage(params: {
    openKfId: string;
    externalUserId: string;
    mediaId: string;
    msgid?: string;
  }) {
    return this.sendMediaMessage({ ...params, kind: 'image' });
  }

  sendVideoMessage(params: {
    openKfId: string;
    externalUserId: string;
    mediaId: string;
    msgid?: string;
  }) {
    return this.sendMediaMessage({ ...params, kind: 'video' });
  }

  /**
   * 3. `kf/service_state/get`: Queries current session reception state (0/1/2/3/4).
   */
  async getServiceState(params: {
    openKfId: string;
    externalUserId: string;
  }): Promise<{ serviceState: number; servicerUserId?: string }> {
    const accessToken = await this.getAccessToken();
    const res = await fetch(
      `${WECOM_API_BASE}/kf/service_state/get?access_token=${encodeURIComponent(accessToken)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          open_kfid: params.openKfId,
          external_userid: params.externalUserId
        })
      }
    );
    const json = (await res.json()) as {
      errcode?: number;
      errmsg?: string;
      service_state?: number;
      servicer_userid?: string;
    };
    if (!res.ok || json.errcode !== 0) {
      throw new Error(json.errmsg || `kf/service_state/get 失败 (${json.errcode ?? res.status})`);
    }
    return {
      serviceState: Number(json.service_state ?? 0),
      servicerUserId: json.servicer_userid
    };
  }

  /**
   * 4. `kf/service_state/trans`: Transitions session between AI (1), Human Servicer (3), or Closed (4).
   */
  async transitionServiceState(params: {
    openKfId: string;
    externalUserId: string;
    targetState: 1 | 2 | 3 | 4;
    servicerUserId?: string;
  }): Promise<{ ok: boolean; error?: string }> {
    if (!this.isConfigured()) {
      return { ok: false, error: '未配置企业微信「微信客服」凭据' };
    }
    try {
      const accessToken = await this.getAccessToken();
      const body: Record<string, unknown> = {
        open_kfid: params.openKfId,
        external_userid: params.externalUserId,
        service_state: params.targetState
      };
      const servicer = params.servicerUserId || this.config.defaultServicerUserId;
      if (params.targetState === 3 && servicer) {
        body.servicer_userid = servicer;
      }

      const res = await fetch(
        `${WECOM_API_BASE}/kf/service_state/trans?access_token=${encodeURIComponent(accessToken)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        }
      );
      const json = (await res.json()) as { errcode?: number; errmsg?: string };
      if (!res.ok || json.errcode !== 0) {
        return {
          ok: false,
          error: json.errmsg || `kf/service_state/trans 失败 (${json.errcode ?? res.status})`
        };
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : '会话转接异常' };
    }
  }

  /**
   * 5. `kf/add_contact_way`: Generates a scene-tagged customer entry URL/QR link.
   */
  async createContactWay(params: {
    openKfId?: string;
    scene?: string;
  }): Promise<{ url: string }> {
    const accessToken = await this.getAccessToken();
    const res = await fetch(
      `${WECOM_API_BASE}/kf/add_contact_way?access_token=${encodeURIComponent(accessToken)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          open_kfid: params.openKfId || this.config.defaultOpenKfId,
          scene: params.scene || 'general'
        })
      }
    );
    const json = (await res.json()) as { errcode?: number; errmsg?: string; url?: string };
    if (!res.ok || json.errcode !== 0 || !json.url) {
      throw new Error(json.errmsg || `生成客服链接失败 (${json.errcode ?? res.status})`);
    }
    return { url: json.url };
  }
}
