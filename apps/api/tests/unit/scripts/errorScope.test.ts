/**
 * @file errorScope.test.ts
 * @description Pins `scripts/testing/lib/error-scope.mjs`, the one home of the scope of the
 *   `errors/` rules: the extensions a source file may have, the named list of exclusions per rule
 *   with each entry's kind and reason, the options each rule is held to, and the glob matcher every
 *   gate reads the list with. A file under a `src` directory stays in scope whatever its name: only
 *   a test suffix, a story suffix, a declaration file or a whole excluded root takes it out, and an
 *   entry of kind "outside src" never does, whatever its glob matches. The two rules share every
 *   entry of the backend and one list of runtime classes; `errors/no-runtime-error` reaches the
 *   fronts, their stories, end-to-end suites and Storybook configuration left out.
 * @layer infrastructure
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findMonorepoRoot } from "@packages/vitest-shared";
import { describe, expect, it } from "vitest";

type ExclusionKind = "test-suffix" | "declaration" | "outside-src" | "whole-root" | "story-suffix";
interface Exclusion {
  readonly glob: string;
  readonly kind: ExclusionKind;
  readonly reason: string;
}
/** The module's surface; a literal import of an untyped `.mjs` would be an implicit any. */
type ScopeModule = {
  ERROR_SCOPE_FILES: readonly string[];
  ERROR_SCOPE_EXCLUSIONS: Readonly<Record<string, readonly Exclusion[]>>;
  ERROR_RULE_OPTIONS: Readonly<Record<string, readonly unknown[]>>;
  ERROR_PLUGIN_BUILTINS: readonly string[];
  EXCLUSION_KIND: Readonly<Record<string, ExclusionKind>>;
  matchesGlob: (file: string, glob: string) => boolean;
  isUnderSource: (file: string) => boolean;
  exclusionOf: (file: string, list: readonly Exclusion[]) => Exclusion | undefined;
  isInErrorScope: (file: string, list: readonly Exclusion[]) => boolean;
};

const REPO_ROOT = findMonorepoRoot(path.dirname(fileURLToPath(import.meta.url)));
const SCOPE_MODULE = path.join(REPO_ROOT, "scripts/testing/lib/error-scope.mjs");
const {
  ERROR_SCOPE_FILES,
  ERROR_SCOPE_EXCLUSIONS,
  ERROR_RULE_OPTIONS,
  ERROR_PLUGIN_BUILTINS,
  EXCLUSION_KIND,
  matchesGlob,
  isUnderSource,
  exclusionOf,
  isInErrorScope,
} = (await import(SCOPE_MODULE)) as ScopeModule;

const RULE = "errors/no-inline-error";
const LIST = ERROR_SCOPE_EXCLUSIONS[RULE] ?? [];
const inScope = (file: string): boolean => isInErrorScope(file, LIST);
const RUNTIME_RULE = "errors/no-runtime-error";
const RUNTIME_LIST = ERROR_SCOPE_EXCLUSIONS[RUNTIME_RULE] ?? [];
const inRuntimeScope = (file: string): boolean => isInErrorScope(file, RUNTIME_LIST);
const RUNTIME_CLASSES = [
  "Error",
  "TypeError",
  "RangeError",
  "SyntaxError",
  "ReferenceError",
  "EvalError",
  "URIError",
  "AggregateError",
];

describe("the files of the scope", () => {
  it("names the four TypeScript extensions, so no source file leaves the scope by its extension", () => {
    expect(ERROR_SCOPE_FILES).toEqual(["**/*.ts", "**/*.tsx", "**/*.mts", "**/*.cts"]);
  });

  it("holds a source file of each extension and no JavaScript file", () => {
    expect(inScope("apps/api/src/admin/adminRoutes.ts")).toBe(true);
    expect(inScope("packages/core/auth/src/view.tsx")).toBe(true);
    expect(inScope("apps/api/src/cli/run.mts")).toBe(true);
    expect(inScope("packages/shared/src/legacy.cts")).toBe(true);
    expect(inScope("apps/api/src/legacy.js")).toBe(false);
    expect(inScope("apps/api/src/legacy.mjs")).toBe(false);
  });
});

