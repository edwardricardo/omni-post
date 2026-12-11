/**
 * @file alert-dialog.stories.tsx
 * @description Storybook stories for the AlertDialog component, the confirmation prompt: the
 *              closed prompt with the trigger that opens it; the prompt opened through that
 *              trigger, which enters with a fade and a zoom, with no directional slide, and stays
 *              centred in the viewport; its confirmation, which runs the action and closes it; and
 *              the two ways a user declines, its cancel control and the Escape key, each of which
 *              closes it without running the action and hands the focus back to the trigger, the
 *              cancel control's way with an exit that fades and zooms out with no directional
 *              slide. The entrance and the exit are read from the computed style of the content
 *              in the browser, while it is open and while it is closing, so a slide utility on the
 *              content fails Open or Cancelled.
 *              States covered: default (Closed) and open (Open, Cancelled, Confirmed,
 *              DismissedFromTheKeyboard).
 *              Absent by decision: disabled, loading, error and empty, because the prompt is a
 *              container whose own states are open and closed; the action it confirms carries the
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
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "./alert-dialog";

const TRIGGER_LABEL = "Delete draft";
const TITLE = "Delete this draft?";
const DESCRIPTION = "The draft and its media leave the calendar. This cannot be undone.";
const CANCEL_LABEL = "Keep draft";
const CONFIRM_LABEL = "Delete";

/** Stands in for the action the prompt confirms. */
const onConfirm = fn();

const meta = {
  title: "Components/UI/AlertDialog",
  component: AlertDialog,
  subcomponents: {
    AlertDialogTrigger,
    AlertDialogContent,
    AlertDialogHeader,
    AlertDialogTitle,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogCancel,
    AlertDialogAction,
  },
  args: {
    onOpenChange: fn(),
  },
  beforeEach: () => {
    onConfirm.mockClear();
  },
  render: (args) => (
    <AlertDialog {...args}>
      <AlertDialogTrigger>{TRIGGER_LABEL}</AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{TITLE}</AlertDialogTitle>
          <AlertDialogDescription>{DESCRIPTION}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{CANCEL_LABEL}</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>{CONFIRM_LABEL}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  ),
} satisfies Meta<typeof AlertDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Closed: Story = {
  play: async ({ canvas, canvasElement }) => {
    const trigger = canvas.getByRole("button", { name: TRIGGER_LABEL });
    await expect(trigger).toBeVisible();
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await expect(within(canvasElement.ownerDocument.body).queryByRole("alertdialog")).toBeNull();
  },
};

export const Open: Story = {
  play: async ({ args, canvas, canvasElement }) => {
    const trigger = canvas.getByRole("button", { name: TRIGGER_LABEL });
    await userEvent.click(trigger);
    const prompt = await within(canvasElement.ownerDocument.body).findByRole("alertdialog", {
      name: TITLE,
    });
    await expect(prompt).toHaveAccessibleDescription(DESCRIPTION);
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    await expect(args.onOpenChange).toHaveBeenLastCalledWith(true);

    await expect(enterStyleOf(prompt)).toEqual(ENTRANCE_WITHOUT_SLIDE);
    const offset = await restingCentreOffsetOf(prompt);
    await expect(offset.x).toBeCloseTo(0, 0);
    await expect(offset.y).toBeCloseTo(0, 0);
  },
};

export const Cancelled: Story = {
  play: async ({ args, canvas, canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    const trigger = canvas.getByRole("button", { name: TRIGGER_LABEL });
    await userEvent.click(trigger);
    const prompt = await page.findByRole("alertdialog", { name: TITLE });
    const exit = exitStyleOnceClosed(prompt);

    await userEvent.click(within(prompt).getByRole("button", { name: CANCEL_LABEL }));

    // A prompt that stays open fails here: the reading settles only once the content is closed.
    await waitFor(() => expect(prompt).toHaveAttribute("data-state", "closed"));
    await expect(await exit).toEqual(EXIT_WITHOUT_SLIDE);
    await waitFor(() => expect(page.queryByRole("alertdialog")).toBeNull());
    await expect(onConfirm).not.toHaveBeenCalled();
    await expect(args.onOpenChange).toHaveBeenLastCalledWith(false);
    // The primitive hands the focus back in a task of its own, after the content unmounts.
    await waitFor(() => expect(trigger).toHaveFocus());
  },
};

export const Confirmed: Story = {
  play: async ({ args, canvas, canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    await userEvent.click(canvas.getByRole("button", { name: TRIGGER_LABEL }));
    const prompt = await page.findByRole("alertdialog", { name: TITLE });

    await userEvent.click(within(prompt).getByRole("button", { name: CONFIRM_LABEL }));

    await waitFor(() => expect(page.queryByRole("alertdialog")).toBeNull());
    await expect(onConfirm).toHaveBeenCalledTimes(1);
    await expect(args.onOpenChange).toHaveBeenLastCalledWith(false);
  },
};

export const DismissedFromTheKeyboard: Story = {
  play: async ({ args, canvas, canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    const trigger = canvas.getByRole("button", { name: TRIGGER_LABEL });
    await userEvent.tab();
    await expect(trigger).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    const prompt = await page.findByRole("alertdialog", { name: TITLE });
    // The prompt puts the focus on its cancel control, so a stray Enter declines.
    await expect(within(prompt).getByRole("button", { name: CANCEL_LABEL })).toHaveFocus();

    await userEvent.keyboard("{Escape}");

    await waitFor(() => expect(page.queryByRole("alertdialog")).toBeNull());
    await expect(onConfirm).not.toHaveBeenCalled();
    await expect(args.onOpenChange).toHaveBeenLastCalledWith(false);
    // The primitive hands the focus back in a task of its own, after the content unmounts.
    await waitFor(() => expect(trigger).toHaveFocus());
  },
};
