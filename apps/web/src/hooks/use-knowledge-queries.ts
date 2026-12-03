import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  BatchUpdateDocsInput,
  CreateKnowledgeFolderInput,
  CreateKnowledgeTagInput,
  KnowledgeDoc,
  UpdateKnowledgeDocInput,
  UpdateKnowledgeFolderInput,
  UpdateKnowledgeTagInput
} from '@companion/protocol';
import { toast } from 'sonner';
import { companionApi } from '../api/client';
import { queryKeys } from '../lib/query-client';

export function useOverviewQuery(enabled = true) {
  return useQuery({
    queryKey: queryKeys.overview,
    queryFn: () => companionApi.getOverview(),
    enabled
  });
}

export function useFoldersQuery() {
  return useQuery({
    queryKey: queryKeys.folders,
    queryFn: () => companionApi.listFolders()
  });
}

export function useTagsQuery() {
  return useQuery({
    queryKey: queryKeys.tags,
    queryFn: () => companionApi.listTags()
  });
}

export function useDocsQuery(enabled = true) {
  return useQuery({
    queryKey: queryKeys.docs,
    queryFn: () => companionApi.listDocs(),
    enabled
  });
}

export function useDocDetailQuery(docId: string | null) {
  return useQuery({
    queryKey: queryKeys.doc(docId ?? ''),
    queryFn: () => companionApi.getDoc(docId!),
    enabled: Boolean(docId)
  });
}

export function useSourcesQuery() {
  return useQuery({
    queryKey: queryKeys.sources,
    queryFn: () => companionApi.listSources()
  });
}

export function useInvalidateKnowledge() {
  const qc = useQueryClient();
  return () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: queryKeys.folders }),
      qc.invalidateQueries({ queryKey: queryKeys.tags }),
      qc.invalidateQueries({ queryKey: queryKeys.docs }),
      qc.invalidateQueries({ queryKey: queryKeys.sources }),
      qc.invalidateQueries({ queryKey: queryKeys.overview }),
      qc.invalidateQueries({ queryKey: queryKeys.docReclassify })
    ]);
}

export function useUpdateDocMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: UpdateKnowledgeDocInput }) =>
      companionApi.updateDoc(id, patch),
    onMutate: async ({ id, patch }) => {
      await qc.cancelQueries({ queryKey: queryKeys.docs });
      const prevDocs = qc.getQueryData<KnowledgeDoc[]>(queryKeys.docs);
      const prevDetail = qc.getQueryData<KnowledgeDoc>(queryKeys.doc(id));

      // Instant 0ms optimistic UI update
      if (prevDocs) {
        qc.setQueryData<KnowledgeDoc[]>(
          queryKeys.docs,
          prevDocs.map(d =>
            d.id === id
              ? {
                  ...d,
                  title: patch.title ?? d.title,
                  folderId: patch.folderId !== undefined ? patch.folderId : d.folderId,
                  tags: patch.tags ?? d.tags,
                  archived: patch.archived !== undefined ? patch.archived : d.archived
                }
              : d
          )
        );
      }
      if (prevDetail) {
        qc.setQueryData<KnowledgeDoc>(queryKeys.doc(id), {
          ...prevDetail,
          title: patch.title ?? prevDetail.title,
          folderId: patch.folderId !== undefined ? patch.folderId : prevDetail.folderId,
          tags: patch.tags ?? prevDetail.tags,
          archived: patch.archived !== undefined ? patch.archived : prevDetail.archived,
          contentMarkdown: patch.contentMarkdown ?? prevDetail.contentMarkdown
        });
      }
      return { prevDocs, prevDetail };
    },
    onError: (err, { id }, ctx) => {
      if (ctx?.prevDocs) qc.setQueryData(queryKeys.docs, ctx.prevDocs);
      if (ctx?.prevDetail) qc.setQueryData(queryKeys.doc(id), ctx.prevDetail);
      toast.error(err instanceof Error ? err.message : '更新文档失败');
    },
    onSuccess: (updated, { id, patch }) => {
      qc.setQueryData(queryKeys.doc(id), updated);
      if (patch.archived === true) {
        toast.success(`已归档「${updated.title}」`, {
          description: '不再参与 AI 检索，下次飞书同步自动跳过',
          action: {
            label: '撤销',
            onClick: () => {
              void companionApi.updateDoc(id, { archived: false }).then(() => {
                void qc.invalidateQueries({ queryKey: queryKeys.docs });
                void qc.invalidateQueries({ queryKey: queryKeys.folders });
                void qc.invalidateQueries({ queryKey: queryKeys.tags });
                void qc.invalidateQueries({ queryKey: queryKeys.overview });
                toast.success(`已恢复「${updated.title}」`);
              });
            }
          }
        });
      } else if (patch.archived === false) {
        toast.success(`已恢复「${updated.title}」`);
      } else if (patch.contentMarkdown !== undefined) {
        toast.success('正文已保存并重建向量索引');
      } else if (patch.folderId !== undefined) {
        toast.success('已移动文档');
      } else if (patch.title !== undefined) {
        toast.success('文档已重命名');
      } else if (patch.tags !== undefined) {
        toast.success('文档标签已更新');
      }
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.docs });
      void qc.invalidateQueries({ queryKey: queryKeys.folders });
      void qc.invalidateQueries({ queryKey: queryKeys.tags });
      void qc.invalidateQueries({ queryKey: queryKeys.overview });
      void qc.invalidateQueries({ queryKey: queryKeys.docReclassify });
    }
  });
}