describe("a file under a src directory", () => {
  it("stays in scope with a generated name: the one such file the tree holds", () => {
    expect(inScope("apps/api/src/security/nameDigest/unicodeData.generated.ts")).toBe(true);
  });

  it("stays in scope with a configuration name under an application's source tree", () => {
    expect(inScope("apps/api/src/analytics/weights.config.ts")).toBe(true);
  });

  it("stays in scope inside a tests directory, at any depth of a package", () => {
    expect(inScope("apps/api/src/tests/helper.ts")).toBe(true);
    expect(inScope("packages/shared/src/tests/helper.ts")).toBe(true);
    expect(inScope("packages/core/auth/src/tests/helper.ts")).toBe(true);
  });

  it("stays in scope under a name an outside-src entry matches, while the same name beside the source tree is excluded", () => {
    expect(inScope("packages/shared/src/vitest.config.ts")).toBe(true);
    expect(inScope("apps/api/src/scripts/seed.ts")).toBe(true);
    expect(inScope("packages/core/auth/vitest.config.ts")).toBe(false);
    expect(inScope("apps/api/scripts/dump-openapi-spec.ts")).toBe(false);
  });

  it("leaves the scope by a test suffix of any of the four extensions", () => {
    expect(inScope("apps/api/src/admin/adminRoutes.test.ts")).toBe(false);
    expect(inScope("packages/core/auth/src/view.spec.tsx")).toBe(false);
    expect(inScope("apps/api/src/cli/run.test.mts")).toBe(false);
    expect(inScope("packages/shared/src/legacy.spec.cts")).toBe(false);
  });

  it("leaves the scope as a declaration file of any of the three declaration extensions", () => {
    expect(inScope("apps/api/src/types/fastify.d.ts")).toBe(false);
    expect(inScope("apps/api/src/types/module.d.mts")).toBe(false);
    expect(inScope("apps/api/src/types/module.d.cts")).toBe(false);
  });

  it("leaves the scope when its whole root is excluded", () => {
    expect(inScope("packages/ui/src/components/Button.tsx")).toBe(false);
    expect(inScope("packages/observability/browser-logger/src/index.ts")).toBe(false);
  });
});

describe("an entry of kind outside src", () => {
  it("never excludes a file under a src directory, whatever its glob matches", () => {
    const list: readonly Exclusion[] = [
      { glob: "packages/**", kind: "outside-src", reason: "a glob wider than its kind allows" },
    ];

    expect(exclusionOf("packages/shared/src/index.ts", list)).toBeUndefined();
    expect(isInErrorScope("packages/shared/src/index.ts", list)).toBe(true);
    expect(exclusionOf("packages/shared/vitest.config.ts", list)).toEqual(list[0]);
    expect(isInErrorScope("packages/shared/vitest.config.ts", list)).toBe(false);
  });

  it("reads a src directory at any depth, and never a file merely named src", () => {
    expect(isUnderSource("apps/api/src/index.ts")).toBe(true);
    expect(isUnderSource("packages/core/auth/src/a/b.ts")).toBe(true);
    expect(isUnderSource("apps/api/scripts/src.ts")).toBe(false);
    expect(isUnderSource("apps/api/srcs/index.ts")).toBe(false);
  });
});

