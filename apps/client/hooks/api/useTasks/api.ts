/**
 * @file api.ts
 * @description Internal fetch helpers for task endpoints.
 * @layer infrastructure
 */

import type { CreateTaskInput, ListTasksParams, TaskDto, UpdateTaskInput } from "./types";

/**
 * @description Lists an account's tasks through the proxy, filtered and paged by the given params.
 * @param params - The account, the optional status, priority and assignee filters, and the page
 * @returns The tasks; an empty list when the body carries none. Throws when the response fails.
 */
export async function fetchTasks(params: ListTasksParams): Promise<TaskDto[]> {
  const searchParams = new URLSearchParams();
  searchParams.set("accountId", params.accountId);
  if (params.status) searchParams.set("status", params.status);
  if (params.priority) searchParams.set("priority", params.priority);
  if (params.assigneeId) searchParams.set("assigneeId", params.assigneeId);
  if (params.limit) searchParams.set("limit", String(params.limit));
  if (params.offset) searchParams.set("offset", String(params.offset));

  const res = await fetch(`/api/backend/tasks?${searchParams.toString()}`, {
    cache: "no-store",
    credentials: "include",
  });
  if (!res.ok) throw new Error("Failed to fetch tasks");
  const body = (await res.json()) as { ok: boolean; data?: TaskDto[] };
  return body.ok && body.data ? body.data : [];
}

/**
 * @description Creates a task through the proxy.
 * @param input - The new task's fields
 * @returns The created task's id. Throws when the response fails or carries no id.
 */
export async function createTask(input: CreateTaskInput): Promise<{ id: string }> {
  const res = await fetch("/api/backend/tasks", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error("Failed to create task");
  const body = (await res.json()) as { ok: boolean; data?: { id: string } };
  if (!body.ok || !body.data) throw new Error("Create task failed");
  return body.data;
}

/**
 * @description Updates a task's fields through the proxy; throws when the response fails.
 * @param taskId - The task to update
 * @param input - The fields to change
 */
export async function updateTask(taskId: string, input: UpdateTaskInput): Promise<void> {
  const res = await fetch(`/api/backend/tasks/${taskId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error("Failed to update task");
}

/**
 * @description Marks a task completed through the proxy; throws when the response fails.
 * @param taskId - The task to complete
 * @param accountId - The account the task belongs to
 * @param completedById - The member who completed it
 */
export async function completeTask(
  taskId: string,
  accountId: string,
  completedById: string
): Promise<void> {
  const res = await fetch(`/api/backend/tasks/${taskId}/complete`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify({ accountId, completedById }),
  });
  if (!res.ok) throw new Error("Failed to complete task");
}

/**
 * @description Cancels a task through the proxy; throws when the response fails.
 * @param taskId - The task to cancel
 * @param accountId - The account the task belongs to
 * @param cancelledById - The member who cancelled it
 */
export async function cancelTask(
  taskId: string,
  accountId: string,
  cancelledById: string
): Promise<void> {
  const res = await fetch(`/api/backend/tasks/${taskId}/cancel`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify({ accountId, cancelledById }),
  });
  if (!res.ok) throw new Error("Failed to cancel task");
}
