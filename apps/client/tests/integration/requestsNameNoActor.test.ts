/**
 * @file requestsNameNoActor.test.ts
 * @description The requests of the approval, comment and task hooks, exercised through the proxy
 *              with MSW 3: none names who acts or for which Organization, because the backend
 *              takes both from the session. The reading hooks still keep one cache entry per
 *              signed-in Member, and ask for nothing before one is known.
 * @layer infrastructure
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, afterAll, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import React from "react";
import { http, HttpResponse } from "msw";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import {
  useApprovePost,
  usePendingApprovals,
  useRejectPost,
  useSubmitForReview,
} from "../../hooks/api/useApprovals";
import { useAddComment } from "../../hooks/api/useComments";
import {
  useCancelTask,
  useCompleteTask,
  useCreateTask,
  useTasks,
  useUpdateTask,
} from "../../hooks/api/useTasks";
import { server } from "../mocks/server";

const session = vi.hoisted(() => ({
  user: null as { id: string; accountId: string } | null,
}));

vi.mock("@/lib/auth/authContext", () => ({ useAuth: () => session }));

const PROXY = "/api/backend";
const MEMBER = { id: "member-1", accountId: "account-1" };

/** What one request carried. */
interface SentRequest {
  method: string;
  url: string;
  body: unknown;
}

let sent: SentRequest[];
let queryClient: QueryClient;

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());

beforeEach(() => {
  sent = [];
  session.user = MEMBER;
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  server.use(
    http.all(`${PROXY}/*`, async ({ request }) => {
      const url = new URL(request.url);
      const text = await request.text();
      sent.push({
        method: request.method,
        url: `${url.pathname}${url.search}`,
        body: text === "" ? null : JSON.parse(text),
      });
      const read = url.pathname.endsWith("/approvals/pending") ? { approvals: [] } : [];
      return HttpResponse.json({ ok: true, data: request.method === "GET" ? read : { id: "new" } });
    })
  );
});

function wrapper({ children }: { children: React.ReactNode }) {
  return React.createElement(QueryClientProvider, { client: queryClient }, children);
}

/** Runs one mutation of a hook and answers the only request it sent. */
async function sentBy<TInput>(
  useMutationHook: () => { mutateAsync: (input: TInput) => Promise<unknown> },
  input: TInput
): Promise<SentRequest | undefined> {
  const { result } = renderHook(() => useMutationHook(), { wrapper });
  await result.current.mutateAsync(input);
  expect(sent).toHaveLength(1);
  return sent[0];
}

describe("the requests of the approval hooks", () => {
  it("submits a post with its comment alone", async () => {
    const request = await sentBy(useSubmitForReview, { postId: "post-1", comment: "Ready" });

    expect(request).toEqual({
      method: "POST",
      url: `${PROXY}/posts/post-1/submit-for-review`,
      body: { comment: "Ready" },
    });
  });

  it("approves with an empty body when there is no comment", async () => {
    const request = await sentBy(useApprovePost, { approvalId: "approval-1" });

    expect(request).toEqual({
      method: "POST",
      url: `${PROXY}/approvals/approval-1/approve`,
      body: {},
    });
  });

  it("rejects with the reason alone", async () => {
    const request = await sentBy(useRejectPost, { approvalId: "approval-1", comment: "Too long" });

    expect(request).toEqual({
      method: "POST",
      url: `${PROXY}/approvals/approval-1/reject`,
      body: { comment: "Too long" },
    });
  });

  it("reads the queue without naming a reviewer", async () => {
    const { result } = renderHook(() => usePendingApprovals(), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(sent).toEqual([{ method: "GET", url: `${PROXY}/approvals/pending`, body: null }]);
  });
});

describe("the requests of the comment hooks", () => {
  it("adds a reply with its text and its parent alone", async () => {
    const request = await sentBy(() => useAddComment("post-1"), {
      body: "Agreed",
      parentId: "comment-1",
    });

    expect(request).toEqual({
      method: "POST",
      url: `${PROXY}/posts/post-1/comments`,
      body: { body: "Agreed", parentId: "comment-1" },
    });
  });
});

describe("the requests of the task hooks", () => {
  it("creates a task with its own fields, the assignee included", async () => {
    const input = { title: "Draft", priority: "HIGH", assigneeId: "member-2" } as const;

    const request = await sentBy(useCreateTask, input);

    expect(request).toEqual({ method: "POST", url: `${PROXY}/tasks`, body: input });
  });

  it("updates a task with the changed fields alone", async () => {
    const request = await sentBy(useUpdateTask, { taskId: "task-1", title: "Renamed" });

    expect(request).toEqual({
      method: "PATCH",
      url: `${PROXY}/tasks/task-1`,
      body: { title: "Renamed" },
    });
  });

  it.each([
    ["completes", useCompleteTask, "complete"],
    ["cancels", useCancelTask, "cancel"],
  ] as const)("%s a task with no body", async (_verb, useHook, action) => {
    const request = await sentBy(useHook, { taskId: "task-1" });

    expect(request).toEqual({
      method: "POST",
      url: `${PROXY}/tasks/task-1/${action}`,
      body: null,
    });
  });

  it("lists the tasks with the filters alone", async () => {
    const { result } = renderHook(() => useTasks({ status: "OPEN" }), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(sent).toEqual([{ method: "GET", url: `${PROXY}/tasks?status=OPEN`, body: null }]);
  });
});

describe.each([
  ["the review queue", () => usePendingApprovals()],
  ["the task list", () => useTasks({})],
])("the cache of %s", (_name, useRead) => {
  it("asks for nothing while no Member is signed in", () => {
    session.user = null;

    const { result } = renderHook(() => useRead(), { wrapper });

    expect(result.current.fetchStatus).toBe("idle");
    expect(sent).toEqual([]);
  });

  it("asks again when another Member signs in", async () => {
    const { result, rerender } = renderHook(() => useRead(), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    session.user = { id: "member-2", accountId: "account-2" };
    rerender();

    await waitFor(() => expect(sent).toHaveLength(2));
  });
});