describe("the list of errors/no-inline-error", () => {
  it("is one of the two rules' lists, each frozen, with frozen entries of a known kind and a reason", () => {
    expect(Object.keys(ERROR_SCOPE_EXCLUSIONS)).toEqual([RULE, RUNTIME_RULE]);
    expect(Object.isFrozen(ERROR_SCOPE_EXCLUSIONS)).toBe(true);
    const kinds = new Set(Object.values(EXCLUSION_KIND));
    for (const list of [LIST, RUNTIME_LIST]) {
      expect(Object.isFrozen(list)).toBe(true);
      for (const entry of list) {
        expect(Object.isFrozen(entry)).toBe(true);
        expect(kinds.has(entry.kind)).toBe(true);
        expect(entry.reason.length).toBeGreaterThan(10);
      }
    }
  });

  it("excludes no file for being generated and no e2e directory by its name", () => {
    const globs = LIST.map((entry) => entry.glob);

    expect(globs.filter((glob) => glob.includes("generated"))).toEqual([]);
    expect(globs.filter((glob) => glob.includes("e2e"))).toEqual([]);
  });

  it("excludes the test code, the tooling and the fronts beside the source trees", () => {
    expect(inScope("apps/api/tests/unit/x.ts")).toBe(false);
    expect(inScope("packages/core/auth/tests/unit/x.ts")).toBe(false);
    expect(inScope("packages/providers/x/tests/x.ts")).toBe(false);
    expect(inScope("eslint.config.ts")).toBe(false);
    expect(inScope("apps/workers/vitest.config.ts")).toBe(false);
    expect(inScope("packages/adapters/cache-redis/vitest.config.ts")).toBe(false);
    expect(inScope("security/tests/headers.ts")).toBe(false);
    expect(inScope("apps/client/app/page.tsx")).toBe(false);
    expect(inScope("apps/admin/.storybook/main.ts")).toBe(false);
  });
});

describe("the options of errors/no-inline-error", () => {
  it("write out every option, the one file that writes the error body included, and are frozen", () => {
    expect(Object.keys(ERROR_RULE_OPTIONS)).toEqual([RULE, RUNTIME_RULE]);
    expect(ERROR_RULE_OPTIONS[RULE]).toEqual([
      {
        runtimeErrors: [
          "Error",
          "TypeError",
          "RangeError",
          "SyntaxError",
          "ReferenceError",
          "EvalError",
          "URIError",
          "AggregateError",
        ],
        baseClasses: ["DomainError", "UseCaseError", "RegisteredError"],
        replyHelpers: [
          "sendError",
          "handleUnexpectedError",
          "handleOAuthError",
          "sendValidationError",
          "sendMfaLoginError",
          "sendMappedError",
        ],
        bodyWriter: "apps/api/src/lib/errors/sendProblem.ts",
      },
    ]);
    const [options] = ERROR_RULE_OPTIONS[RULE] ?? [];
    expect(Object.isFrozen(ERROR_RULE_OPTIONS[RULE])).toBe(true);
    expect(Object.isFrozen(options)).toBe(true);
    for (const value of Object.values(options ?? {})) expect(Object.isFrozen(value)).toBe(true);
  });
});

