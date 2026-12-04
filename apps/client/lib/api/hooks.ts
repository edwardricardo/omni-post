"use client";

/**
 * @file hooks.ts
 * @description TanStack Query hooks over the API client for projects, posts (one post, a list,
 *   a draft created through the publishing saga, update, delete, and the batch archive, hard
 *   delete and duplicate), providers and file uploads, with the query keys their caches share.
 * @layer infrastructure
 */

import {
  useQuery,
  useMutation,
  useQueryClient,
  UseQueryOptions,
  UseMutationOptions,
} from "@tanstack/react-query";
import { apiClient } from "./client";
import type {
  ListPostsParams,
  ArchiveBatchResponse,
  DuplicateBatchResponse,
  HardDeleteBatchResponse,
} from "./clients/postsClient";
import { runSagaAndAwaitTerminal } from "./clients/sagaClient";
import {
  Post,
  Project,
  Provider,
  CreatePostRequest,
  UpdatePostRequest,
  PaginatedResponse,
  ApiResponse,
} from "./types";
import { ApiError } from "@packages/api-errors";

// Query Keys
const queryKeys = {
  projects: ["projects"] as const,
  project: (id: string) => ["projects", id] as const,
  posts: (filters?: ListPostsParams) => ["posts", filters] as const,
  post: (id: string) => ["posts", id] as const,
  providers: ["providers"] as const,
} as const;

/**
 * @hook useProjects
 * @description Reads the caller's projects.
 * @param options - Query options merged over the hook's key and fetcher
 * @returns The TanStack query of the paginated projects
 */
export function useProjects(options?: UseQueryOptions<PaginatedResponse<Project>, ApiError>) {
  return useQuery({
    queryKey: queryKeys.projects,
    queryFn: () => apiClient.getProjects(),
    ...options,
  });
}

/**
 * @hook usePost
 * @description Reads one post; the query stays idle while the id is empty.
 * @param id - The post to read
 * @param options - Query options merged over the hook's key, fetcher and `enabled`
 * @returns The TanStack query of the post
 */
export function usePost(id: string, options?: UseQueryOptions<ApiResponse<Post>, ApiError>) {
  return useQuery({
    queryKey: queryKeys.post(id),
    queryFn: () => apiClient.getPost(id),
    enabled: !!id,
    ...options,
  });
}

/**
 * @hook useCreateDraftViaSaga
 * @description Creates a new post draft via the post-publishing saga
 *   (mode="draft"). The saga commits Validate + Create — typically <1 s in
 *   dev. Resolves with the created Post so callers can read the postId
 *   synchronously. Pair with `useSagaStatus` from
 *   `@/lib/hooks/useSagaStatus` if a non-blocking progress UI is needed
 *   instead.
 *
 * @param options - Mutation options merged over the hook's mutation and cache invalidation
 * @returns TanStack Query mutation. `mutate({ projectId, locale, body, ... })`
 *   resolves with the freshly fetched Post payload.
 */
export function useCreateDraftViaSaga(
  options?: UseMutationOptions<ApiResponse<Post>, ApiError, CreatePostRequest>
) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (data) => {
      const { postId } = await runSagaAndAwaitTerminal(
        {
          start: (input) => apiClient.startPostPublishingSaga(input),
          getStatus: (sagaId) => apiClient.getSagaStatus(sagaId),
        },
        {
          mode: "draft",
          projectId: data.projectId,
          locale: data.locale ?? "en",
          body: data.body,
          ...(data.title !== undefined && { title: data.title }),
          ...(data.tags !== undefined && { tags: data.tags }),
        }
      );
      return apiClient.getPost(postId);
    },
    onSuccess: (_, variables) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.posts() });
      if (variables.projectId) {
        queryClient.invalidateQueries({
          queryKey: queryKeys.posts({ projectId: variables.projectId }),
        });
      }
    },
    ...options,
  });
}

/**
 * @hook useUpdatePost
 * @description Updates a post, then invalidates that post's query and the posts lists.
 * @param options - Mutation options merged over the hook's mutation and cache invalidation
 * @returns The TanStack mutation; `mutate({ id, data })` sends the update
 */
export function useUpdatePost(
  options?: UseMutationOptions<ApiResponse<Post>, ApiError, { id: string; data: UpdatePostRequest }>
) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, data }) => apiClient.updatePost(id, data),
    onSuccess: (_, { id }) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.post(id) });
      queryClient.invalidateQueries({ queryKey: queryKeys.posts() });
    },
    ...options,
  });
}

/**
 * @hook useDeletePost
 * @description Deletes a post, then invalidates the posts lists and drops that post's query.
 * @param options - Mutation options merged over the hook's mutation and cache invalidation
 * @returns The TanStack mutation; `mutate(id)` deletes the post
 */
