import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  WECOM_TEXT_CHUNK_MAX_UTF8_BYTES,
  WECOM_TEXT_MAX_UTF8_BYTES,
  WeComKfClient,
  describeWeComFailType,
  sanitizeForWeComSafety,
  splitWeComTextByUtf8Bytes,
  truncateUtf8Bytes
} from './wecom-kf-client.js';

describe('WeCom KF UTF-8 byte helpers', () => {
  it('truncates Chinese + emoji text by UTF-8 bytes without splitting code points', () => {
    const sample = '你好世界🚀'.repeat(400); // > 2048 UTF-8 bytes
    const truncated = truncateUtf8Bytes(sample, WECOM_TEXT_MAX_UTF8_BYTES);
    expect(Buffer.byteLength(truncated, 'utf8')).toBeLessThanOrEqual(WECOM_TEXT_MAX_UTF8_BYTES);
    expect(Buffer.byteLength(truncated, 'utf8')).toBeGreaterThan(WECOM_TEXT_MAX_UTF8_BYTES - 4);
    expect(sample.startsWith(truncated)).toBe(true);
    // Ensure no lone UTF-16 surrogates remain
    expect(Buffer.from(truncated, 'utf8').toString('utf8')).toBe(truncated);
  });

  it('keeps short messages intact as a single chunk', () => {
    const shortMsg = '你好，请问你现在用的是苹果手机还是安卓手机？';
    expect(splitWeComTextByUtf8Bytes(shortMsg)).toEqual([shortMsg]);
  });

  it('splits a >2048-byte Chinese reply with URLs cleanly on paragraph boundaries without breaking URLs', () => {
    const longReply = [
      '可以做的，海外这块小白完全能上手。海外主要就是做 TikTok 拉新这一类的项目，前期先把设备、网络、账号这三样环境搭对，后面发视频跑量就很顺。很多人一开始做不起来，不是内容不行，是环境没搭干净，账号容易被风控或限流。',
      '第一步是先准备手机。尽量用苹果，7 以上就能做，AI 类推广建议 11 以上，更稳、流量更好、不容易被风控；安卓也能做，但苹果兼容性好一点。你现在手头是苹果还是安卓？大概什么型号，我按你的设备给你往下一步步讲。',
      '第二步是网络，这是海外项目最核心的地方。一定要用纯净、独享、静态、住宅、原生双 ISP 的线路，绝对不要用机场共享网络或者机房 IP，不然 IP 一脏，账号发什么都没流量，甚至一登录就被判异常。电脑端的魔法可以自己单独买，我给你个下载地址，你先装电脑上：\nhttps://bdoos.com/\n装完以后用这两个检测一下 IP，看看是不是你要做的目标国家纯净 IP：\nhttps://ipjiance.cn/\nhttps://www.ping0.cc/',
      '第三步是海外苹果 ID 和 TK 账号邮箱。苹果要下载 TikTok 得用海外 Apple ID，目前可以用美区带小火箭的 ID。邮箱建议买微软邮箱满月白号，比较稳，拿来注册 TK 不容易死号。\n苹果 ID 购买：https://www.zhanghaoya.com/?from=10794\n备用：https://idappstore.net/pc/26.html\n邮箱和账号购买：https://www.zhanghaoya.com/?from=10794\n或者 https://888.kuajing.one/pc/#/mall\n接码可以用 https://messages.pingme.tel/ 或者 https://5sim.net/payment',
      '第四步电脑剪辑软件。后面发视频肯定要用到剪辑和去重。剪映可以用 5.9 破解版，矩阵自动去重用剪流。\n剪映破解版：https://pan.baidu.com/s/1ya_iW0-s2XZj5-U-53Tncg?pwd=f745 提取码 f745\n剪流：https://pan.baidu.com/s/1KoKZIlvOzLICUfRtsKq_oQ?pwd=nvu8 提取码 nvu8',
      '你先把上面这些存一下，尤其电脑魔法和检测网站先弄懂，网络这一关过了后面就轻松。另外具体的在推海外 App 和单价，那个会动态变，要以你达人推广中心后台实时展示为准。你手机型号发我，我接着带你走下一步。'
    ].join('\n\n');

    expect(Buffer.byteLength(longReply, 'utf8')).toBeGreaterThan(WECOM_TEXT_MAX_UTF8_BYTES);

    const chunks = splitWeComTextByUtf8Bytes(longReply);
    expect(chunks.length).toBe(2);
    for (const chunk of chunks) {
      expect(Buffer.byteLength(chunk, 'utf8')).toBeLessThanOrEqual(WECOM_TEXT_CHUNK_MAX_UTF8_BYTES);
    }

    // URLs with `?from=...` and `?pwd=...` must stay completely intact
    const rejoined = chunks.join('\n\n');
    expect(rejoined).toContain('https://www.zhanghaoya.com/?from=10794');
    expect(rejoined).toContain('https://pan.baidu.com/s/1ya_iW0-s2XZj5-U-53Tncg?pwd=f745');
    expect(rejoined).toContain('https://pan.baidu.com/s/1KoKZIlvOzLICUfRtsKq_oQ?pwd=nvu8');
    expect(rejoined).toBe(longReply);
  });

  it('splits oversized single-paragraph text with URL query params without breaking URLs', () => {
    const sentences = Array.from(
      { length: 25 },
      (_, idx) =>
        `第${idx + 1}条说明，详情见 https://example.com/path?pwd=abc${idx}&from=10794，请按步骤操作。`
    ).join('');
    expect(Buffer.byteLength(sentences, 'utf8')).toBeGreaterThan(WECOM_TEXT_MAX_UTF8_BYTES);

    const chunks = splitWeComTextByUtf8Bytes(sentences, 1200);
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    for (const chunk of chunks) {
      expect(Buffer.byteLength(chunk, 'utf8')).toBeLessThanOrEqual(1200);
    }
    expect(chunks.join('')).toBe(sentences);
  });

  it('splits unbroken CJK string safely under byte limit', () => {
    const unbroken = '测'.repeat(900); // 2700 bytes
    const chunks = splitWeComTextByUtf8Bytes(unbroken, 1900);
    expect(chunks.length).toBe(2);
    for (const chunk of chunks) {
      expect(Buffer.byteLength(chunk, 'utf8')).toBeLessThanOrEqual(1900);
    }
    expect(chunks.join('')).toBe(unbroken);
  });
});

