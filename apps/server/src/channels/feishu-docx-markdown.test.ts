import { describe, expect, it } from 'vitest';
import {
  convertFeishuBlocksToMarkdown,
  type FeishuDocxBlock
} from './feishu-docx-markdown.js';

describe('feishu-docx-markdown', () => {
  it('converts headings, merged inline styles, nested lists, callouts, images, tables, and doc links into Feishu-style Markdown', () => {
    const blocks: FeishuDocxBlock[] = [
      {
        block_id: 'root',
        block_type: 1,
        page: { elements: [{ text_run: { content: '小云雀' } }] },
        children: ['h1', 'p1', 'h2', 'img1', 'b1', 'o1', 'o2', 'call1', 'tbl1', 'div1', 'wb1']
      },
      {
        block_id: 'h1',
        parent_id: 'root',
        block_type: 3,
        heading1: { elements: [{ text_run: { content: '项目介绍' } }] }
      },
      {
        block_id: 'p1',
        parent_id: 'root',
        block_type: 2,
        text: {
          elements: [
            { text_run: { content: '支持' } },
            { text_run: { content: 'AI生视频', text_element_style: { bold: true } } },
            { text_run: { content: '和AI生图 ', text_element_style: { bold: true } } },
            {
              text_run: {
                content: '点击查看',
                text_element_style: { link: { url: 'https%3A%2F%2Fexample.com%2Fguide' } }
              }
            },
            {
              mention_doc: {
                title: '官方灵感文档',
                url: 'https://feishu.cn/docx/doc_ref_123'
              }
            }
          ]
        }
      },
      {
        block_id: 'h2',
        parent_id: 'root',
        block_type: 4,
        heading2: { elements: [{ text_run: { content: '(1) 结算价格' } }] }
      },
      {
        block_id: 'img1',
        parent_id: 'root',
        block_type: 27,
        image: { token: 'UmoBb4PWFolYRZxnbx3c4G73n6b', width: 800, height: 600 }
      },
      {
        block_id: 'b1',
        parent_id: 'root',
        block_type: 12,
        bullet: { elements: [{ text_run: { content: '一级要点' } }] },
        children: ['b1_1']
      },
      {
        block_id: 'b1_1',
        parent_id: 'b1',
        block_type: 12,
        bullet: { elements: [{ text_run: { content: '二级嵌套要点' } }] }
      },
      {
        block_id: 'o1',
        parent_id: 'root',
        block_type: 13,
        ordered: { elements: [{ text_run: { content: '第一步申请报备' } }] }
      },
      {
        block_id: 'o2',
        parent_id: 'root',
        block_type: 13,
        ordered: { elements: [{ text_run: { content: '第二步发布回填' } }] }
      },
      {
        block_id: 'call1',
        parent_id: 'root',
        block_type: 19,
        callout: { emoji_id: 'bulb' },
        children: ['call1_p']
      },
      {
        block_id: 'call1_p',
        parent_id: 'call1',
        block_type: 2,
        text: { elements: [{ text_run: { content: '挂载锚点作品不可二次剪辑' } }] }
      },
      {
        block_id: 'tbl1',
        parent_id: 'root',
        block_type: 31,
        table: {
          property: { row_size: 2, column_size: 2 },
          cells: ['c00', 'c01', 'c10', 'c11']
        }
      },
      { block_id: 'c00', parent_id: 'tbl1', block_type: 32, children: ['c00_p'] },
      { block_id: 'c00_p', parent_id: 'c00', block_type: 2, text: { elements: [{ text_run: { content: '播放量' } }] } },
      { block_id: 'c01', parent_id: 'tbl1', block_type: 32, children: ['c01_p'] },
      { block_id: 'c01_p', parent_id: 'c01', block_type: 2, text: { elements: [{ text_run: { content: '激励金额' } }] } },
      { block_id: 'c10', parent_id: 'tbl1', block_type: 32, children: ['c10_p'] },
      { block_id: 'c10_p', parent_id: 'c10', block_type: 2, text: { elements: [{ text_run: { content: '5万-10万' } }] } },
      { block_id: 'c11', parent_id: 'tbl1', block_type: 32, children: ['c11_p'] },
      { block_id: 'c11_p', parent_id: 'c11', block_type: 2, text: { elements: [{ text_run: { content: '25元' } }] } },
      { block_id: 'div1', parent_id: 'root', block_type: 22 },
      { block_id: 'wb1', parent_id: 'root', block_type: 43, board: { token: 'wb_token_999' } }
    ];

    const md = convertFeishuBlocksToMarkdown(blocks);
    expect(md).toContain('# 项目介绍');
    expect(md).toContain('支持**AI生视频和AI生图** [点击查看](https://example.com/guide)[📄 官方灵感文档](https://feishu.cn/docx/doc_ref_123)');
    expect(md).toContain('## (1) 结算价格');
    expect(md).toContain('![文档图片](/api/media/feishu/doc/UmoBb4PWFolYRZxnbx3c4G73n6b)');
    expect(md).toContain('- 一级要点\n  - 二级嵌套要点');
    expect(md).toContain('1. 第一步申请报备\n2. 第二步发布回填');
    expect(md).toContain('> 💡 挂载锚点作品不可二次剪辑');
    expect(md).toContain('| 播放量 | 激励金额 |\n| --- | --- |\n| 5万-10万 | 25元 |');
    expect(md).toContain('---');
    expect(md).toContain('![飞书画板](/api/media/feishu/whiteboard/wb_token_999)');
    // Should not duplicate the root page title
    expect(md.startsWith('# 小云雀')).toBe(false);
  });
});
