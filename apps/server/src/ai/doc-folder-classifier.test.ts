import type { KnowledgeFolder } from '@companion/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildCandidateFolders,
  classifyDocsIntoFolders,
  docClassifierRuntime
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
  makeFolder('fld_faq', '06-报备回填与结算FAQ')
];

const MOCK_LLM = {
  baseUrl: 'https://mock-llm.local/v1',
  apiKey: 'sk-test',
  model: 'gemini-4-hydrogen'
};

describe('doc-folder-classifier (strict LLM-only, no heuristic fallback)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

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

  it('returns empty result without calling LLM when only 未分类 exists', async () => {
    const spy = vi.spyOn(docClassifierRuntime, 'generateClassificationText');
    const result = await classifyDocsIntoFolders({
      llmCfg: MOCK_LLM,
      docs: [{ id: 'doc_1', title: 'CapCut教程', contentMarkdown: 'CapCut 拉新' }],
      folders: [makeFolder('fld_uncat', '未分类')]
    });
    expect(result.assignments.size).toBe(0);
    expect(result.failed).toEqual([]);
    expect(spy).not.toHaveBeenCalled();
  });

  it('throws immediately when LLM API is unconfigured instead of falling back to keyword heuristics', async () => {
    await expect(
      classifyDocsIntoFolders({
        llmCfg: { baseUrl: '', apiKey: '', model: '' },
        docs: [{ id: 'doc_1', title: 'CapCut推广教程', contentMarkdown: '海外 CapCut 推广指南' }],
        folders: SAMPLE_FOLDERS
      })
    ).rejects.toThrow(/未配置对话大模型 API/);
  });

  it('parses fenced JSON from LLM to classify business docs and archive internal ops / empty docs', async () => {
    vi.spyOn(docClassifierRuntime, 'generateClassificationText').mockResolvedValueOnce(
      [
        '```json',
        JSON.stringify({
          assignments: [
            {
              docId: 'doc_capcut',
              decision: 'classify',
              folderId: 'fld_capcut',
              confidence: 0.96,
              reason: 'CapCut 海外拉新实操教程'
            },
            {
              docId: 'doc_internal',
              decision: 'archive',
              folderId: null,
              confidence: 0.97,
              reason: '公司内部运营部门数据看板与指标体系SOP，非对外客服内容'
            }
          ]
        }),
        '```'
      ].join('\n')
    );

    const progressCalls: number[] = [];
    const result = await classifyDocsIntoFolders({
      llmCfg: MOCK_LLM,
      docs: [
        { id: 'doc_capcut', title: 'CapCut推广教程', contentMarkdown: '详细步骤' },
        {
          id: 'doc_internal',
          title: 'A-06 运营部门数据看板与指标体系SOP',
          contentMarkdown: '内部运营指标体系',
          feishuPath: ['绘唐运营', 'A · 顶层战略层']
        }
      ],
      folders: SAMPLE_FOLDERS,
      onBatchProgress: done => progressCalls.push(done)
    });

    expect(result.failed).toEqual([]);
    expect(result.assignments.get('doc_capcut')).toMatchObject({
      decision: 'classify',
      folderId: 'fld_capcut',
      reason: 'CapCut 海外拉新实操教程'
    });
    expect(result.assignments.get('doc_internal')).toMatchObject({
      decision: 'archive',
      folderId: null
    });
    expect(progressCalls).toContain(2);
  });

  it('records omitted docs and invalid folder IDs as failed instead of falling back to heuristics', async () => {
    vi.spyOn(docClassifierRuntime, 'generateClassificationText').mockResolvedValueOnce(
      JSON.stringify({
        assignments: [
          {
            docId: 'doc_bad_folder',
            decision: 'classify',
            folderId: 'fld_hallucinated',
            confidence: 0.9,
            reason: '幻觉目录'
          }
        ]
      })
    );

    const result = await classifyDocsIntoFolders({
      llmCfg: MOCK_LLM,
      docs: [
        { id: 'doc_bad_folder', title: 'CapCut教程', contentMarkdown: 'CapCut 拉新' },
        { id: 'doc_omitted', title: '报备FAQ', contentMarkdown: '报备回填说明' }
      ],
      folders: SAMPLE_FOLDERS
    });

    expect(result.assignments.size).toBe(0);
    expect(result.failed).toHaveLength(2);
    expect(result.failed.find(f => f.docId === 'doc_bad_folder')?.error).toContain('fld_hallucinated');
    expect(result.failed.find(f => f.docId === 'doc_omitted')?.error).toContain('漏掉');
  });

  it('splits a failing batch once to recover transient LLM errors and reports persistent failures without heuristic fallback', async () => {
    const spy = vi
      .spyOn(docClassifierRuntime, 'generateClassificationText')
      // Initial 2-doc batch fails (e.g. HTTP 504)
      .mockRejectedValueOnce(Object.assign(new Error('Gateway Timeout'), { statusCode: 504 }))
      // Left split (doc_1) succeeds via LLM
      .mockResolvedValueOnce(
        JSON.stringify({
          assignments: [
            {
              docId: 'doc_1',
              decision: 'classify',
              folderId: 'fld_capcut',
              confidence: 0.95,
              reason: 'CapCut 教程'
            }
          ]
        })
      )
      // Right split (doc_2) still fails -> reported in failed[], NOT guessed heuristically
      .mockRejectedValueOnce(Object.assign(new Error('Rate Limited'), { statusCode: 429 }));

    const result = await classifyDocsIntoFolders({
      llmCfg: MOCK_LLM,
      docs: [
        { id: 'doc_1', title: 'CapCut推广教程', contentMarkdown: 'CapCut 海外拉新' },
        { id: 'doc_2', title: '报备回填与结算FAQ', contentMarkdown: '报备回填与佣金结算说明' }
      ],
      folders: SAMPLE_FOLDERS
    });

    expect(spy).toHaveBeenCalledTimes(3);
    expect(result.assignments.size).toBe(1);
    expect(result.assignments.get('doc_1')?.folderId).toBe('fld_capcut');
    expect(result.failed).toEqual([
      {
        docId: 'doc_2',
        title: '报备回填与结算FAQ',
        error: 'HTTP 429 Rate Limited'
      }
    ]);
  });
});
