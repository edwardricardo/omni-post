/**
 * @file useTeam.test.tsx
 * @description Tests for the team mutations: what the role change and the removal put on the
 *              wire. The backend takes the acting Member from the session, so neither request
 *              names one, not even when a caller hands the hook an extra field.
 * @layer infrastructure
 */

import React from "react";
import { describe, it, expect, beforeAll, beforeEach, afterEach, afterAll } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useRemoveTeamMember, useUpdateTeamMemberRole } from "../useTeam";
import { server } from "../../../tests/mocks/server";

const MEMBER_URL = "/api/backend/team/member-1";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

function wrapper({ children }: { children: React.ReactNode }) {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe("useTeam mutations", () => {
  let sentBody: string | undefined;

  beforeEach(() => {
    sentBody = undefined;
  });

  it("sends the new role alone when a role is changed", async () => {
    server.use(
      http.patch(`${MEMBER_URL}/role`, async ({ request }) => {
        sentBody = await request.text();
        return HttpResponse.json({ ok: true, data: { updated: true } });
      })
    );
    const { result } = renderHook(() => useUpdateTeamMemberRole(), { wrapper });
    const change = { memberId: "member-1", newRole: "VIEWER", changerMemberId: "member-9" };

    result.current.mutate(change);

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(sentBody).toBe(JSON.stringify({ newRole: "VIEWER" }));
  });

  it("sends no body when a member is removed", async () => {
    server.use(
      http.delete(MEMBER_URL, async ({ request }) => {
        sentBody = await request.text();
        return HttpResponse.json({ ok: true, data: { removed: true } });
      })
    );
    const { result } = renderHook(() => useRemoveTeamMember(), { wrapper });
    const removal = { memberId: "member-1", changerMemberId: "member-9" };

    result.current.mutate(removal);

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(sentBody).toBe("");
  });
});
