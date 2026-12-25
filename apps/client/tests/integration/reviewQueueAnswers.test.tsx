/**
 * @file reviewQueueAnswers.test.tsx
 * @description The review queue, its panel and the comment thread over the bodies the backend
 *              answers, served by MSW 3: `GET /approvals/pending` answers `{ approvals }`,
 *              `GET /posts/:postId/comments` answers `{ items, totalCount }`, and a submission
 *              answers `{ requestId }`. The fields are the ones the backend's DTOs have.
 * @layer infrastructure
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, afterAll, vi } from "vitest";
import { fireEvent, render, renderHook, screen } from "@testing-library/react";
import React from "react";
import { http, HttpResponse } from "msw";
import { NextIntlClientProvider } from "next-intl";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import messages from "../../messages/en.json";
import { ApprovalQueue } from "../../components/approvals/ApprovalQueue";
import { useSubmitForReview } from "../../hooks/api/useApprovals";
import { server } from "../mocks/server";

vi.mock("@/lib/auth/authContext", () => {
  const session = { user: { id: "member-1", accountId: "account-1" } };
  return { useAuth: () => session };
});

const PROXY = "/api/backend";
const POST_ID = "post-1";
const WHEN = "2026-05-20T00:00:00.000Z";

/** One request, as `ApprovalRequestDTO` has it; a request with no comment has no such field. */
function approval(overrides: Record<string, unknown> = {}) {
  return {
    id: "request-1",
    postId: POST_ID,
    submitterId: "member-2",
    status: "PENDING",
    comment: "Please check the tone",
    reviews: [],
    createdAt: WHEN,
    updatedAt: WHEN,
    ...overrides,
  };
}

/** One comment, as `CommentDTO` has it; a comment with no reply has no `replies`. */
function comment(overrides: Record<string, unknown> = {}) {
  return {
    id: "comment-1",
    postId: POST_ID,
    authorId: "member-2",
    body: "Is the date right?",
    mentions: [],
    isEdited: false,
    createdAt: WHEN,
    updatedAt: WHEN,
    ...overrides,
  };
}

function wrapper({ children }: { children: React.ReactNode }) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return (
    <NextIntlClientProvider locale="en" messages={messages}>
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </NextIntlClientProvider>
  );
}

const answer = (data: unknown, status = 200) => HttpResponse.json({ ok: true, data }, { status });

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());

beforeEach(() => {
  server.use(
    http.get(`${PROXY}/approvals/pending`, () => answer({ approvals: [approval()] })),
    http.get(`${PROXY}/posts/${POST_ID}/comments`, () =>
      answer({
        items: [
          comment({ replies: [comment({ id: "comment-2", parentId: "comment-1", body: "Yes" })] }),
          comment({ id: "comment-3", authorId: null, body: "From an erased Member" }),
        ],
        totalCount: 3,
      })
    )
  );
});

describe("the review queue over the backend's answers", () => {
  it("shows the submitter's comment of a request that waits", async () => {
    render(<ApprovalQueue />, { wrapper });

    expect(await screen.findByText("Please check the tone")).toBeDefined();
    expect(screen.getAllByRole("button", { name: "Review" })).toHaveLength(1);
  });

  it("shows a request that was submitted with no comment", async () => {
    server.use(
      http.get(`${PROXY}/approvals/pending`, () => {
        const { comment: _comment, ...withoutComment } = approval();
        return answer({ approvals: [withoutComment] });
      })
    );

    render(<ApprovalQueue />, { wrapper });

    expect(await screen.findAllByRole("button", { name: "Review" })).toHaveLength(1);
  });

  it("says the queue is empty when no request waits", async () => {
    server.use(http.get(`${PROXY}/approvals/pending`, () => answer({ approvals: [] })));

    render(<ApprovalQueue />, { wrapper });

    await screen.findByText("No pending approvals");
    expect(screen.queryAllByRole("button", { name: "Review" })).toEqual([]);
  });

  it("opens the panel of a request with its comments and their replies", async () => {
    render(<ApprovalQueue />, { wrapper });

    fireEvent.click(await screen.findByRole("button", { name: "Review" }));

    const shown = await screen.findAllByText(/^(Is the date right\?|Yes|From an erased Member)$/);
    expect(shown.map((element) => element.textContent)).toEqual([
      "Is the date right?",
      "Yes",
      "From an erased Member",
    ]);
  });
});

describe("a submission over the backend's answer", () => {
  it("resolves with the id of the new request", async () => {
    server.use(
      http.post(`${PROXY}/posts/${POST_ID}/submit-for-review`, () =>
        answer({ requestId: "request-9" }, 201)
      )
    );
    const { result } = renderHook(() => useSubmitForReview(), { wrapper });

    const submission: { requestId: string } = await result.current.mutateAsync({
      postId: POST_ID,
    });

    expect(submission).toEqual({ requestId: "request-9" });
  });
});
