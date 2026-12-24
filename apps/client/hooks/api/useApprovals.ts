/**
 * @file useApprovals.ts
 * @description TanStack Query hooks for the approval workflow.
 *              Covers: submit for review, pending approvals list, approve, reject.
 * @layer infrastructure
 */

"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/lib/auth/authContext";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** One review of an approval request, as the backend answers it. */
export interface ApprovalReview {
  id: string;
  /** `null` when the reviewer's account was erased. */
  reviewerId: string | null;
  decision: string;
  comment?: string;
  reviewedAt: string;
}

/** An approval request, as the backend answers it: it names its post and does not carry it. */
export interface ApprovalRequest {
  id: string;
  postId: string;
  /** `null` when the submitter's account was erased. */
  submitterId: string | null;
  status: "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED";
  comment?: string;
  reviews: ApprovalReview[];
  createdAt: string;
  updatedAt: string;
}

// ---------------------------------------------------------------------------
// API helpers
// ---------------------------------------------------------------------------

async function fetchPendingApprovals(): Promise<ApprovalRequest[]> {
  const res = await fetch("/api/backend/approvals/pending", {
    credentials: "include",
    cache: "no-store",
  });
  if (!res.ok) throw new Error("Failed to fetch pending approvals");
  const body = (await res.json()) as { ok: boolean; data?: { approvals: ApprovalRequest[] } };
  return body.ok && body.data ? body.data.approvals : [];
}

async function submitForReview(postId: string, comment?: string): Promise<{ requestId: string }> {
  const res = await fetch(`/api/backend/posts/${postId}/submit-for-review`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(comment ? { comment } : {}),
  });
  if (!res.ok) throw new Error("Failed to submit for review");
  const body = (await res.json()) as { ok: boolean; data?: { requestId: string } };
  if (!body.ok || !body.data) throw new Error("Submission failed");
  return body.data;
}

async function approvePost(approvalId: string, comment?: string): Promise<void> {
  const res = await fetch(`/api/backend/approvals/${approvalId}/approve`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(comment ? { comment } : {}),
  });
  if (!res.ok) throw new Error("Failed to approve post");
}

async function rejectPost(approvalId: string, comment: string): Promise<void> {
  const res = await fetch(`/api/backend/approvals/${approvalId}/reject`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ comment }),
  });
  if (!res.ok) throw new Error("Failed to reject post");
}

// ---------------------------------------------------------------------------
// Hooks
// ---------------------------------------------------------------------------

/**
 * @hook usePendingApprovals
 * @description Fetches the approval requests that wait for the signed-in Member's review, with
 *              auto-refresh. The Member keys the cache, which outlives a sign-out.
 * @returns TanStack Query result with pending approval request array
 */
export function usePendingApprovals() {
  const { user } = useAuth();
  return useQuery({
    queryKey: ["approvals", "pending", user?.id],
    queryFn: fetchPendingApprovals,
    staleTime: 30_000,
    refetchInterval: 60_000,
    enabled: !!user,
  });
}

/**
 * @hook useSubmitForReview
 * @description Mutation hook for submitting a post for review approval.
 * @returns TanStack Query mutation that invalidates the posts list on success
 */
export function useSubmitForReview() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ postId, comment }: { postId: string; comment?: string }) =>
      submitForReview(postId, comment),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["posts"] });
    },
  });
}

/**
 * @hook useApprovePost
 * @description Mutation hook for approving a pending post.
 * @returns TanStack Query mutation that invalidates the approvals list on success
 */
export function useApprovePost() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ approvalId, comment }: { approvalId: string; comment?: string }) =>
      approvePost(approvalId, comment),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["approvals"] });
    },
  });
}

/**
 * @hook useRejectPost
 * @description Mutation hook for rejecting a pending post with a required comment.
 * @returns TanStack Query mutation that invalidates the approvals list on success
 */
export function useRejectPost() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ approvalId, comment }: { approvalId: string; comment: string }) =>
      rejectPost(approvalId, comment),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["approvals"] });
    },
  });
}
