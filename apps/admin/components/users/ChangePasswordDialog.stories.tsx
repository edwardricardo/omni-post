/**
 * @file ChangePasswordDialog.stories.tsx
 * @description Storybook stories for ChangePasswordDialog, the form in the shared Dialog of
 *              @packages/ui where an administrator changes their own password: the closed dialog,
 *              which renders nothing; the open dialog with its three empty fields, which enters
 *              with a fade and a zoom, with no directional slide, centred in the viewport; the
 *              alert the form shows when the new password and its confirmation differ, before any
 *              request is sent; and the two ways an administrator dismisses it, its cancel control
 *              and the Escape key, each of which asks the owner to close it. The dialog's
 *              visibility is the owner's: each story reads the request to close from the
 *              onOpenChange callback, and Cancelled renders the dialog under an owner that grants
 *              it, as the users page does, so the dialog closes with an exit that fades and zooms
 *              out with no directional slide. The entrance and the exit are read from the computed
 *              style of the content in the browser, the reading the stories of the shared Dialog
 *              make.
 *              Each story renders inside the portal's QueryProvider, which the form's mutation
 *              needs.
 *              States covered: default (Closed), empty (Open), error (PasswordsDiffer), dismissed
 *              (Cancelled, DismissedFromTheKeyboard).
 *              Absent by decision: loading and a password the server refuses, because both are
 *              reached only through the request the mutation sends, and these stories stand in for
 *              no request; disabled, because the form has no disabled control.
 * @layer infrastructure
 */
import { useState, type ComponentProps } from "react";
import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import {
  ENTRANCE_WITHOUT_SLIDE,
  EXIT_WITHOUT_SLIDE,
  enterStyleOf,
  exitStyleOnceClosed,
  restingCentreOffsetOf,
} from "@packages/ui/storybook";
import enMessages from "@/messages/en.json";
import { QueryProvider } from "@/providers/QueryProvider";
import { ChangePasswordDialog } from "./ChangePasswordDialog";

const TEXT = enMessages.security.changePassword;
const COMMON = enMessages.common;

/** What an administrator types into the form's three fields. */
interface PasswordChange {
  /** The password the administrator signs in with today. */
  currentPassword: string;
  /** The password that replaces it. */
  newPassword: string;
  /** The new password typed again. */
  confirmPassword: string;
}

/**
 * A change the form accepts: the new password meets its length, upper-case and digit rules and
 * the confirmation repeats it. The values belong to no account, and a story that types them stops
 * before the form sends a request.
 */
const makePasswordChange = (overrides?: Partial<PasswordChange>): PasswordChange => ({
  currentPassword: "Story-Current-Value-1",
  newPassword: "Story-Replacement-Value-2",
  confirmPassword: "Story-Replacement-Value-2",
  ...overrides,
});

/** A confirmation that differs from the factory's new password in its last character. */
const MISTYPED_CONFIRMATION = "Story-Replacement-Value-3";

/** An owner that closes the dialog when it asks to be closed, as the users page does. */
function ClosingOwner({ open, onOpenChange }: ComponentProps<typeof ChangePasswordDialog>) {
  const [isOpen, setIsOpen] = useState(open);
  return (
    <ChangePasswordDialog
      open={isOpen}
      onOpenChange={(next) => {
        onOpenChange(next);
        setIsOpen(next);
      }}
    />
  );
}

const meta = {
  title: "Admin/Users/ChangePasswordDialog",
  component: ChangePasswordDialog,
  decorators: [
    (Story) => (
      <QueryProvider>
        <Story />
      </QueryProvider>
    ),
  ],
  args: {
    open: true,
    onOpenChange: fn(),
  },
} satisfies Meta<typeof ChangePasswordDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Closed: Story = {
  args: { open: false },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement.ownerDocument.body).queryByRole("dialog")).toBeNull();
  },
};

export const Open: Story = {
  play: async ({ canvasElement }) => {
    const dialog = await within(canvasElement.ownerDocument.body).findByRole("dialog", {
      name: TEXT.title,
    });
    await expect(dialog).toHaveAccessibleDescription(TEXT.description);
    await expect(within(dialog).getByLabelText(TEXT.currentPassword)).toHaveValue("");
    await expect(within(dialog).getByLabelText(TEXT.newPassword)).toHaveValue("");
    await expect(within(dialog).getByLabelText(TEXT.confirmPassword)).toHaveValue("");
    await expect(within(dialog).queryByRole("alert")).toBeNull();

    await expect(enterStyleOf(dialog)).toEqual(ENTRANCE_WITHOUT_SLIDE);
    const offset = await restingCentreOffsetOf(dialog);
    await expect(offset.x).toBeCloseTo(0, 0);
    await expect(offset.y).toBeCloseTo(0, 0);
  },
};

export const PasswordsDiffer: Story = {
  play: async ({ args, canvasElement }) => {
    const change = makePasswordChange({ confirmPassword: MISTYPED_CONFIRMATION });
    const dialog = await within(canvasElement.ownerDocument.body).findByRole("dialog", {
      name: TEXT.title,
    });
    await userEvent.type(
      within(dialog).getByLabelText(TEXT.currentPassword),
      change.currentPassword
    );
    await userEvent.type(within(dialog).getByLabelText(TEXT.newPassword), change.newPassword);
    await userEvent.type(
      within(dialog).getByLabelText(TEXT.confirmPassword),
      change.confirmPassword
    );

    await userEvent.click(within(dialog).getByRole("button", { name: TEXT.button }));

    await expect(within(dialog).getByRole("alert")).toHaveTextContent(TEXT.passwordsMismatch);
    await expect(args.onOpenChange).not.toHaveBeenCalled();
  },
};

export const Cancelled: Story = {
  render: (args) => <ClosingOwner {...args} />,
  play: async ({ args, canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    const dialog = await page.findByRole("dialog", { name: TEXT.title });
    const exit = exitStyleOnceClosed(dialog);

    await userEvent.click(within(dialog).getByRole("button", { name: COMMON.cancel }));

    await expect(args.onOpenChange).toHaveBeenCalledTimes(1);
    await expect(args.onOpenChange).toHaveBeenLastCalledWith(false);
    // A dialog that stays open fails here: the reading settles only once the content is closed.
    await waitFor(() => expect(dialog).toHaveAttribute("data-state", "closed"));
    await expect(await exit).toEqual(EXIT_WITHOUT_SLIDE);
    await waitFor(() => expect(page.queryByRole("dialog")).toBeNull());
  },
};

export const DismissedFromTheKeyboard: Story = {
  play: async ({ args, canvasElement }) => {
    const dialog = await within(canvasElement.ownerDocument.body).findByRole("dialog", {
      name: TEXT.title,
    });
    // The dialog takes the focus as it opens: its first field holds it.
    await expect(within(dialog).getByLabelText(TEXT.currentPassword)).toHaveFocus();

    await userEvent.keyboard("{Escape}");

    await expect(args.onOpenChange).toHaveBeenCalledTimes(1);
    await expect(args.onOpenChange).toHaveBeenLastCalledWith(false);
  },
};
