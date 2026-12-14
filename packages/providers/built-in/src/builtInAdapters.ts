/**
 * @file builtInAdapters.ts
 * @description The Platform adapters the product runs, built in one place. Each composition root
 *   calls `createBuiltInAdapters` with its own dependencies and receives one adapter per Platform,
 *   keyed by the lowercase provider name.
 * @layer infrastructure
 */
import type { Logger } from "pino";
import { createBlueskyAdapter } from "@providers/bluesky";
import { createFacebookAdapter } from "@providers/facebook";
import { createInstagramAdapter } from "@providers/instagram";
import { createLinkedInAdapter } from "@providers/linkedin";
import { createPinterestAdapter } from "@providers/pinterest";
import { createSnapchatAdapter } from "@providers/snapchat";
import { createTelegramAdapter } from "@providers/telegram";
import { createThreadsAdapter } from "@providers/threads";
import { createXAdapter } from "@providers/x";
import { createYouTubeAdapter } from "@providers/youtube";

/** What a composition root gives every built-in adapter. */
interface BuiltInAdapterDeps {
  /** The logger each adapter writes to. Without one, an adapter builds its own. */
  logger?: Logger;
}

/**
 * @description Builds one adapter per Platform the product runs. Each call builds new adapters,
 *   so a composition root owns the ones it receives.
 * @param deps - What the composition root gives every adapter
 * @returns The adapters by lowercase provider name, in registration order
 */
export function createBuiltInAdapters(deps: BuiltInAdapterDeps = {}) {
  return {
    x: createXAdapter(deps),
    instagram: createInstagramAdapter(deps),
    facebook: createFacebookAdapter(deps),
    youtube: createYouTubeAdapter(deps),
    snapchat: createSnapchatAdapter(deps),
    telegram: createTelegramAdapter(deps),
    pinterest: createPinterestAdapter(deps),
    linkedin: createLinkedInAdapter(deps),
    bluesky: createBlueskyAdapter(deps),
    threads: createThreadsAdapter(deps),
  };
}
