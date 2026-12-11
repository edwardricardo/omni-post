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
 *              onOpenChange callback. The entrance is read from the computed style of the open
 *              content in the browser, the reading the stories of the shared Dialog make.
 *              Each story renders inside the portal's QueryProvider, which the form's mutation
 *              needs.
 *              States covered: default (Closed), empty (Open), error (PasswordsDiffer), dismissed
 *              (Cancelled, DismissedFromTheKeyboard).
 *              Absent by decision: loading and a password the server refuses, because both are
 *              reached only through the request the mutation sends, and these stories stand in for
 *              no request; disabled, because the form has no disabled control.
 * @layer infrastructure
 */
import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import enMessages from "@/messages/en.json";
import { QueryProvider } from "@/providers/QueryProvider";
import { ChangePasswordDialog } from "./ChangePasswordDialog";

const TEXT = enMessages.security.changePassword;
const COMMON = enMessages.common;

/**
 * What the browser computes for an enter translation no utility sets: the initial value that
 * tw-animate-css registers for the variable, which the enter keyframe reads as no movement.
 */
const NO_ENTER_TRANSLATION = "0";

/** The entrance of the open content, as the browser computes it. */
const enterStyleOf = (element: Element) => {
  const style = getComputedStyle(element);
  return {
    translateX: style.getPropertyValue("--tw-enter-translate-x"),
    translateY: style.getPropertyValue("--tw-enter-translate-y"),
    opacity: style.getPropertyValue("--tw-enter-opacity"),
    scale: style.getPropertyValue("--tw-enter-scale"),
    animationName: style.animationName,
  };
};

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

    const { translateX, translateY, ...fadeAndZoom } = enterStyleOf(dialog);
    await expect([translateX, translateY]).toEqual([NO_ENTER_TRANSLATION, NO_ENTER_TRANSLATION]);
    // fade-in-0 and zoom-in-95, in the form the browser computes them.
    await expect(fadeAndZoom).toEqual({ opacity: "0", scale: ".95", animationName: "enter" });

    // Once the entrance has played, the content sits at the centre of the viewport.
    await Promise.all(dialog.getAnimations().map((animation) => animation.finished));
    const box = dialog.getBoundingClientRect();
    const viewport = canvasElement.ownerDocument.documentElement;
    await expect(box.left + box.width / 2).toBeCloseTo(viewport.clientWidth / 2, 0);
    await expect(box.top + box.height / 2).toBeCloseTo(viewport.clientHeight / 2, 0);
  },
};

export const PasswordsDiffer: Story = {
  play: async ({ args, canvasElement }) => {
    const dialog = await within(canvasElement.ownerDocument.body).findByRole("dialog", {
      name: TEXT.title,
    });
    await userEvent.type(within(dialog).getByLabelText(TEXT.currentPassword), "Current-Pass-01");
    await userEvent.type(within(dialog).getByLabelText(TEXT.newPassword), "Replacement-Pass-02");
    await userEvent.type(
      within(dialog).getByLabelText(TEXT.confirmPassword),
      "Replacement-Pass-03"
    );

    await userEvent.click(within(dialog).getByRole("button", { name: TEXT.button }));

    await expect(within(dialog).getByRole("alert")).toHaveTextContent(TEXT.passwordsMismatch);
    await expect(args.onOpenChange).not.toHaveBeenCalled();
  },
};

export const Cancelled: Story = {
  play: async ({ args, canvasElement }) => {
    const dialog = await within(canvasElement.ownerDocument.body).findByRole("dialog", {
      name: TEXT.title,
    });

    await userEvent.click(within(dialog).getByRole("button", { name: COMMON.cancel }));

    await expect(args.onOpenChange).toHaveBeenCalledTimes(1);
    await expect(args.onOpenChange).toHaveBeenLastCalledWith(false);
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
