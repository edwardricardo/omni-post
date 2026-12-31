// ESLint v9 flat config for the monorepo (TypeScript, with defineConfig).
import { defineConfig } from "eslint/config";
import js from "@eslint/js";
import tsParser from "@typescript-eslint/parser";
import tsPlugin from "@typescript-eslint/eslint-plugin";
import reactHooksPlugin from "eslint-plugin-react-hooks";
import jsxA11yPlugin from "eslint-plugin-jsx-a11y";
import vitestPlugin from "@vitest/eslint-plugin";
import prettierConfig from "eslint-config-prettier";
import testingPlugin from "@packages/eslint-plugin-testing";
import errorsPlugin from "@packages/eslint-plugin-errors";
import {
  ERROR_RULE_OPTIONS,
  ERROR_SCOPE_EXCLUSIONS,
  ERROR_SCOPE_FILES,
} from "./scripts/testing/lib/error-scope.mjs";

// Files a test runner collects, or loads as test code beside them.
const testFiles = [
  "**/*.test.ts",
  "**/*.test.tsx",
  "**/*.spec.ts",
  "**/*.spec.tsx",
  "**/tests/**/*.ts",
  "**/tests/**/*.tsx",
];

// Paths that benefit from type-aware linting (no-floating-promises).
// Scoped narrowly to keep memory usage bounded — full-monorepo projectService OOMs.
// Backend core layers only: fire-and-forget in workers/services/webhooks is intentional,
// documented as pending review in the post-remediation backlog, removed from the repository on
// 2026-05-10; its last version:
// https://github.com/edwardricardo/omni-post/blob/4730470a6c65ebed1b549fc31ed233a96f28e255/docs/audits/POST_REMEDIATION_BACKLOG.md
const typeAwareBackendPaths = [
  "apps/api/src/domain/**/*.ts",
  "apps/api/src/application/**/*.ts",
  "apps/api/src/infrastructure/**/*.ts",
];

// The servers' code: every package but the ones named here, so a new one is read from its first file.
const serverPaths = [
  "apps/{api,workers}/{src,scripts}/**/*.ts",
  "infra/**/*.ts",
  "packages/*/src/**/*.ts",
  "packages/*/*/src/**/*.ts",
];

// The guard itself, and the packages that run in a browser, where the user's own machine asks.
const notServerPaths = [
  "packages/egress/**",
  "packages/{query-client,ui}/**",
  "packages/observability/{browser-logger,sentry-next}/**",
];

const EGRESS_MESSAGE =
  "An outgoing request of a server goes through guardedFetch of @packages/egress, which reaches the public internet alone, so an address someone gave cannot name a machine of our own network.";

const EGRESS_GLOBALS = ["fetch", "WebSocket", "EventSource"].map((name) => ({
  name,
  message: EGRESS_MESSAGE,
}));

const REQUEST_IDENTITY =
  "/^(accountId|organizationId|tenantId|userId|actorId|author|authorId|editorId|submitterId|reviewerId|approverId|requesterId|requestedBy|createdBy|createdById|updatedBy|updatedById|completedBy|completedById|cancelledBy|cancelledById|resolvedBy|resolvedById|submittedBy|approvedBy|rejectedBy|deletedBy|invitedBy|invitedById|assignedBy|assignedById|performedBy|senderId|callerId)$/";

const REQUEST_IDENTITY_MESSAGE =
  "Who acts and for which Organization come from the session (request.customerUser or request.adminUser), never from a field of the request.";

/**
 * `retry` as an option of a test or a suite: an argument of a call that starts at `it`, `test`,
 * `describe` or `suite`, directly or through its modifiers and tables (`it.only`,
 * `describe.concurrent.each(rows)`); and as a key of a Vitest configuration's `test` block, a
 * project's included.
 */
const TEST_NAMES = "/^(it|test|describe|suite)$/";
const TEST_CALLS = [
  "callee.name",
  "callee.object.name",
  "callee.object.object.name",
  "callee.callee.object.name",
  "callee.callee.object.object.name",
  "callee.callee.object.object.object.name",
  "callee.tag.object.name",
  "callee.tag.object.object.name",
];
const RETRY_KEY = ":matches([key.name='retry'], [key.value='retry'])";
const RETRY_MESSAGE =
  "A retried test passes when it fails once: find what makes it unsteady and repair it, with no `retry`.";
