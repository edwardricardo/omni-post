/**
 * @file vitest.stories.config.ts
 * @description Vitest configuration that runs every Storybook story of the client as a test in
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
  // own Vite plugins and resolve their imports through the client tsconfig, as the app does.
  plugins: [storybookTest({ configDir: path.join(import.meta.dirname, ".storybook") })],
  // The preview imports the routing, and so next-intl/routing. Vite's dependency scan does not
  // reach the preview, so on a cache built without it the optimizer finds the module mid-run and
  // reloads the browser, failing every suite that was loading; listing it keeps the cache whole.
  // A story's component imports the locale-aware navigation, and so next-intl/navigation, which
  // a cache built before that story does not hold: it is listed for the same reason.
  optimizeDeps: { include: ["next-intl/routing", "next-intl/navigation"] },
  test: {
    name: "stories",
    // The console contract every portal's stories run under: a console.error or console.warn
    // fails the story.
    setupFiles: ["@packages/vitest-shared/story-console-contract"],
    browser: {
      enabled: true,
      headless: true,
      // No launch option is needed for root inside a container: Playwright passes `--no-sandbox`
      // to Chromium itself unless `chromiumSandbox: true` is set (measured on Playwright 1.63).
      provider: playwright(),
      instances: [{ browser: "chromium" }],
    },
  },
});