describe('WeComKfClient.sendTextMessage', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('enforces 2048 UTF-8 byte ceiling and surfaces WeCom errcode on failure', async () => {
    const sentBodies: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/gettoken')) {
        return new Response(
          JSON.stringify({ errcode: 0, errmsg: 'ok', access_token: 'tok_test', expires_in: 7200 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/kf/send_msg')) {
        sentBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
        return new Response(
          JSON.stringify({ errcode: 40058, errmsg: 'invalid content length' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const client = new WeComKfClient({
      corpId: 'ww_test',
      kfSecret: 'sec_test',
      token: 'tok',
      encodingAesKey: 'a'.repeat(43),
      defaultOpenKfId: 'wk_test',
      defaultServicerUserId: ''
    });

    const res = await client.sendTextMessage({
      openKfId: 'wk_test',
      externalUserId: 'wm_user',
      content: '中'.repeat(1000) // 3000 UTF-8 bytes
    });

    expect(sentBodies).toHaveLength(1);
    const sentContent = (sentBodies[0]?.text as { content: string }).content;
    expect(Buffer.byteLength(sentContent, 'utf8')).toBeLessThanOrEqual(WECOM_TEXT_MAX_UTF8_BYTES);
    expect(res.ok).toBe(false);
    expect(res.error).toContain('40058');
    expect(res.error).toContain('invalid content length');
  });
});

describe('WeCom KF safety sanitizer & fail_type mapping', () => {
  it('maps official WeCom fail_type codes to clear Chinese explanations', () => {
    expect(describeWeComFailType(13)).toContain('安全风控');
    expect(describeWeComFailType(4)).toContain('48 小时');
    expect(describeWeComFailType(6)).toContain('5 条');
    expect(describeWeComFailType(10)).toContain('拒收');
  });

  it('strips all external URLs, naked domains, and risky keywords while keeping helpful numbers intact', () => {
    const blockedReply = [
      '第一步，手机。尽量用苹果，7 以上就能做，AI 类推广建议 11 以上更稳。',
      '第二步，网络。绝对不能用机场共享网络，电脑魔法下载地址：https://bdoos.com/',
      '装完检测 IP：https://ipjiance.cn/ 和 www.ping0.cc',
      '第三步，苹果 ID 购买：https://www.zhanghaoya.com/?from=10794',
      '备用：https://idappstore.net/pc/26.html',
      '或者 https://888.kuajing.one/pc/#/mall',
      '接码：https://messages.pingme.tel/ 或 https://5sim.net/payment',
      '第四步，剪映用 5.9 破解版，剪映破解版：https://pan.baidu.com/s/1ya_iW0-s2XZj5-U-53Tncg?pwd=f745 提取码 f745'
    ].join('\n');

    const res = sanitizeForWeComSafety(blockedReply);
    expect(res.changed).toBe(true);
    expect(res.strippedUrlCount).toBeGreaterThanOrEqual(8);
    expect(res.text).not.toMatch(/https?:\/\//i);
    expect(res.text).not.toMatch(/bdoos|zhanghaoya|idappstore|kuajing|pingme|5sim|baidu|ipjiance|ping0/i);
    expect(res.text).not.toMatch(/魔法|机场|破解版|接码|苹果 ID 购买|提取码/);
    // Keeps legitimate guidance & version numbers
    expect(res.text).toContain('5.9');
    expect(res.text).toContain('11 以上');
  });
});

