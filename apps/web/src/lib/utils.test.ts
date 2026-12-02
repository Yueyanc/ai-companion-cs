import { describe, expect, it } from 'vitest';
import { cleanFeishuMarkdown } from './utils';

describe('cleanFeishuMarkdown (links, images, videos, and whiteboards)', () => {
  it('rewrites Feishu embedded images, videos, and whiteboards to our authenticated local proxy', () => {
    const raw = [
      '# 新手教程',
      '<img src="Rzjsb2AouocZtdxBcYmc6g4Un2g" alt="报备截图" />',
      '<figure><source token="VidToken123456" name="操作演示.mp4" /></figure>',
      '<whiteboard token="WbToken987654" />',
      '[图片展示了提交入口](https://feishu.cn/file/ImgFileToken888)',
      '[演示录屏.mov](https://xxx.feishu.cn/file/MovFileToken777)',
      '[完整课件.pdf](https://feishu.cn/file/PdfFileToken666)'
    ].join('\n');

    const cleaned = cleanFeishuMarkdown(raw, { baseOrigin: 'https://huitang.feishu.cn' });

    expect(cleaned).toContain('![报备截图](/api/media/feishu/doc/Rzjsb2AouocZtdxBcYmc6g4Un2g)');
    expect(cleaned).toContain('![操作演示.mp4](/api/media/feishu/doc/VidToken123456#video)');
    expect(cleaned).toContain('![飞书画板](/api/media/feishu/whiteboard/WbToken987654)');
    expect(cleaned).toContain('![图片展示了提交入口](/api/media/feishu/doc/ImgFileToken888)');
    expect(cleaned).toContain('![演示录屏.mov](/api/media/feishu/doc/MovFileToken777#video)');
    // Non-media PDF links must remain regular clickable links rather than <img>
    expect(cleaned).toContain('[完整课件.pdf](https://feishu.cn/file/PdfFileToken666)');
    expect(cleaned).not.toContain('![完整课件.pdf]');
  });

  it('keeps Feishu cite links and bare URLs clickable without stripping angle-bracket URLs', () => {
    const raw =
      '<cite doc-id="DocTok123" file-type="docx" title="出海工具箱" />，详见：https://example.com/guide?a=1&amp;b=2。';
    const cleaned = cleanFeishuMarkdown(raw, { baseOrigin: 'https://huitang.feishu.cn' });

    expect(cleaned).toContain('[📄 出海工具箱](https://huitang.feishu.cn/docx/DocTok123)');
    expect(cleaned).toContain(
      '[https://example.com/guide?a=1&b=2](https://example.com/guide?a=1&b=2)'
    );
  });
});
