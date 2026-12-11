/**
 * @file dialog.stories.tsx
 * @description Storybook stories for the Dialog component: the closed dialog with the trigger that
 *              opens it; the dialog opened through that trigger, which enters with a fade and a
 *              zoom, with no directional slide, and stays centred in the viewport; and the two ways
 *              a user dismisses it, its close control and the Escape key, each of which hands the
 *              focus back to the trigger. The entrance is read from the computed style of the open
 *              content in the browser, so a slide utility on the content fails Open.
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

export const ClosedThroughItsControl: Story = {
  play: async ({ args, canvas, canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    const trigger = canvas.getByRole("button", { name: TRIGGER_LABEL });
    await userEvent.click(trigger);
    const dialog = await page.findByRole("dialog", { name: TITLE });

    await userEvent.click(within(dialog).getByRole("button", { name: "Close" }));

    await waitFor(() => expect(page.queryByRole("dialog")).toBeNull());
    await expect(args.onOpenChange).toHaveBeenLastCalledWith(false);
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await expect(trigger).toHaveFocus();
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
    await expect(trigger).toHaveFocus();
  },
};
