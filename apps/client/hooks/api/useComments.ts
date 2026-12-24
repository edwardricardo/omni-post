/**
 * @file useComments.ts
 * @description TanStack Query hooks for post comment threads.
 * @layer infrastructure
 */

"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** A comment, as the backend answers it: it names its author by id alone. */
export interface Comment {
  id: string;
  postId: string;
  /** `null` when the author's account was erased. */
  authorId: string | null;
  body: string;
  mentions: string[];
  isEdited: boolean;
  createdAt: string;
  updatedAt: string;
  parentId?: string;
  editedAt?: string;
  /** Present only on a top-level comment that has some. */
  replies?: Comment[];
}

/** One page of a post's top-level comments, as the backend answers it. */
interface CommentPage {
  items: Comment[];
  totalCount: number;
  nextCursor?: string;
}

// ---------------------------------------------------------------------------
// API helpers
// ---------------------------------------------------------------------------

async function fetchComments(postId: string): Promise<Comment[]> {
  const res = await fetch(`/api/backend/posts/${postId}/comments`, {
    credentials: "include",
    cache: "no-store",
  });
  if (!res.ok) throw new Error("Failed to fetch comments");
  const envelope = (await res.json()) as { ok: boolean; data?: CommentPage };
  return envelope.ok && envelope.data ? envelope.data.items : [];
}

async function addComment(
  postId: string,
  body: string,
  parentId?: string
): Promise<{ id: string; mentions: string[] }> {
  const res = await fetch(`/api/backend/posts/${postId}/comments`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ body, ...(parentId ? { parentId } : {}) }),
  });
  if (!res.ok) throw new Error("Failed to add comment");
  const envelope = (await res.json()) as {
    ok: boolean;
    data?: { id: string; mentions: string[] };
  };
  if (!envelope.ok || !envelope.data) throw new Error("Comment failed");
  return envelope.data;
}

// ---------------------------------------------------------------------------
// Hooks
// ---------------------------------------------------------------------------

/**
 * @hook useComments
 * @description Fetches threaded comments for a specific post.
 * @param postId - The post to fetch comments for, or null to disable
 * @returns TanStack Query result with comment thread array
 */
export function useComments(postId: string | null) {
  return useQuery({
    queryKey: ["comments", postId],
    queryFn: () => fetchComments(postId!),
    enabled: !!postId,
    staleTime: 30_000,
  });
}

/**
 * @hook useAddComment
 * @description Mutation hook for adding a comment or reply to a post thread.
 * @param postId - The post to add the comment to
 * @returns TanStack Query mutation that invalidates the comment list on success
 */
export function useAddComment(postId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ body, parentId }: { body: string; parentId?: string }) =>
      addComment(postId, body, parentId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["comments", postId] });
    },
  });
}
