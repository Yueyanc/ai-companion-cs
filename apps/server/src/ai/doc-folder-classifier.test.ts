import type { KnowledgeFolder } from '@companion/protocol';
import { describe, expect, it } from 'vitest';
import {
  buildCandidateFolders,
  classifyDocsHeuristically,
  classifyDocsIntoFolders
} from './doc-folder-classifier.js';

function makeFolder(id: string, name: string, parentId: string | null = null): KnowledgeFolder {
  const now = '2026-12-01T00:00:00.000Z';
  return {
    id,
    name,
    parentId,
    sourceRef: null,
    sortOrder: 0,
    docCount: 0,
    createdAt: now,
    updatedAt: now
  };
}

const SAMPLE_FOLDERS: KnowledgeFolder[] = [
  makeFolder('fld_uncat', '未分类'),
  makeFolder('fld_onboarding', '01-平台新手入门（绘唐/漫像工坊）'),
  makeFolder('fld_ai', '02-海外AI与剪辑拉新项目'),
  makeFolder('fld_capcut', 'CapCut', 'fld_ai'),
  makeFolder('fld_dreamina', 'Dreamina（即梦）', 'fld_ai'),
  makeFolder('fld_macaron', 'Macaron（马卡龙AI）', 'fld_ai'),
  makeFolder('fld_drama', '03-小说短剧漫剧拉新项目'),
  makeFolder('fld_drama_overseas', '海外短剧与小说出海', 'fld_drama'),
  makeFolder('fld_netdisk', '04-网盘与浏览器拉新项目'),
  makeFolder('fld_traffic', '05-平台起号养号与合规引流'),
  makeFolder('fld_faq', '06-报备回填与结算FAQ')
];

describe('doc-folder-classifier', () => {
  it('excludes root 未分类 and builds full hierarchical paths with leaf flags', () => {
    const candidates = buildCandidateFolders(SAMPLE_FOLDERS);
    expect(candidates.some(c => c.id === 'fld_uncat')).toBe(false);

    const aiParent = candidates.find(c => c.id === 'fld_ai');
    const capcut = candidates.find(c => c.id === 'fld_capcut');
    expect(aiParent?.isLeaf).toBe(false);
    expect(capcut?.isLeaf).toBe(true);
    expect(capcut?.path).toBe('02-海外AI与剪辑拉新项目 / CapCut');
    expect(capcut?.depth).toBe(1);
  });

  it('heuristically classifies business docs into the most specific matching subfolder and archives unrelated/admin docs', () => {
    const candidates = buildCandidateFolders(SAMPLE_FOLDERS);
    const assignments = classifyDocsHeuristically(
      [
        {
          id: 'doc_1',
          title: 'CapCut推广教程（海外拉新）',
          contentMarkdown: '详细介绍海外 CapCut 剪辑拉新流程和挂载步骤。'
        },
        {
          id: 'doc_2',
          title: 'Macaron小说推广拉新教程——详细版',
          contentMarkdown: '马卡龙AI项目注册与推广玩法。'
        },
        {
          id: 'doc_3',
          title: '【绘唐】达人推广中心新手入门指南',
          contentMarkdown: '欢迎来到绘唐/漫像工坊，新手必读入门教程。'
        },
        {
          id: 'doc_4',
          title: '报备回填与结算周期说明FAQ',
          contentMarkdown: '关于项目报备、链接回填和佣金结算的常见问题解答。'
        },
        {
          id: 'doc_5',
          title: '2026年公司团建聚餐菜单',
          contentMarkdown: '周五晚上六点火锅聚餐，报名接龙。'
        },
        {
          id: 'doc_6',
          title: '无标题文档',
          contentMarkdown: ''
        },
        {
          id: 'doc_7',
          title: 'TestFlight 下载与 CapCut 海外版准备',
          contentMarkdown: '通过 TestFlight 安装海外版剪辑工具 CapCut 的步骤。'
        }
      ],
      candidates
    );

    expect(assignments.get('doc_1')).toMatchObject({
      decision: 'classify',
      folderId: 'fld_capcut'
    });
    expect(assignments.get('doc_2')).toMatchObject({
      decision: 'classify',
      folderId: 'fld_macaron'
    });
    expect(assignments.get('doc_3')).toMatchObject({
      decision: 'classify',
      folderId: 'fld_onboarding'
    });
    expect(assignments.get('doc_4')).toMatchObject({
      decision: 'classify',
      folderId: 'fld_faq'
    });
    expect(assignments.get('doc_5')).toMatchObject({
      decision: 'archive',
      folderId: null
    });
    expect(assignments.get('doc_6')).toMatchObject({
      decision: 'archive',
      folderId: null
    });
    expect(assignments.get('doc_7')).toMatchObject({
      decision: 'classify',
      folderId: 'fld_capcut'
    });
  });

  it('returns empty map when only 未分类 exists so no unwanted folders are created and no docs are mass-archived', async () => {
    const result = await classifyDocsIntoFolders({
      llmCfg: null,
      docs: [
        {
          id: 'doc_1',
          title: 'CapCut推广教程',
          contentMarkdown: 'CapCut 拉新'
        },
        {
          id: 'doc_2',
          title: '2026年公司团建聚餐菜单',
          contentMarkdown: '聚餐报名'
        }
      ],
      folders: [makeFolder('fld_uncat', '未分类')]
    });
    expect(result.size).toBe(0);
  });

  it('uses heuristic fallback seamlessly when llmCfg is unconfigured and reports batch progress', async () => {
    const progressCalls: number[] = [];
    const result = await classifyDocsIntoFolders({
      llmCfg: { baseUrl: '', apiKey: '', model: '' },
      docs: [
        {
          id: 'doc_a',
          title: '夸克网盘与浏览器拉新实操',
          contentMarkdown: '网盘拉新与浏览器推广技巧'
        },
        {
          id: 'doc_b',
          title: '2026年Q4财务报销制度调整',
          contentMarkdown: '差旅打车发票与报销审批流程说明'
        }
      ],
      folders: SAMPLE_FOLDERS,
      tags: ['网盘拉新', '海外出海'],
      onBatchProgress: done => progressCalls.push(done)
    });

    expect(result.get('doc_a')).toMatchObject({
      decision: 'classify',
      folderId: 'fld_netdisk'
    });
    expect(result.get('doc_b')).toMatchObject({
      decision: 'archive',
      folderId: null
    });
    expect(progressCalls).toContain(2);
  });
});
