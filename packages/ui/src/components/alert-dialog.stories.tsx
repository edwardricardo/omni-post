/**
 * @file alert-dialog.stories.tsx
 * @description Storybook stories for the AlertDialog component, the confirmation prompt: the
 *              closed prompt with the trigger that opens it; the prompt opened through that
 *              trigger, which enters with a fade and a zoom, with no directional slide, and stays
 *              centred in the viewport; its confirmation, which runs the action and closes it; and
 *              the two ways a user declines, its cancel control and the Escape key, each of which
 *              closes it without running the action and hands the focus back to the trigger. The
 *              entrance is read from the computed style of the open content in the browser, so a
 *              slide utility on the content fails Open.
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

    const { translateX, translateY, ...fadeAndZoom } = enterStyleOf(prompt);
    await expect([translateX, translateY]).toEqual([NO_ENTER_TRANSLATION, NO_ENTER_TRANSLATION]);
    // fade-in-0 and zoom-in-95, in the form the browser computes them.
    await expect(fadeAndZoom).toEqual({ opacity: "0", scale: ".95", animationName: "enter" });

    // Once the entrance has played, the content sits at the centre of the viewport.
    await Promise.all(prompt.getAnimations().map((animation) => animation.finished));
    const box = prompt.getBoundingClientRect();
    const viewport = canvasElement.ownerDocument.documentElement;
    await expect(box.left + box.width / 2).toBeCloseTo(viewport.clientWidth / 2, 0);
    await expect(box.top + box.height / 2).toBeCloseTo(viewport.clientHeight / 2, 0);
  },
};

export const Cancelled: Story = {
  play: async ({ args, canvas, canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    const trigger = canvas.getByRole("button", { name: TRIGGER_LABEL });
    await userEvent.click(trigger);
    const prompt = await page.findByRole("alertdialog", { name: TITLE });

    await userEvent.click(within(prompt).getByRole("button", { name: CANCEL_LABEL }));

    await waitFor(() => expect(page.queryByRole("alertdialog")).toBeNull());
    await expect(onConfirm).not.toHaveBeenCalled();
    await expect(args.onOpenChange).toHaveBeenLastCalledWith(false);
    await expect(trigger).toHaveFocus();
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
    await expect(trigger).toHaveFocus();
  },
};
