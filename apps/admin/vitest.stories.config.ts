/**
 * @file vitest.stories.config.ts
 * @description Vitest configuration that runs every Storybook story of the admin as a test in
 *              headless Chromium through @storybook/addon-vitest: the story renders, its play
 *              function runs, and axe and the console contract can fail it. Kept apart from
 *              vitest.config.ts, because the jsdom suite must never start a browser.
 * @layer infrastructure
 */
import path from "node:path";
import { storybookTest } from "@storybook/addon-vitest/vitest-plugin";
import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // The plugin loads .storybook/main.ts, so the stories render through the Next.js framework's
  // own Vite plugins and resolve their imports through the admin tsconfig, as the app does.
  plugins: [storybookTest({ configDir: path.join(import.meta.dirname, ".storybook") })],
  // The modules the optimizer is given before a run starts. A module it finds mid-run makes it
  // re-optimize and reload the browser, which fails every story file loading at that moment. Both
  // portals' lists follow one rule. A module is added when a run that starts with no dependency
  // cache finds it mid-run: an import of the preview, which Vite's scan of the story files does
  // not reach. A module a story imports is not added: that scan finds it, the battery deletes the
  // cache before each story step and CI keeps none, so only a cache built before the story lacks
  // it, and a run on such a cache fails once and leaves a cache the next run passes on. An entry
  // the list holds is not removed. The lists differ by what each portal's preview imports and by
  // the entries each holds.
  // Here the preview imports the routing, and so next-intl/routing; lucide-react, which a story's
  // component imports, is an entry the list holds.
  optimizeDeps: { include: ["next-intl/routing", "lucide-react"] },
  test: {
    name: "stories",
    // The console contract every portal's stories run under: a console.error or console.warn
    // fails the story.
    setupFiles: ["@packages/vitest-shared/story-console-contract"],
    browser: {
      enabled: true,
      headless: true,
      provider: playwright(),
      instances: [{ browser: "chromium" }],
    },
  },
});
