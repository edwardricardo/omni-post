/**
 * @file builtInAdaptersDeps.test.ts
 * @description Pins what `createBuiltInAdapters` hands each provider factory: the dependencies the
 *   composition root passed, the same object for all ten, so no adapter falls back to a logger of
 *   its own that redacts nothing; and an empty object when the root passes none.
 * @layer infrastructure
 */
import { createLogger } from "@observability/logger";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createBuiltInAdapters } from "../src/index.js";

const received = vi.hoisted(() => new Map<string, unknown>());
const record = vi.hoisted(() => (name: string) => (deps: unknown) => {
  received.set(name, deps);
  return { name };
});

vi.mock("@providers/x", () => ({ createXAdapter: record("x") }));
vi.mock("@providers/instagram", () => ({ createInstagramAdapter: record("instagram") }));
vi.mock("@providers/facebook", () => ({ createFacebookAdapter: record("facebook") }));
vi.mock("@providers/youtube", () => ({ createYouTubeAdapter: record("youtube") }));
vi.mock("@providers/snapchat", () => ({ createSnapchatAdapter: record("snapchat") }));
vi.mock("@providers/telegram", () => ({ createTelegramAdapter: record("telegram") }));
vi.mock("@providers/pinterest", () => ({ createPinterestAdapter: record("pinterest") }));
vi.mock("@providers/linkedin", () => ({ createLinkedInAdapter: record("linkedin") }));
vi.mock("@providers/bluesky", () => ({ createBlueskyAdapter: record("bluesky") }));
vi.mock("@providers/threads", () => ({ createThreadsAdapter: record("threads") }));

const PLATFORMS = [
  "x",
  "instagram",
  "facebook",
  "youtube",
  "snapchat",
  "telegram",
  "pinterest",
  "linkedin",
  "bluesky",
  "threads",
];

describe("createBuiltInAdapters, the dependencies each factory receives", () => {
  beforeEach(() => {
    received.clear();
  });

  it("hands every factory the dependencies the composition root passed", () => {
    const deps = { logger: createLogger("built-in-adapters-test") };

    const adapters = createBuiltInAdapters(deps);

    expect([...received.keys()]).toEqual(PLATFORMS);
    for (const name of PLATFORMS) expect(received.get(name)).toBe(deps);
    expect(adapters).toEqual(Object.fromEntries(PLATFORMS.map((name) => [name, { name }])));
  });

  it("hands every factory an empty object when the composition root passes none", () => {
    createBuiltInAdapters();

    expect([...received.keys()]).toEqual(PLATFORMS);
    for (const name of PLATFORMS) expect(received.get(name)).toEqual({});
  });
});
