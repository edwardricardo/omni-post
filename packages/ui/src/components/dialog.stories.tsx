/**
 * @file dialog.stories.tsx
 * @description Storybook stories for the Dialog component: the closed dialog with the trigger that
 *              opens it; the dialog opened through that trigger, which enters with a fade and a
 *              zoom, with no directional slide, and stays centred in the viewport; and the two ways
 *              a user dismisses it, its close control and the Escape key, each of which hands the
 *              focus back to the trigger, the close control's way with an exit that fades and
 *              zooms out with no directional slide. The entrance and the exit are read from the
 *              computed style of the content in the browser, while it is open and while it is
 *              closing, so a slide utility on the content fails Open or ClosedThroughItsControl.
 *              States covered: default (Closed) and open (Open, ClosedThroughItsControl,
 *              DismissedFromTheKeyboard).
 *              Absent by decision: disabled, loading, error and empty, because the dialog is a
 *              container whose own states are open and closed; the content it frames carries the
 *              others.
 * @layer infrastructure
 */
import type { Meta, StoryObj } from "@storybook/react";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import {
  ENTRANCE_WITHOUT_SLIDE,
  EXIT_WITHOUT_SLIDE,
  enterStyleOf,
  exitStyleOnceClosed,
  restingCentreOffsetOf,
} from "../storybook";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "./dialog";

const TRIGGER_LABEL = "Edit profile";
const TITLE = "Edit profile";
const DESCRIPTION = "Change the name and the photo other members see.";

const meta = {
  title: "Components/UI/Dialog",
  component: Dialog,
  subcomponents: { DialogTrigger, DialogContent, DialogHeader, DialogTitle, DialogDescription },
  args: {
    onOpenChange: fn(),
  },
  render: (args) => (
    <Dialog {...args}>
      <DialogTrigger>{TRIGGER_LABEL}</DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{TITLE}</DialogTitle>
          <DialogDescription>{DESCRIPTION}</DialogDescription>
        </DialogHeader>
      </DialogContent>
    </Dialog>
  ),
} satisfies Meta<typeof Dialog>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Closed: Story = {
  play: async ({ canvas, canvasElement }) => {
    const trigger = canvas.getByRole("button", { name: TRIGGER_LABEL });
    await expect(trigger).toBeVisible();
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await expect(within(canvasElement.ownerDocument.body).queryByRole("dialog")).toBeNull();
  },
};

export const Open: Story = {
  play: async ({ args, canvas, canvasElement }) => {
    const trigger = canvas.getByRole("button", { name: TRIGGER_LABEL });
    await userEvent.click(trigger);
    const dialog = await within(canvasElement.ownerDocument.body).findByRole("dialog", {
      name: TITLE,
    });
    await expect(dialog).toHaveAccessibleDescription(DESCRIPTION);
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    await expect(args.onOpenChange).toHaveBeenLastCalledWith(true);

    await expect(enterStyleOf(dialog)).toEqual(ENTRANCE_WITHOUT_SLIDE);
    const offset = await restingCentreOffsetOf(dialog);
    await expect(offset.x).toBeCloseTo(0, 0);
    await expect(offset.y).toBeCloseTo(0, 0);
  },
};

export const ClosedThroughItsControl: Story = {
  play: async ({ args, canvas, canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    const trigger = canvas.getByRole("button", { name: TRIGGER_LABEL });
    await userEvent.click(trigger);
    const dialog = await page.findByRole("dialog", { name: TITLE });
    const exit = exitStyleOnceClosed(dialog);

    await userEvent.click(within(dialog).getByRole("button", { name: "Close" }));

    // A dialog that stays open fails here: the reading settles only once the content is closed.
    await waitFor(() => expect(dialog).toHaveAttribute("data-state", "closed"));
    await expect(await exit).toEqual(EXIT_WITHOUT_SLIDE);
    await waitFor(() => expect(page.queryByRole("dialog")).toBeNull());
    await expect(args.onOpenChange).toHaveBeenLastCalledWith(false);
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    // The primitive hands the focus back in a task of its own, after the content unmounts.
    await waitFor(() => expect(trigger).toHaveFocus());
  },
};

export const DismissedFromTheKeyboard: Story = {
  play: async ({ args, canvas, canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    const trigger = canvas.getByRole("button", { name: TRIGGER_LABEL });
    await userEvent.tab();
    await expect(trigger).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    const dialog = await page.findByRole("dialog", { name: TITLE });
    // The focus moves into the dialog: its close control is the only focusable element there.
    await expect(within(dialog).getByRole("button", { name: "Close" })).toHaveFocus();

    await userEvent.keyboard("{Escape}");

    await waitFor(() => expect(page.queryByRole("dialog")).toBeNull());
    await expect(args.onOpenChange).toHaveBeenLastCalledWith(false);
    // The primitive hands the focus back in a task of its own, after the content unmounts.
    await waitFor(() => expect(trigger).toHaveFocus());
  },
};
