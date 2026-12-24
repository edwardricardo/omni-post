/**
 * @file queries.ts
 * @description Read-only hooks for task management.
 * @layer infrastructure
 */

"use client";

import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/lib/auth/authContext";
import { fetchTasks } from "./api";

/**
 * @hook useTasks
 * @description Fetches the tasks of the signed-in Member's Organization with optional status,
 *              priority, and assignee filters. The Member keys the cache, which outlives a
 *              sign-out.
 * @param params - Filter options: status, priority, assigneeId
 * @returns TanStack Query result with task array
 */
export function useTasks(params: { status?: string; priority?: string; assigneeId?: string }) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ["tasks", user?.id, params],
    queryFn: () => fetchTasks(params),
    staleTime: 30_000,
    enabled: !!user,
  });
}