describe("the list of errors/no-runtime-error", () => {
  const FRONT_ROOTS = [
    "apps/admin/**",
    "apps/client/**",
    "packages/ui/**",
    "packages/api-errors/**",
    "packages/i18n/**",
    "packages/query-client/**",
    "packages/observability/browser-logger/**",
  ];

  it("holds every entry of errors/no-inline-error but the fronts, the same entries in the same order", () => {
    const shared = LIST.filter((entry) => RUNTIME_LIST.includes(entry));

    expect(shared.map((entry) => entry.glob)).toEqual(
      LIST.map((entry) => entry.glob).filter((glob) => !FRONT_ROOTS.includes(glob))
    );
    expect(RUNTIME_LIST.filter((entry) => !LIST.includes(entry))).toEqual([
      expect.objectContaining({
        glob: "apps/admin/**/*.stories.{ts,tsx,mts,cts}",
        kind: "story-suffix",
      }),
      expect.objectContaining({
        glob: "apps/client/**/*.stories.{ts,tsx,mts,cts}",
        kind: "story-suffix",
      }),
      expect.objectContaining({
        glob: "packages/ui/**/*.stories.{ts,tsx,mts,cts}",
        kind: "story-suffix",
      }),
      expect.objectContaining({ glob: "apps/*/e2e/**", kind: "outside-src" }),
      expect.objectContaining({ glob: "apps/*/.storybook/**", kind: "outside-src" }),
    ]);
  });

  it("reaches the backend exactly where errors/no-inline-error does", () => {
    const backend = [
      "apps/api/src/admin/adminRoutes.ts",
      "apps/workers/src/index.ts",
      "packages/core/auth/src/view.tsx",
      "infra/prisma/seed.ts",
      "apps/api/src/admin/adminRoutes.test.ts",
      "apps/api/src/types/fastify.d.ts",
      "apps/api/tests/unit/x.ts",
      "apps/api/scripts/dump-openapi-spec.ts",
      "eslint.config.ts",
      "packages/eslint-plugin-errors/src/index.ts",
    ];

    expect(backend.map(inRuntimeScope)).toEqual(backend.map(inScope));
    expect(backend.map(inRuntimeScope)).toEqual([
      true,
      true,
      true,
      true,
      false,
      false,
      false,
      false,
      false,
      false,
    ]);
  });

  it("leaves out a TypeScript script of the root scripts directory, in both rules' scopes", () => {
    expect(inScope("scripts/testing/x.ts")).toBe(false);
    expect(inRuntimeScope("scripts/testing/x.ts")).toBe(false);
    expect(exclusionOf("scripts/x.ts", LIST)?.glob).toBe("scripts/**");
    expect(exclusionOf("scripts/x.ts", RUNTIME_LIST)?.glob).toBe("scripts/**");
  });

  it("reaches the source of every front, its configuration beside the source tree included", () => {
    expect(inRuntimeScope("apps/client/app/page.tsx")).toBe(true);
    expect(inRuntimeScope("apps/admin/app/[locale]/error.tsx")).toBe(true);
    expect(inRuntimeScope("apps/admin/proxy.ts")).toBe(true);
    expect(inRuntimeScope("apps/admin/playwright.config.ts")).toBe(true);
    expect(inRuntimeScope("packages/ui/src/components/button.tsx")).toBe(true);
    expect(inRuntimeScope("packages/api-errors/src/index.ts")).toBe(true);
    expect(inRuntimeScope("packages/observability/browser-logger/src/index.ts")).toBe(true);
  });

  it("leaves out the fronts' tests, stories, end-to-end suites and Storybook configuration", () => {
    expect(inRuntimeScope("apps/client/components/Button.test.tsx")).toBe(false);
    expect(inRuntimeScope("apps/client/tests/mocks/server.ts")).toBe(false);
    expect(inRuntimeScope("packages/ui/src/components/button.stories.tsx")).toBe(false);
    expect(inRuntimeScope("apps/client/stories/foundation/Colors.stories.tsx")).toBe(false);
    expect(inRuntimeScope("apps/admin/e2e/first-administrator/helpers.ts")).toBe(false);
    expect(inRuntimeScope("apps/admin/.storybook/main.ts")).toBe(false);
    expect(inRuntimeScope("apps/client/vitest.stories.config.ts")).toBe(false);
  });

  it("takes a story out by its suffix, never a directory named stories", () => {
    expect(inRuntimeScope("apps/client/components/instagram/stories/StoryPreview.tsx")).toBe(true);
    expect(inRuntimeScope("apps/client/app/[locale]/dashboard/instagram/stories/page.tsx")).toBe(
      true
    );
    expect(exclusionOf("packages/ui/src/components/badge.stories.tsx", RUNTIME_LIST)?.kind).toBe(
      "story-suffix"
    );
  });

  it("keeps a backend file named like a story in scope: stories leave it only in the fronts that hold them", () => {
    expect(inRuntimeScope("apps/api/src/zz.stories.ts")).toBe(true);
    expect(inRuntimeScope("packages/core/auth/src/view.stories.tsx")).toBe(true);
    expect(inRuntimeScope("apps/workers/src/jobs/publish.stories.ts")).toBe(true);
    expect(inRuntimeScope("apps/admin/components/ui/Badge.stories.tsx")).toBe(false);
  });

  it("reads test support that carries no test suffix, whatever its directory is named", () => {
    expect(inRuntimeScope("apps/admin/playwright.config.ts")).toBe(true);
    expect(inRuntimeScope("apps/client/lib/api/__tests__/setup.ts")).toBe(true);
    expect(inRuntimeScope("packages/ui/src/storybook/index.tsx")).toBe(true);
  });
});