const TEST_RETRIES = TEST_CALLS.map((called) => ({
  selector: `CallExpression[${called}=${TEST_NAMES}] > ObjectExpression.arguments > Property${RETRY_KEY}`,
  message: RETRY_MESSAGE,
}));
const CONFIG_RETRY = {
  selector: `Property[key.name='test'] > ObjectExpression > Property${RETRY_KEY}`,
  message: RETRY_MESSAGE,
};

export default defineConfig([
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "**/build/**",
      "**/.next/**",
      "**/coverage/**",
      "pnpm-lock.yaml",
      "**/*.d.ts",
      "designDocs/**/*",
      "**/*.{png,jpg,jpeg,gif,svg}",
      "**/storybook-static/**",
      // The copy of the tree a mutation run works on; one a signal ends leaves it behind.
      ".stryker-tmp/**",
      // Prisma generated files
      "infra/prisma/src/**/*.js",
      "infra/prisma/generated/**",
      // `.gitignore` excludes `.config/` wholesale: it holds per-developer editor
      // and agent tooling, not repository code. ESLint keeps its own ignore list
      // and does not read `.gitignore`, so without this entry it lints files the
      // repository does not own — `pnpm lint` then reports errors nobody can fix
      // by changing this repository, and CI stays green only because a fresh
      // checkout happens to have nothing there. A gate that goes red on files
      // outside its own scope is a gate people learn to ignore.
      //
      // Entries here and in `.gitignore` are two lists that can drift. Wiring
      // `includeIgnoreFile` from `@eslint/compat` would collapse them into one,
      // and it is deliberately NOT done: that package is not a dependency of this
      // repository, and adopting `.gitignore` wholesale would also silence
      // `**/__snapshots__/` and `**/reports/mutation/` — a wider behaviour change
      // than the problem being solved.
      ".config/**",
    ],
  },
  js.configs.recommended,
  {
    // A TypeScript module under scripts/ that Node loads itself is `.mts`: the root manifest names no
    // module type, and Node warns on a `.ts` file it has to guess.
    files: ["**/*.ts", "**/*.tsx", "scripts/**/*.mts"],
    languageOptions: {
      parser: tsParser,
      ecmaVersion: 2022,
      sourceType: "module",
      globals: {
        // Node globals
        process: "readonly",
        console: "readonly",
        Buffer: "readonly",
        // Browser/fetch globals
        fetch: "readonly",
        RequestInit: "readonly",
        URLSearchParams: "readonly",
        // React type global used in TSX types
        React: "readonly",
      },
    },
    plugins: { "@typescript-eslint": tsPlugin },
    rules: {
      // Disable base rule in TS files; use TS-aware rule instead
      "no-unused-vars": "off",
      // TypeScript performs undefined checks; avoid false positives with JSX/types
      "no-undef": "off",
      // Fix case declarations by requiring block statements
      "no-case-declarations": "error",
      // Fix redeclaration issues
      "no-redeclare": "error",
      // Fix unnecessary escapes
      "no-useless-escape": "error",
      "@typescript-eslint/no-unused-vars": [
        "warn",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
          ignoreRestSiblings: true,
        },
      ],
      // Production code must use @observability/logger (Pino) for all log levels.
      // Overrides below allow console.* in CLI tooling, Storybook, seeds, and tests.
      "no-console": "error",
      // Default off; enforced as error only in backend core layers via override below.
      "@typescript-eslint/no-explicit-any": "off",
    },
  },
  // React/Next.js specific configuration
  {
    files: ["**/*.tsx"],
    languageOptions: {
      parser: tsParser,
      ecmaVersion: 2022,
      sourceType: "module",
      parserOptions: {
        ecmaFeatures: {
          jsx: true,
        },
      },
      globals: {
        React: "readonly",
        JSX: "readonly",
      },
    },
    plugins: {
      "@typescript-eslint": tsPlugin,
      "react-hooks": reactHooksPlugin,
      "jsx-a11y": jsxA11yPlugin,
    },
    rules: {
      // TypeScript rules
      "no-unused-vars": "off",
      "no-undef": "off",
      "no-case-declarations": "error",
      "no-redeclare": "error",
      "no-useless-escape": "error",
      "@typescript-eslint/no-unused-vars": [
        "warn",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
          ignoreRestSiblings: true,
        },
      ],
      // React Hooks rules
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
      // TSX components must use logger port; CLI tooling covered by override blocks below.
      "no-console": "error",
      // Default off; no core layer files are TSX.
      "@typescript-eslint/no-explicit-any": "off",
      // a11y static AST checks (jsx-a11y strict preset rules).
      ...jsxA11yPlugin.flatConfigs.strict.rules,
    },
  },
  // Declaration-style packages (ports) — allow unused names in type signatures
  {
    files: ["packages/ports/**/*.ts"],
    rules: {
      "no-unused-vars": "off",
      "@typescript-eslint/no-unused-vars": "off",
      "no-undef": "off",
    },
  },
  // The shared kernel runs in the portals' browser code, which has no Buffer. The architecture
  // gate (shared-root-no-node-core) sees imports only; this block covers the Node global, with
  // the same exceptions: the Node-only credentials crypto module and test files. It names .ts
  // and .tsx because `pnpm lint` reads no other TypeScript extension.
  {
    files: ["packages/shared/src/**/*.{ts,tsx}"],
    ignores: [
      "packages/shared/src/channelCredentialsCrypto.ts",
      "packages/shared/src/**/*.{test,spec}.{ts,tsx}",
    ],
    rules: {
      "no-restricted-globals": [
        "error",
        {
          name: "Buffer",
          message:
            "The portals load the shared kernel in the browser, which has no Buffer: encode with TextEncoder, or keep Node-only code in channelCredentialsCrypto.ts, served from its own subpath.",
        },
        // The kernel opens no connection either; named here because a later block that sets this
        // rule for the same files would replace the one above.
        ...EGRESS_GLOBALS,
      ],
    },
  },
  // Type-aware linting for backend: floating promises enforcement.
  // projectService is scoped to this block only to bound memory usage.
  {
    files: typeAwareBackendPaths,
    languageOptions: {
      parser: tsParser,
      ecmaVersion: 2022,
      sourceType: "module",
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: { "@typescript-eslint": tsPlugin },
    rules: {
      "@typescript-eslint/no-floating-promises": "error",
    },
  },
  // Backend core layers: zero explicit any (per project coding standards)
  {
    files: [
      "apps/api/src/domain/**/*.ts",
      "apps/api/src/application/**/*.ts",
      "apps/api/src/infrastructure/**/*.ts",
    ],
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
    },
  },
  // Logger implementation — legitimate console.* wrapper
  {
    files: ["packages/observability/browser-logger/src/console-adapter.ts"],
    rules: {
      "no-console": "off",
    },
  },
  // CLI scripts, seeds, Storybook, and tooling — console.* is the intended output
  {
    files: [
      "**/scripts/**/*.ts",
      "**/scripts/**/*.tsx",
      "**/*.stories.ts",
      "**/*.stories.tsx",
      "**/stories/**/*.ts",
      "**/stories/**/*.tsx",
      "infra/prisma/seed.ts",
      "infra/prisma/seed-*.ts",
      "infra/prisma/src/**/*.ts",
      "performance/**/*.ts",
      "security/**/*.ts",
    ],
    rules: {
      "no-console": "off",
    },
  },
  // Test files allow any (mocks) and fire-and-forget promises. console.log and the other stdout
  // writers stay errors: a test reports through its assertions, and what it prints buries the
  // runner's own report. console.warn and console.error stay legal, because they write to stderr,
  // where testing/no-stdout-in-node-test sends a node:test diagnostic. The block comes after the
  // scripts block on purpose, so a test under a scripts/ directory is held too.
  {
    files: testFiles,
    rules: {
      "no-console": ["error", { allow: ["warn", "error"] }],
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-floating-promises": "off",
    },
  },
  // The files Vitest collects. The reach engine (`pnpm --filter @packages/test-contracts reach
  // --json`) is the authority on which files that is; these globs approximate it statically. They
  // leave out the node:test tiers, which the suffix table of CODING_STANDARDS.md names
  // `*.integration.test.*` and `*.live.test.*`, the node:test suites under security/tests/, which
  // carry no tier suffix and which no runner collects, and Playwright's e2e/ code. A file the
  // engine collects under neither runner belongs outside the block too. A vitest rule read over
  // another runner's suite would judge that runner's API by Vitest's.
  {
    files: testFiles,
    ignores: ["**/*.integration.test.*", "**/*.live.test.*", "security/tests/**", "**/e2e/**"],
    plugins: { vitest: vitestPlugin },
    rules: {
      "vitest/expect-expect": [
        "error",
        { assertFunctionNames: ["expect", "expect*", "assert", "assert.*", "expectTypeOf"] },
      ],
      "vitest/no-conditional-expect": "error",
      "vitest/valid-expect": "error",
      "vitest/no-standalone-expect": "error",
      "vitest/no-identical-title": "error",
      "vitest/no-commented-out-tests": "error",
      "vitest/no-disabled-tests": "error",
      "vitest/no-focused-tests": "error",
    },
  },
  // A test block must be able to fail. The classifier of @packages/eslint-plugin-testing names
  // the blocks that cannot, in vitest and node:test alike: no assertion runs in it, its every
  // assertion is true by construction, its every assertion only checks that a value exists, or
  // nothing it runs reaches code outside its own file. The blocks the tree held when these rules landed are listed in
  // eslint-suppressions.json, which may only shrink: the pull request that deletes one prunes its
  // entry (`eslint . --prune-suppressions`); an entry left behind fails lint while its file is still
  // linted, and a deleted file's entries stay unreported until the prune runs.
  {
    files: testFiles,
    plugins: { testing: testingPlugin },
    rules: {
      "testing/no-empty-test": "error",
      "testing/no-existence-only-test": "error",
      "testing/no-tautological-assertion": "error",
    },
  },
  // A test that fails now and then is a failing test, and a retry hides it: no test, suite or Vitest
  // configuration names `retry`. The rule reads an options object written in the call or in the
  // configuration; one built elsewhere and passed by name, and a `--retry` on a command line, are out
  // of its sight. The portals' tests and the first administrator's journey carry other restricted
  // syntax of their own, which a later block of the same rule would replace, so each of those blocks
  // repeats these selectors. noRetryLint.test.ts holds each form.
  {
    files: testFiles,
    rules: { "no-restricted-syntax": ["error", ...TEST_RETRIES] },
  },
  {
    files: ["**/vitest*.config.*", "packages/vitest-shared/src/**/*.ts"],
    rules: { "no-restricted-syntax": ["error", CONFIG_RETRY] },
  },
  // The files of run-tests-gate are what the suite of the node:test runner feeds it, and no runner
  // collects them: their blocks reach nothing because the runner is what they are for.
  {
    files: testFiles,
    ignores: ["apps/api/tests/fixtures/run-tests-gate/**"],
    plugins: { testing: testingPlugin },
    rules: {
      "testing/no-unreached-test": "error",
    },
  },
  // Test code may unref only the handles it creates: a vitest fork also holds the IPC channel to
  // the pool, and a fork whose channel was unref'd exits with zero failing assertions. The glob
  // reaches past the test files because the defect this rule holds lived in a helper module.
  {
    files: [...testFiles, "**/__tests__/**", "**/test-utils/**", "packages/vitest-shared/src/**"],
    plugins: { testing: testingPlugin },
    rules: { "testing/no-unowned-handle-unref": "error" },
  },
  // Code that runs in a node:test child process writes nothing to stdout: stdout is the runner's
  // message channel, and text written right after a frame is read as the next frame's length,
  // which fails a file whose tests passed whenever the text's third byte is non-ASCII, a property
  // of the text at run time. Everything under apps/api/tests outside unit/ and eval/ is
  // node:test's: the integration and live tiers apps/api/scripts/run-tests.sh collects, and the
  // helpers they import. unit/ and eval/ are Vitest's.
  {
    files: ["apps/api/tests/**/*.ts"],
    ignores: ["apps/api/tests/unit/**", "apps/api/tests/eval/**"],
    plugins: { testing: testingPlugin },
    rules: { "testing/no-stdout-in-node-test": "error" },
  },
  // A test waits on the observable result of the work it started, never on a fixed time: a fixed
  // wait falls short on a loaded runner and spends its whole delay on an idle one. A wait no
  // result can replace carries a `fixed-wait: <kind> — <why>` comment on the line above. The
  // Playwright specs under e2e/ stay out until a required check runs them: no run could verify a
  // fix there.
  {
    files: [...testFiles, "**/__tests__/**"],
    ignores: ["**/e2e/**"],
    plugins: { testing: testingPlugin },
    rules: { "testing/no-fixed-time-wait": "error" },
  },
  // A unit test starts no process: the child's start-up cost lands inside the runner's time budget
  // and its result depends on what the machine has installed. The block reads the files Vitest
  // collects, so the other tiers' suffixes, Playwright's e2e/ and node:test's part of
  // apps/api/tests stay out. Three places may spawn: tests/unit/scripts/, where a test of a script
  // that runs git, node or pnpm lives; the reach engine's suites, whose collectors spawn by
  // design; and the runner's behaviour suite, which runs the runner itself.
  {
    files: [...testFiles, "**/__tests__/**"],
    ignores: [
      "**/*.integration.test.*",
      "**/*.live.test.*",
      "**/*.spec.*",
      "**/e2e/**",
      "apps/api/tests/**",
      "!apps/api/tests/unit/**",
      "!apps/api/tests/eval/**",
      "apps/api/tests/unit/scripts/**",
      "packages/test-contracts/tests/**",
      "apps/api/tests/unit/saga/runTestsGate.behavior.test.ts",
    ],
    plugins: { testing: testingPlugin },
    rules: { "testing/no-child-process-in-unit": "error" },
  },
  // An error the code raises or answers takes its code and its text from the error registry
  // (ADR-0047): errors/no-inline-error reports one written in place. Its scope and its options
  // have one home, scripts/testing/lib/error-scope.mjs, and the block is built from it: every file
  // of the four TypeScript extensions but the rule's named list. The sites gate
  // (scripts/testing/error-sites-gate.mjs) holds ESLint's resolved configuration of every tracked
  // file to that list and those options, so this block cannot narrow what the list says. The sites
  // the tree held when the rule was turned on are listed in eslint-suppressions.json, which may
  // only shrink, as the test-block rules' entries do.
  {
    files: [...ERROR_SCOPE_FILES],
    ignores: ERROR_SCOPE_EXCLUSIONS["errors/no-inline-error"].map((entry) => entry.glob),
    plugins: { errors: errorsPlugin },
    rules: {
      "errors/no-inline-error": ["error", ...ERROR_RULE_OPTIONS["errors/no-inline-error"]],
    },
  },
  // A failure carries a registered code, so a runtime error class is not constructed in place
  // (ADR-0049): errors/no-runtime-error reports `new Error(…)`, `Error(…)` and the other runtime
  // classes. Its block is built the same way from its own named list, which reaches the fronts and
  // leaves out their stories, end-to-end suites and Storybook configuration. The sites the tree held
  // when the rule was turned on are listed in eslint-suppressions.json, which may only shrink.
  {
    files: [...ERROR_SCOPE_FILES],
    ignores: ERROR_SCOPE_EXCLUSIONS["errors/no-runtime-error"].map((entry) => entry.glob),
    plugins: { errors: errorsPlugin },
    rules: {
      "errors/no-runtime-error": ["error", ...ERROR_RULE_OPTIONS["errors/no-runtime-error"]],
    },
  },
  // A class the installed Tailwind does not know compiles to nothing and fails no build, so
  // `bg-black bg-opacity-50` paints an opaque black where a translucent backdrop was written. The
  // names are the ones the upgrade guide of Tailwind 4 lists under "Removed deprecated utilities"
  // (https://tailwindcss.com/docs/upgrade-guide). The rule reads the strings and the templates of
  // every TypeScript file whose classes reach a portal's stylesheet, and leaves `flex-grow` and
  // `flex-shrink` alone as object keys, where they are CSS properties. It reads no stylesheet: there
  // `@apply` of an opacity utility fails the build, and the other names still compile to what they
  // always painted.
  {
    files: ["apps/admin/**/*.{ts,tsx}", "apps/client/**/*.{ts,tsx}", "packages/ui/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...[
          "Literal[value=PATTERN]:not(Property > .key[value=/^flex-(grow|shrink)$/])",
          "TemplateElement[value.raw=PATTERN]",
        ].map((selector) => ({
          selector: selector.replace(
            "PATTERN",
            () =>
              String.raw`/(^|[\s:!])((bg|text|border|divide|ring|placeholder)-opacity-|flex-(shrink|grow)(-|!|\s|$)|overflow-ellipsis|decoration-(slice|clone))/`
          ),
          message:
            "Tailwind 4 removed this utility: write the opacity after the colour (bg-black/50), shrink-* and grow-*, text-ellipsis, or box-decoration-*.",
        })),
        ...TEST_RETRIES,
        CONFIG_RETRY,
      ],
    },
  },
  // Who acts and for which Organization come from the session, never from the request: a body, a
  // query or a header that names them lets a Member act as a colleague or reach another
  // Organization. The rule reads the Zod objects of the API and the direct reads of a request. It
  // leaves alone a schema of path parameters, which `requireCallerOwnsAccountParam` holds to the
  // session, and a name that says who receives (`assigneeId`, `recipientId`). A field that filters
  // what an administrator reads, or names the target of an administrator's action, carries a disable
  // with its reason. It reads names and shapes: an identity under another name, or read off a value
  // already taken from the request, is not seen. The block may leave when the schemas of the requests
  // are generated from a contract that has no identity field. requestIdentityLint.test.ts holds its red.
  {
    files: ["apps/api/src/**/*.ts"],
    ignores: testFiles,
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: `CallExpression[callee.property.name=/^(object|strictObject|looseObject|extend|safeExtend)$/] > ObjectExpression > Property[key.name=${REQUEST_IDENTITY}]:not(VariableDeclarator[id.name=/^(?!.*(Query|Body|Header)).*Param/] Property, Property[key.name='params'] Property)`,
          message: REQUEST_IDENTITY_MESSAGE,
        },
        ...["object", "object.expression"].flatMap((read) =>
          ["property.name", "property.value"].map((name) => ({
            selector: `MemberExpression[${read}.property.name=/^(body|query|headers)$/][${name}=${REQUEST_IDENTITY}]`,
            message: REQUEST_IDENTITY_MESSAGE,
          }))
        ),
        {
          selector:
            "MemberExpression[object.property.name='headers'][property.value=/^x-(account|organization|tenant|user|member|customer|actor)(-id)?$/i]",
          message: REQUEST_IDENTITY_MESSAGE,
        },
        {
          selector: `VariableDeclarator[init.property.name=/^(body|query|headers)$/] > ObjectPattern > Property[key.name=${REQUEST_IDENTITY}]`,
          message: REQUEST_IDENTITY_MESSAGE,
        },
      ],
    },
  },
  // The first administrator's journey types passwords into the portal. A Playwright page or
  // locator matcher that fails attaches an aria snapshot of the page, which holds the value of
  // every input, to the error context Playwright writes to a file; `expect.poll` over a value
  // attaches none. The names are every method of `PageAssertions` and `LocatorAssertions` in
  // Playwright's own types; no value matcher has one of them. The rule reads names: it does not
  // see a matcher called by a computed name, and it leaves value assertions alone, so one over an
  // input's value or over an aria snapshot still prints that value when it fails.
  {
    files: ["apps/admin/e2e/first-administrator/**"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "CallExpression[callee.type='MemberExpression'][callee.property.name=/^(toBeAttached|toBeChecked|toBeDisabled|toBeEditable|toBeEmpty|toBeEnabled|toBeFocused|toBeHidden|toBeInViewport|toBeVisible|toContainClass|toContainText|toHaveAccessibleDescription|toHaveAccessibleErrorMessage|toHaveAccessibleName|toHaveAttribute|toHaveCSS|toHaveClass|toHaveCount|toHaveId|toHaveJSProperty|toHaveRole|toHaveScreenshot|toHaveText|toHaveTitle|toHaveURL|toHaveValue|toHaveValues|toMatchAriaSnapshot)$/]",
          message:
            "A failed page or locator matcher writes an aria snapshot of the page, with every typed password in it, to the error context file: assert with expect.poll over a value instead.",
        },
        ...TEST_RETRIES,
      ],
    },
  },
  // Every outgoing request of the servers goes through the guarded fetch of @packages/egress, the
  // ones to a fixed host too, so there is no exception to argue: the platform's fetch and the
  // modules that open a connection of their own are refused. A type import opens nothing, and a
  // server that only listens takes createServer. It reads names: an SDK that carries a transport of
  // its own, a child process that opens a connection, a module imported at run time and an alias of
  // the global object are outside its sight, and the ADR of the guarded egress lists them. The
  // blocks may leave when the runtime itself refuses a connection to a private address.
  // guardedEgressLint.test.ts holds each way around it. The kernel's globals are in its own block.
  {
    files: serverPaths,
    ignores: [...testFiles, ...notServerPaths, "packages/shared/**"],
    rules: { "no-restricted-globals": ["error", ...EGRESS_GLOBALS] },
  },
  {
    files: serverPaths,
    ignores: [...testFiles, ...notServerPaths],
    rules: {
      "no-restricted-properties": [
        "error",
        ...["globalThis", "global"].map((object) => ({
          object,
          property: "fetch",
          message: EGRESS_MESSAGE,
        })),
      ],
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          paths: [
            ...["node:http", "http", "node:https", "https", "node:http2", "http2"].map((name) => ({
              name,
              allowImportNames: ["createServer", "createSecureServer", "STATUS_CODES"],
              allowTypeImports: true,
              message: EGRESS_MESSAGE,
            })),
            ...[
              "node:net",
              "net",
              "node:tls",
              "tls",
              "node:dgram",
              "dgram",
              "undici",
              "axios",
              "got",
              "node-fetch",
            ].map((name) => ({ name, allowTypeImports: true, message: EGRESS_MESSAGE })),
          ],
          patterns: [
            {
              group: ["undici/*", "**/egress/src/**"],
              allowTypeImports: true,
              message: EGRESS_MESSAGE,
            },
          ],
        },
      ],
    },
  },
  // Disable stylistic rules that conflict with Prettier. Must be last to override all preceding.
  prettierConfig,
  // K6 performance test files
  {
    files: ["performance/k6/**/*.js"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
      globals: {
        // K6 globals
        __ENV: "readonly",
        __VU: "readonly",
        __ITER: "readonly",
        open: "readonly",
        console: "readonly",
        // Node.js process for environment variables (used in K6 configs)
        process: "readonly",
        // Web APIs available in K6
        URLSearchParams: "readonly",
        URL: "readonly",
        TextEncoder: "readonly",
        TextDecoder: "readonly",
      },
    },
    rules: {
      "no-undef": "error",
    },
  },
  // Node.js scripts (SDK generators, etc.)
  {
    files: ["docs/sdk/generators/**/*.js"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "commonjs",
      globals: {
        // Node.js globals
        require: "readonly",
        module: "readonly",
        exports: "readonly",
        __dirname: "readonly",
        __filename: "readonly",
        process: "readonly",
        console: "readonly",
        Buffer: "readonly",
        global: "readonly",
        setTimeout: "readonly",
        setInterval: "readonly",
        clearTimeout: "readonly",
        clearInterval: "readonly",
      },
    },
    rules: {
      "no-undef": "error",
    },
  },
  // Browser-based API portal files
  {
    files: ["docs/api-portal/**/*.js"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "script",
      globals: {
        // Browser globals
        window: "readonly",
        document: "readonly",
        console: "readonly",
        alert: "readonly",
        navigator: "readonly",
        setTimeout: "readonly",
        setInterval: "readonly",
        clearTimeout: "readonly",
        clearInterval: "readonly",
        // Swagger UI globals
        SwaggerUIBundle: "readonly",
        SwaggerUIStandalonePreset: "readonly",
      },
    },
    rules: {
      "no-undef": "error",
    },
  },
  // Node.js package source files (.js) in packages/
  {
    files: ["packages/**/*.js"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
      globals: {
        // Node.js globals
        process: "readonly",
        console: "readonly",
        Buffer: "readonly",
        global: "readonly",
        setTimeout: "readonly",
        setInterval: "readonly",
        clearTimeout: "readonly",
        clearInterval: "readonly",
        URL: "readonly",
        URLSearchParams: "readonly",
      },
    },
    rules: {
      "no-undef": "error",
      "no-unused-vars": [
        "warn",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
          ignoreRestSiblings: true,
        },
      ],
    },
  },
  // Node.js ES module scripts (.mjs)
  {
    files: ["**/*.mjs"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
      globals: {
        // Node.js globals
        process: "readonly",
        console: "readonly",
        Buffer: "readonly",
        global: "readonly",
        setTimeout: "readonly",
        setInterval: "readonly",
        clearTimeout: "readonly",
        clearInterval: "readonly",
        URL: "readonly",
        URLSearchParams: "readonly",
      },
    },
    rules: {
      "no-undef": "error",
      "no-unused-vars": [
        "warn",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
          ignoreRestSiblings: true,
        },
      ],
    },
  },
]);
