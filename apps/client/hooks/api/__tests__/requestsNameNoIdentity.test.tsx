/**
 * @file requestsNameNoIdentity.test.tsx
 * @description Pins that the hooks of the brand voice, the AI templates, the team, the inbox and
 *              the template versions send neither the Member nor the Organization: the backend
 *              takes both from the session.
 * @layer infrastructure
 */

import { type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { useTemplateVersions } from "@/lib/hooks/useTemplateVersions";
import { server } from "@/tests/mocks/server";
import {
  useAIPromptTemplates,
  useCreateAIPromptTemplate,
  useDeleteAIPromptTemplate,
} from "../useAIPromptTemplates";
import { useBrandVoice, useUpsertBrandVoice } from "../useBrandVoice";
import { useResolveConversation } from "../useInbox";
import { useInviteTeamMember, useTeamMembers } from "../useTeam";

const BACKEND = "/api/backend";

interface SentRequest {
  readonly method: string;
  readonly url: string;
  readonly body: string;
}

let sent: SentRequest[];

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

beforeEach(() => {
  sent = [];
  server.use(
    http.all(`${BACKEND}/*`, async ({ request }) => {
      const { pathname, search } = new URL(request.url);
      const body = await request.text();
      sent.push({ method: request.method, url: `${pathname}${search}`, body });
      return HttpResponse.json({ ok: true, data: { id: "thing-1", accountId: "account-1" } });
    })
  );
});

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe("the requests of the portal", () => {
  it.each([
    ["the brand voice", () => useBrandVoice("account-1"), "/ai/brand-voice"],
    ["the AI templates", () => useAIPromptTemplates(), "/ai-templates"],
    ["the team", () => useTeamMembers("account-1"), "/team"],
  ])("read %s without naming an Organization", async (_name, useRead, path) => {
    renderHook(() => useRead(), { wrapper });

    await waitFor(() =>
      expect(sent).toEqual([{ method: "GET", url: `${BACKEND}${path}`, body: "" }])
    );
  });

  it("save the brand voice without naming an Organization", async () => {
    const voice = { name: "House", systemPrompt: "Speak plainly" };
    const { result } = renderHook(() => useUpsertBrandVoice(), { wrapper });

    await result.current.mutateAsync(voice);

    expect(sent).toEqual([
      { method: "POST", url: `${BACKEND}/ai/brand-voice`, body: JSON.stringify(voice) },
    ]);
  });

  it("create an AI template without naming an Organization", async () => {
    const template = {
      name: "Launch",
      category: "Sales",
      platforms: ["X"],
      prompt: "Write",
      variables: [],
      tone: [],
    };
    const { result } = renderHook(() => useCreateAIPromptTemplate(), { wrapper });

    await result.current.mutateAsync(template);

    expect(sent).toEqual([
      { method: "POST", url: `${BACKEND}/ai-templates`, body: JSON.stringify(template) },
    ]);
  });

  it("delete an AI template without naming an Organization", async () => {
    const { result } = renderHook(() => useDeleteAIPromptTemplate(), { wrapper });

    await result.current.mutateAsync("template-1");

    expect(sent).toEqual([
      { method: "DELETE", url: `${BACKEND}/ai-templates/template-1`, body: "" },
    ]);
  });

  it("invite a Member without naming an Organization", async () => {
    const invitation = { email: "ada@example.com", name: "Ada" };
    const { result } = renderHook(() => useInviteTeamMember(), { wrapper });

    await result.current.mutateAsync(invitation);

    expect(sent[0]).toEqual({
      method: "POST",
      url: `${BACKEND}/team/invite`,
      body: JSON.stringify(invitation),
    });
  });

  it("resolve a conversation without naming a Member", async () => {
    const { result } = renderHook(() => useResolveConversation(), { wrapper });

    await result.current.mutateAsync("conversation-1");

    expect(sent).toEqual([
      { method: "PATCH", url: `${BACKEND}/inbox/conversations/conversation-1/resolve`, body: "" },
    ]);
  });

  it("create a template version without naming an author", async () => {
    const version = {
      templateId: "template-1",
      version: 2,
      content: "Hello",
      variables: [],
      platforms: [],
      tags: [],
      changeLog: "Second",
      isActive: false,
    };
    const { result } = renderHook(() => useTemplateVersions("template-1", "project-1"), {
      wrapper,
    });

    await result.current.createVersion.mutateAsync(version);

    expect(sent.filter(({ method }) => method === "POST")).toEqual([
      {
        method: "POST",
        url: `${BACKEND}/projects/project-1/templates/template-1/versions`,
        body: JSON.stringify(version),
      },
    ]);
  });
});