describe("the options of errors/no-runtime-error", () => {
  it("hold the runtime's own classes, the very list errors/no-inline-error holds, frozen", () => {
    const [runtime] = ERROR_RULE_OPTIONS[RUNTIME_RULE] ?? [];
    const [inline] = ERROR_RULE_OPTIONS[RULE] ?? [];

    expect(ERROR_RULE_OPTIONS[RUNTIME_RULE]).toEqual([{ runtimeErrors: RUNTIME_CLASSES }]);
    expect((runtime as { runtimeErrors?: unknown } | undefined)?.runtimeErrors).toBe(
      (inline as { runtimeErrors?: unknown } | undefined)?.runtimeErrors
    );
    expect(Object.isFrozen(ERROR_RULE_OPTIONS[RUNTIME_RULE])).toBe(true);
    expect(Object.isFrozen(runtime)).toBe(true);
    expect(
      Object.isFrozen((runtime as { runtimeErrors?: unknown } | undefined)?.runtimeErrors)
    ).toBe(true);
  });
});

describe("an entry of kind story suffix", () => {
  it("excludes a story under a src directory, as a test suffix does, and nothing else", () => {
    const list: readonly Exclusion[] = [
      { glob: "**/*.stories.{ts,tsx,mts,cts}", kind: "story-suffix", reason: "Component stories" },
    ];

    expect(exclusionOf("packages/ui/src/components/card.stories.tsx", list)).toEqual(list[0]);
    expect(isInErrorScope("packages/ui/src/components/card.tsx", list)).toBe(true);
    expect(isInErrorScope("apps/client/vitest.stories.config.ts", list)).toBe(true);
    expect(EXCLUSION_KIND["STORY_SUFFIX"]).toBe("story-suffix");
  });
});

describe("the built-ins the rule package may import", () => {
  it("are node:path alone, by its exact specifier, frozen", () => {
    expect(ERROR_PLUGIN_BUILTINS).toEqual(["node:path"]);
    expect(Object.isFrozen(ERROR_PLUGIN_BUILTINS)).toBe(true);
  });
});

describe("the glob matcher", () => {
  it("reads a globstar as zero or more segments, dot segments included", () => {
    expect(matchesGlob("x.d.ts", "**/*.d.ts")).toBe(true);
    expect(matchesGlob("a/.hidden/b/x.d.ts", "**/*.d.ts")).toBe(true);
    expect(matchesGlob("packages/vitest.config.ts", "packages/**/vitest*.config.ts")).toBe(true);
    expect(
      matchesGlob("packages/a/b/vitest.stories.config.ts", "packages/**/vitest*.config.ts")
    ).toBe(true);
    expect(matchesGlob("apps/admin/.storybook/main.ts", "apps/admin/**")).toBe(true);
  });

  it("reads a star as one segment and a brace as its alternatives", () => {
    expect(matchesGlob("apps/api/tests/x.ts", "apps/*/tests/**")).toBe(true);
    expect(matchesGlob("apps/api/src/tests/x.ts", "apps/*/tests/**")).toBe(false);
    expect(matchesGlob("a/b.test.tsx", "**/*.test.{ts,tsx,mts,cts}")).toBe(true);
    expect(matchesGlob("a/b.test.js", "**/*.test.{ts,tsx,mts,cts}")).toBe(false);
    expect(matchesGlob("a/b.test.tsx.bak", "**/*.test.{ts,tsx,mts,cts}")).toBe(false);
  });

  it("refuses a glob in a syntax it does not read, rather than matching it as text", () => {
    expect(() => matchesGlob("a/b.ts", "a/[b].ts")).toThrow(/does not read/);
    expect(() => matchesGlob("a/b.ts", "packages/*/!(src)/**")).toThrow(/does not read/);
    expect(() => matchesGlob("a/b.ts", "a/?.ts")).toThrow(/does not read/);
    expect(() => matchesGlob("a/b.ts", "{a,b/c}/x.ts")).toThrow(/does not read/);
  });
});
