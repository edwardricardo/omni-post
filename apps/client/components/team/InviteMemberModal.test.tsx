/**
 * @file InviteMemberModal.test.tsx
 * @description Tests for the invitation the modal sends: the Organization, the invitee and the
 *              role, and no inviter, because the backend takes it from the session.
 * @layer infrastructure
 */

import React from "react";
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach, afterAll } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { InviteMemberModal } from "./InviteMemberModal";
import { IntlTestProvider } from "../../tests/intl-test-utils";
import { server } from "../../tests/mocks/server";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

describe("InviteMemberModal", () => {
  const onClose = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("sends the invitation without naming an inviter", async () => {
    let sentBody: unknown;
    server.use(
      http.post("/api/backend/team/invite", async ({ request }) => {
        sentBody = await request.json();
        return HttpResponse.json({ ok: true, data: { id: "member-2" } }, { status: 201 });
      })
    );
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <IntlTestProvider>
          <InviteMemberModal accountId="account-1" open onClose={onClose} />
        </IntlTestProvider>
      </QueryClientProvider>
    );
    fireEvent.change(container.querySelector("#invite-name")!, { target: { value: "Ada" } });
    fireEvent.change(container.querySelector("#invite-email")!, {
      target: { value: "ada@example.com" },
    });

    fireEvent.submit(screen.getByRole("combobox").closest("form")!);

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(sentBody).toEqual({
      accountId: "account-1",
      email: "ada@example.com",
      name: "Ada",
      role: "MEMBER",
    });
  });
});