export function useDeletePost(options?: UseMutationOptions<ApiResponse<void>, ApiError, string>) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id) => apiClient.deletePost(id),
    onSuccess: (_, id) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.posts() });
      queryClient.removeQueries({ queryKey: queryKeys.post(id) });
    },
    ...options,
  });
}

/**
 * @hook usePosts
 * @description Reads a page of posts, cached per set of filters.
 * @param params - The filters, sort and page of the list
 * @param options - Query options merged over the hook's key and fetcher
 * @returns The TanStack query of the paginated posts
 */
export function usePosts(
  params?: ListPostsParams,
  options?: UseQueryOptions<PaginatedResponse<Post>, ApiError>
) {
  return useQuery({
    queryKey: queryKeys.posts(params),
    queryFn: () => apiClient.getPosts(params),
    ...options,
  });
}

/**
 * @hook useApiProviders
 * @description Reads every registered provider.
 * @param options - Query options merged over the hook's key and fetcher
 * @returns The TanStack query of the providers and their count
 */
export function useApiProviders(
  options?: UseQueryOptions<{ ok: boolean; providers: Provider[]; total: number }, ApiError>
) {
  return useQuery({
    queryKey: queryKeys.providers,
    queryFn: () => apiClient.getProviders(),
    ...options,
  });
}

/**
 * @hook useUploadFile
 * @description Uploads a file through the proxy, as an image unless another type is given.
 * @param options - Mutation options merged over the hook's mutation
 * @returns The TanStack mutation; `mutate({ file, type })` uploads and resolves with its URL
 */
export function useUploadFile(
  options?: UseMutationOptions<
    ApiResponse<{ url: string; metadata?: unknown }>,
    ApiError,
    {
      file: File;
      type?: "image" | "video" | "document";
    }
  >
) {
  return useMutation({
    mutationFn: ({ file, type = "image" }) => apiClient.uploadFile(file, type),
    ...options,
  });
}

/**
 * @hook useArchivePostsBatch
 * @description Bulk-archive mutation. Invalidates the posts list cache on
 *              success so the archived rows disappear from the default view.
 * @param options - Mutation options merged over the hook's mutation and cache invalidation
 * @returns The TanStack mutation; `mutate(postIds)` resolves with the archived count and the
 *   invalid ids
 */
export function useArchivePostsBatch(
  options?: UseMutationOptions<ArchiveBatchResponse, ApiError, string[]>
) {
  const queryClient = useQueryClient();
  return useMutation<ArchiveBatchResponse, ApiError, string[]>({
    mutationFn: async (postIds) => {
      const res = await apiClient.archivePostsBatch(postIds);
      return res.data ?? { archived: 0, invalidIds: [] };
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.posts() });
    },
    ...options,
  });
}

/**
 * @hook useHardDeletePostsBatch
 * @description Bulk hard-delete mutation. Irreversible — caller is expected
 *              to confirm with the user before invoking.
 * @param options - Mutation options merged over the hook's mutation and cache invalidation
 * @returns The TanStack mutation; `mutate(postIds)` resolves with the deleted count and the
 *   invalid ids, and drops each deleted post's query
 */
export function useHardDeletePostsBatch(
  options?: UseMutationOptions<HardDeleteBatchResponse, ApiError, string[]>
) {
  const queryClient = useQueryClient();
  return useMutation<HardDeleteBatchResponse, ApiError, string[]>({
    mutationFn: async (postIds) => {
      const res = await apiClient.hardDeletePostsBatch(postIds);
      return res.data ?? { deleted: 0, invalidIds: [] };
    },
    onSuccess: (_data, postIds) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.posts() });
      for (const id of postIds) {
        queryClient.removeQueries({ queryKey: queryKeys.post(id) });
      }
    },
    ...options,
  });
}

/**
 * @hook useDuplicatePostsBatch
 * @description Bulk-duplicate mutation. Each source becomes a fresh DRAFT.
 * @param options - Mutation options merged over the hook's mutation and cache invalidation
 * @returns The TanStack mutation; `mutate(postIds)` resolves with the duplicates and the ids
 *   that were invalid or not found
 */
export function useDuplicatePostsBatch(
  options?: UseMutationOptions<DuplicateBatchResponse, ApiError, string[]>
) {
  const queryClient = useQueryClient();
  return useMutation<DuplicateBatchResponse, ApiError, string[]>({
    mutationFn: async (postIds) => {
      const res = await apiClient.duplicatePostsBatch(postIds);
      return res.data ?? { duplicates: [], invalidIds: [], notFoundIds: [] };
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.posts() });
    },
    ...options,
  });
}
