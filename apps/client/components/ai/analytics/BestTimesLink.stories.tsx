/**
 * @file BestTimesLink.stories.tsx
 * @description Storybook story for BestTimesLink, the shortcut strip of the AI analytics dashboard
 *              that leads to the best times to post on the scheduling page. The story asserts the
 *              link's text from the catalog and that it names the scheduling page's optimal-times
 *              tab.
 *              States covered: default.
 *              Absent by decision: disabled, loading, error and empty, because the strip is a fixed
 *              link that takes no props and reads no data.
 * @layer infrastructure
 */
import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect } from "storybook/test";
import messages from "@/messages/en.json";
import { BestTimesLink } from "./BestTimesLink";

const meta = {
  title: "AI/Analytics/BestTimesLink",
  component: BestTimesLink,
} satisfies Meta<typeof BestTimesLink>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  play: async ({ canvas }) => {
    const link = canvas.getByRole("link", { name: messages.ai.components.bestTimesLink.label });
    await expect(link).toBeVisible();
    await expect(link.getAttribute("href")).toMatch(/\/dashboard\/scheduling\?tab=optimal$/);
  },
};