export function useBatchUpdateDocsMutation() {
  const invalidate = useInvalidateKnowledge();
  return useMutation({
    mutationFn: (input: BatchUpdateDocsInput) => companionApi.batchUpdateDocs(input),
    onSuccess: (_res, vars) => {
      if (vars.archived === true) {
        toast.success(`已批量归档 ${vars.docIds.length} 篇文档`);
      } else if (vars.archived === false) {
        toast.success(`已批量恢复 ${vars.docIds.length} 篇文档`);
      } else if (vars.folderId !== undefined) {
        toast.success(`已批量移动 ${vars.docIds.length} 篇文档`);
      } else if (vars.addTags?.length) {
        toast.success(`已为 ${vars.docIds.length} 篇文档添加标签「${vars.addTags.join('、')}」`);
      }
    },
    onError: err => {
      toast.error(err instanceof Error ? err.message : '批量操作失败');
    },
    onSettled: () => {
      void invalidate();
    }
  });
}

export function useDeleteDocMutation() {
  const invalidate = useInvalidateKnowledge();
  return useMutation({
    mutationFn: (id: string) => companionApi.deleteDoc(id),
    onSuccess: () => toast.success('已永久删除文档'),
    onError: err => toast.error(err instanceof Error ? err.message : '删除文档失败'),
    onSettled: () => {
      void invalidate();
    }
  });
}

export function useCreateFolderMutation() {
  const invalidate = useInvalidateKnowledge();
  return useMutation({
    mutationFn: (input: CreateKnowledgeFolderInput) => companionApi.createFolder(input),
    onSuccess: folder => toast.success(`已新建文件夹「${folder.name}」`),
    onError: err => toast.error(err instanceof Error ? err.message : '创建文件夹失败'),
    onSettled: () => {
      void invalidate();
    }
  });
}

export function useUpdateFolderMutation() {
  const invalidate = useInvalidateKnowledge();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: UpdateKnowledgeFolderInput }) =>
      companionApi.updateFolder(id, patch),
    onSuccess: folder => toast.success(`已更新文件夹「${folder.name}」`),
    onError: err => toast.error(err instanceof Error ? err.message : '更新文件夹失败'),
    onSettled: () => {
      void invalidate();
    }
  });
}

export function useDeleteFolderMutation() {
  const invalidate = useInvalidateKnowledge();
  return useMutation({
    mutationFn: (id: string) => companionApi.deleteFolder(id),
    onSuccess: () => toast.success('已删除文件夹，原文档已安全保留'),
    onError: err => toast.error(err instanceof Error ? err.message : '删除文件夹失败'),
    onSettled: () => {
      void invalidate();
    }
  });
}

export function useCreateTagMutation() {
  const invalidate = useInvalidateKnowledge();
  return useMutation({
    mutationFn: (input: CreateKnowledgeTagInput) => companionApi.createTag(input),
    onSuccess: tag => toast.success(`已新增标签「${tag.name}」`),
    onError: err => toast.error(err instanceof Error ? err.message : '新增标签失败'),
    onSettled: () => {
      void invalidate();
    }
  });
}

export function useUpdateTagMutation() {
  const invalidate = useInvalidateKnowledge();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: UpdateKnowledgeTagInput }) =>
      companionApi.updateTag(id, patch),
    onSuccess: tag => toast.success(`已更新标签「${tag.name}」`),
    onError: err => toast.error(err instanceof Error ? err.message : '更新标签失败'),
    onSettled: () => {
      void invalidate();
    }
  });
}

export function useDeleteTagMutation() {
  const invalidate = useInvalidateKnowledge();
  return useMutation({
    mutationFn: (id: string) => companionApi.deleteTag(id),
    onSuccess: () => toast.success('已删除标签'),
    onError: err => toast.error(err instanceof Error ? err.message : '删除标签失败'),
    onSettled: () => {
      void invalidate();
    }
  });
}

export function useInitPresetTaxonomyMutation() {
  const invalidate = useInvalidateKnowledge();
  return useMutation({
    mutationFn: () => companionApi.initPresetTaxonomy(),
    onSuccess: ({ result }) => {
      if (result.createdFolders === 0 && result.createdTags === 0) {
        toast.info('推荐分类模板已完整就绪，无需重复创建');
      } else {
        toast.success(
          `已补全 ${result.createdFolders} 个文件夹、${result.createdTags} 个标签`
        );
      }
    },
    onError: err => toast.error(err instanceof Error ? err.message : '初始化推荐分类失败'),
    onSettled: () => {
      void invalidate();
    }
  });
}
