# ADR-0038: Node 26 ahead of its LTS date

- **Status**: Accepted
- **Date**: 2026-10-15
- **Decision-makers**: Maintainer
- **Consulted**: —
- **Informed**: —
- **Supersedes**: —
- **Superseded by**: —
- **Amended**: 2026-10-22, §"Amendment of 2026-10-22: Node 26.12.1" (the `engines.node` floor and
  both image stages move to 26.12.1, the security release of 2026-10-21)
- **Amended**: 2026-11-14, §"Amendment of 2026-11-14: Node 26.13.1" (both image stages move to
  26.13.1, the security release of 2026-11-11; `engines.node` stays at 26.12.1)
- **Amended**: 2026-11-18, §"Amendment of 2026-11-18: the `engines.node` floor at 26.13.1" (the
  `engines.node` floor moves to 26.13.1, the release both image stages run, and `@types/node` to
  26.6.6)
- **Amended**: 2026-12-09, §"Amendment of 2026-12-09: the story runs without the DEP0205 flag" (the
  Storybook family moves to 11.0.0, which loads `.storybook/main.ts` without `module.register()` on
  Node 26, and both `test:stories` scripts drop `--disable-warning=DEP0205`)
- **Amended**: 2026-12-14, §"Amendment of 2026-12-14: Node 26.15.0" (both image stages move to
  26.15.0, the security release of 2026-12-09, and the `libc6-patched` stage leaves)
- **Amended**: 2026-12-16 (msw 3.0.10 builds no cookie store under Node, and a node run that imports
  it prints no `localStorage` warning without `--no-experimental-webstorage`, so the node test
  workers no longer carry the argument and `NODE_TEST_EXEC_ARGV` left `packages/vitest-shared`)
- **Amends**: slice `0.16` of `openspec/changes/testing-refoundation/tasks.md` ("the runtime follows
  LTS, never Current") and its dating to 2026-10-28 by tracker decisions D46 and D51 (entries of the tracker's Decisions log, removed from the tree on 2026-11-11)
- **Related**: [ADR-0017](ADR-0017-production-build-bundler.md) (the image build model);
  [ADR-0018](ADR-0018-dependency-freshness-canon.md) (the 7-day maturity buffer);
  [ADR-0036](ADR-0036-dependency-update-cadence.md) (security floors immediate, the Tuesday window);
  [ADR-0037](ADR-0037-storybook-nextjs-vite-patch-for-next-16-4.md) (the patch the four Dockerfiles
  copy); tracker decision D52 in [TESTING_REFOUNDATION.md](https://github.com/edwardricardo/omni-post/blob/a72e052577f4c74903de2e7b48487daa85658c7f/docs/development/TESTING_REFOUNDATION.md)

The runtime moves from Node 24 to Node 26 on 2026-10-15, thirteen days before Node 26 becomes Active
LTS on 2026-10-28. One change raises `.nvmrc`, the `engines.node` of all 101 manifests, the
`@types/node` pin, the CI setup and both stages of the four images. The Maintainer accepts the risk of
running a Current release for those thirteen days, and the maturity watchlist re-checks the move on
2026-10-28.

## Context

1. **The plan.** Slice `0.16` moved the runtime on Node 26's Active LTS date, 2026-10-28, under the
   rule "the runtime follows LTS, never Current". Decisions D46 and D51 kept it a dated unit outside
   Phase 0, and the watchlist's date entry `contract-0.16-node-26` was due that day.
2. **The program.** On 2026-10-14 the Maintainer started a dependency catch-up whose first rule is "Node
   first": every later unit, from the inventory recalibration to the family bumps, is measured on
   the runtime it will run on. Node 24 enters Maintenance on 2026-10-20 (`nodejs/Release`,
   `schedule.json`).
3. **Node 26 on 2026-10-15.** Current since 2026-05-05, Active LTS on 2026-10-28. 26.12.0 was
   released on 2026-10-14 and carries no security content. 26.11.1, released on 2026-10-07, is the
   latest 26.x past the 7-day buffer, and the version `actions/setup-node` installs for `"26"`: the
   `actions/node-versions` manifest, last updated 2026-10-08T03:09Z, lists it first.
4. **The tree on Node 26.** Measured against the lockfile: of the 1,071 locked packages that declare
   `engines.node`, every one admits 26.11.1 and 26.12.0 except `@img/sharp-win32-ia32@0.35.5`
   (`^20.9.0`), an optional Windows binary no Linux install fetches. The one direct dependency that
   excluded 26, opossum 9.0.0, moved to 10.0.0 in the previous change. The native addons are N-API
   (sharp, argon2, msgpackr-extract, bufferutil, utf-8-validate, the SWC, rolldown, rollup,
   lightningcss, Tailwind oxide and oxc binaries, `@parcel/watcher`), whose ABI holds across Node
   releases, so nothing is rebuilt. Prisma 7.9.1 declares `^20.19 || ^22.12 || >=24.0`, and its
   system requirements page says it "supports and tests all Active LTS and Maintenance LTS Node.js
   releases. Releases that are not in these states like Current … probably also work, but are not
   recommended for production use".
5. **Why one change.** Two facts tie every site together, and a third limits what enforces it:
   - the engines gate (`scripts/testing/engines-node-gate.mjs`) refuses a process on another major
     than `.nvmrc`, a manifest whose `engines.node` differs from the root's, and a `@types/node` pin
     on another major, so `.nvmrc`, the manifests, the pin and every Node that runs the gate (CI and
     the local battery) move together;
   - Node 26 ships no corepack: it is "no longer distributed as of Node.js v25.0.0"
     (nodejs/node#61207), so `RUN corepack enable` in the four Dockerfiles and
     `corepack enable pnpm` in `dependency-updates.yml` stop working;
   - pnpm does not enforce `engines.node` here. Measured with pnpm 12.6.0 on 2026-10-15: with
     `engineStrict` unset, as in this repository, a Node 24.15.0 process installs a workspace whose
     every project declares `>=26.11.1 <27`, exit 0 and no warning, and `pnpm install
--frozen-lockfile --offline` in this tree under 24.15.0 also exits 0; with `engineStrict` on,
     pnpm refuses the root project's range only (`ERR_PNPM_UNSUPPORTED_ENGINE`, "current:
     {"node":"24.15.0"}").

## Decision

The Maintainer, 2026-10-14 (18:0x EDT): move to Node 26 now, document the early move, and re-check the
package state on 2026-10-28.

1. **Runtime.** `.nvmrc` holds `26`; `engines.node` is `>=26.11.1 <27` in the root `package.json` and
   in the other 100 workspace manifests. Amended on 2026-10-22: `>=26.12.1 <27`
   (§"Amendment of 2026-10-22: Node 26.12.1").
2. **Types.** `@types/node` moves to the 26 line: 26.6.5, `latest`, taken inside the 7-day buffer under
   the Maintainer's 72-hour rule (it matures 2026-10-16T18:46Z), with a maturity watchlist entry.
3. **Images.** The build stage of all four Dockerfiles is
   `node:26.11.1-bookworm-slim@sha256:86f07bc9c5dce4578cf37e5a418b7bfc7f817cda25cde66e2b66e95ed86c4567`; the production stage is
   `gcr.io/distroless/nodejs26-debian13@sha256:746f728c8b61c9beb5d0350f054b4049c4cef0ae71d5b3f8f33bc57904bbc37e`, the `latest` index (v26.12.0), still run
   as `USER nonroot`. Amended on 2026-10-22: `node:26.12.1-bookworm-slim@sha256:28147155…`
   and `nodejs26-debian13@sha256:456bd22a…`, both v26.12.1 (§"Amendment of 2026-10-22: Node
   26.12.1").
4. **pnpm in the images.** Each build stage installs pnpm 12.6.0 from its immutable GitHub release,
   checked against the sha256 GitHub records for the asset of the image's architecture, downloaded
   with node's own `fetch` (`docs/deployment/base-images.md` §"pnpm in the build stage").
   `packageManager` stays the version contract.
5. **CI.** Every workflow that names a Node version names `26`; the shared
   `setup-node-pnpm-cache` action reads `.nvmrc` when its caller names none; the major-updates job of
   `dependency-updates.yml` installs pnpm with `pnpm/action-setup` before `setup-node`.
6. **The re-check.** The watchlist's date entry `contract-0.16-node-26`, due 2026-10-28, becomes
   "Re-check Node 26 move on 2026-10-28: LTS promotion, distroless digest, pins".

## Rationale

- **One runtime for the program.** Each unit after this one is certified once, on the runtime it
  ships with, instead of on Node 24 first and again after 2026-10-28.
- **The exposure is short and on the same line.** The LTS promotion is a release of the 26.x line,
  not a new major: what changes on 2026-10-28 is the support commitment, and the re-check reads it.
- **The floor is what CI installs.** 26.11.1 is the latest mature 26.x and what `setup-node`
  resolves for `"26"`, so CI, local work and the build stage run the same release, and the floor
  admits nothing older. It also carries nodejs/node#66273, released in 26.11.0: the node:test parser
  no longer crashes on child stdout that mimics a V8 frame, the class of DEF-83 in the plan.
  Since 2026-10-22 the floor is 26.12.1, the security release CI and both image stages run.
- **The release asset, not npm.** pnpm 12's npm package is a launcher whose install step places the
  same native executable from its `@pnpm/exe.<platform>` optional dependencies, so both routes run
  one binary. The release route pins it by digest in the Dockerfile; the npm route trusts the
  registry at build time with no local pin.
- **`.nvmrc` as the action's default.** Seventeen call sites of the shared action pass no version.
  Reading `.nvmrc` ties them to the file the engines gate reads, so the next major moves them
  without an edit.

## Alternatives Considered

- **Wait for the LTS date.** The original plan. Rejected by the Maintainer: every unit of the catch-up
  until 2026-10-28 would be certified on Node 24 and certified again after the move, while Node 24
  enters Maintenance on 2026-10-20.
- **Move only CI.** Rejected: production would run a major the tests never ran on, and the engines
  gate refuses a CI Node on another major than `.nvmrc`, so `.nvmrc` and the manifests would move
  anyway.
- **Move only the images.** Rejected for the mirror reason: the tests would run on a major production
  does not use.
- **`npm install -g pnpm@12.6.0` or `npm install -g corepack` in the images.** Rejected: the same
  binary or one more moving part, with no digest pinned in the tree (Rationale).
- **`engineStrict: true` in `pnpm-workspace.yaml`, so `pnpm install` refuses a Node outside the
  range.** Considered and not taken in this change. Measured with pnpm 12.6.0 (Context item 5), it
  checks only the root project's `engines.node`, and only when `engineStrict` is on. The engines gate,
  in CI and in the local battery, already refuses a process on another major than `.nvmrc`. A strict
  install would also turn any later dependency whose `engines` exclude the running Node from a
  warning into a failed install.

## Consequences

- **Every process that runs the gates needs Node 26 from this commit.** The engines gate, in CI and
  in the local battery, exits 1 on any other major. The install does not: pnpm installs this tree
  under Node 24 with exit 0 and no warning (Context item 5), so a local run on the wrong Node is
  caught by the gate, never by `pnpm install`. Local work runs under `fnm exec --using 26.11.1`
  until the fnm default moves after merge, every live worktree reinstalls, and a branch on the Node
  24 base stays on 24 until it is rebased.
- **Operators** need Node 26 and pnpm 12.6.0 wherever they run `pnpm` (migrations, the app role):
  a new Infrastructure row in `docs/deployment/DEPLOYMENT_CHECKLIST.md`.
- **Build and runtime differ by one minor**: 26.11.1 builds, 26.12.0 runs. The distroless repository
  has no version tags, and the N-API addons do not depend on the minor. That held until 2026-10-22,
  when both stages moved to 26.12.1 (§"Amendment of 2026-10-22: Node 26.12.1").
- **Production runs a release Prisma does not test** until 2026-10-28. The re-check reads Prisma's
  statement again. Every install under Node 26 prints Prisma's preinstall notice, "Prisma only
  supports Node.js versions 20.19+, 22.12+, 24.0+. Please use a supported Node.js version.", and
  continues: `prisma generate` runs after it (measured on 2026-10-15, exit 0).
- **`setup-node` follows the 26 line.** When the `actions/node-versions` manifest lists 26.12.0, CI
  moves to it inside the major; the floor stays 26.11.1 until a change raises it. The amendment of
  2026-10-22 raised it to 26.12.1, the release CI had installed since 2026-10-21.
- **Two watchlist reviews** for `@types/node` 26.6.5: 2026-10-16, at its maturity, and 2026-10-23, entered by the follow-up commit once this change has its sha and PR number, the convention of every entry in that file.
- **The build stage is pinned by digest**, so Dependabot now tracks both `FROM` lines of each
  Dockerfile.
- **Node 26 printed two kinds of warning**, neither a failure. The battery holds zero warnings, so
  this change fixes them at their source instead of deferring them:
  - Node 26 defines an experimental `localStorage` global that prints an `ExperimentalWarning` when
    it is read without `--localstorage-file`. The reader is msw 2.15.0, not vitest: its cookie-store
    module (`lib/core/utils/cookieStore.mjs`) builds a `CookieStore` when it loads, and the
    constructor reads `typeof localStorage`, so every node-environment worker that imports msw
    printed it, 8 lines per run of the `apps/api` suite and 1 in `@providers/telegram` (traced with
    a preload that prints the stack of the first read). No server code here uses Web Storage, so
    `NODE_TEST_EXEC_ARGV` (`--no-experimental-webstorage`) in `packages/vitest-shared` turns the
    feature off in those workers: `defineWorkspaceVitestConfig` writes it into `test.execArgv` for
    the node environment only, and the `apps/api` and `apps/workers` configs, which do not go
    through the factory, spread it. A DOM environment keeps the DOM's `localStorage`. Production
    reads nothing: the built API served requests for 30 seconds under that preload with no read,
    and the four images, run against the test services, printed no warning. msw 3.0.3 builds no
    cookie store under Node, so the argument can go with the msw 3 move;
  - `@tailwindcss/node` 4.3.0 called `module.register()`, which Node 26 deprecates (DEP0205), once
    per process in both portal suites and builds and in the test contracts that load their configs.
    Tailwind 4.3.1 calls `module.registerHooks()` where it exists. `tailwindcss` and
    `@tailwindcss/postcss` move from 4.3.0 to 4.3.3, the latest release (2026-07-16T12:03Z), with
    no advisory in OSV; the lockfile moves only the 16 `tailwindcss` and `@tailwindcss/*` packages,
    4.3.0 to 4.3.3. Since 4.3.1 a spacing utility emits `0` or `var(--spacing)` where it emitted
    `calc(var(--spacing) * 0)` or `calc(var(--spacing) * 1)`, the same values, and the portal CSS
    is 0.6 to 0.7 percent smaller. `tailwindcss@4.1.18` stays, pinned exactly by
    `@react-email/tailwind@2.0.6`: it is the core package, which registers no hook;
  - the story run's DEP0205 is not Tailwind's: Storybook's `importModule` calls `module.register()`
    for its TypeScript loader when `loadMainConfig` reads `.storybook/main.ts`, in 10.6.1 and in
    10.6.2, the latest release. Only 11.0.0-alpha.6 calls `module.registerHooks()` on Node 26, and
    10.6.1's loader hook is asynchronous, which `registerHooks()` does not accept, so no patch can
    move it. The Maintainer chose, on 2026-10-15, to silence DEP0205 in that one process until a stable
    Storybook 11 is installed: `apps/client` runs `test:stories` as
    `NODE_OPTIONS="${NODE_OPTIONS:-} --disable-warning=DEP0205" vitest run --config
vitest.stories.config.ts`, which appends to the caller's `NODE_OPTIONS` and keeps `vitest` the
    script's command, so knip still reads the stories config as used. The cost, stated: another
    DEP0205 in the story process or a process it starts would be hidden too. The watchlist date entry
    `storybook-11-dep0205` re-checks it in each Tuesday window. That held until 2026-12-09, when the
    family moved to Storybook 11.0.0, measured free of DEP0205, and the flag left the `test:stories`
    of `apps/client` and of `apps/admin`, which had carried it since 2026-11-20 (§"Amendment of
    2026-12-09: the story runs without the DEP0205 flag");
  - Measured after both fixes: `apps/api` 609 files and 9,654 tests, `apps/workers` 17 and 129, the
    admin portal 17 and 129, the client portal 45 and 556, `@providers/telegram` 4 and 73, and the
    client stories 9 and 68 pass; no suite prints an `ExperimentalWarning` or a DEP0205, the story
    run with its one deprecation silenced.
- **`@types/node` 26 declares `assert.ok` with two overloads** (a message function, or a format
  string with arguments). Under TypeScript 6 that made two loops in each of
  `tests/threading.planner.integration.test.ts` and `tests/threading.xprovider.integration.test.ts`
  circular (TS7022: `tweet` read `result.value.tweets[i]` while `assert.ok` narrowed `result`), and
  the tests typecheck ratchet of `apps/api` rose from 2135 to 2137. The four loops now read
  `tweets` once, after `assert.ok(result.ok)`, and iterate `tweets.entries()`; the ratchet measures
  2133, and its ledger dropped both `TS7022` keys.
- **Measured on 2026-10-15 under Node 26.11.1**, on this change:
  - the lockfile moved only `@types/node`: one copy, 26.6.5, where 24.13.6 and 26.6.4 stood, and
    `undici-types` 7.18.2 left with 24.13.6 (packages 1942 → 1940, snapshots 1946 → 1944);
    `pnpm dedupe --check` and `pnpm install --frozen-lockfile --offline` exit 0;
  - `apps/api` 608 files and 9,613 tests, `apps/workers` 17 and 129, the admin portal 17 and 129,
    the client portal 45 and 556, and the client stories 9 and 68 pass, with the test environment
    loaded the way the battery loads it; both portal builds pass;
  - `apps/api` coverage on Node 26 measures statements 59.04, branches 49.94, functions 60.05 and
    lines 59.61, above every floor of `apps/api/vitest.config.ts` (56.2, 47.8, 57.3, 56.8);
  - the four images build with `podman`; each runs `/nodejs/bin/node` v26.12.0 as `nonroot`;
    argon2 round-trips in the API image; both portal images answer 200 on `/api/health` and `/`,
    and `podman healthcheck run` passes for both; Trivy 0.75.0 finds no HIGH or CRITICAL
    vulnerability in the runtime digest (debian 13.7).
- **Records moved with it:** the canon row `@types/node` in `docs/security/SECURITY_CANON.md`;
  `docs/deployment/base-images.md` and `docs/deployment/LOCAL.md`; the stated runtime in
  `CLIENT-APP.md`, `DEPENDENCIES.md` and `DEPENDENCIES_ES.md`, the two standards documents, both
  investor documents, `TESTING_INFRASTRUCTURE.md` and the coverage note of
  `apps/api/vitest.config.ts`; slice `0.16` in `tasks.md` and `TESTING_REFOUNDATION.md` (which left the tree on 2026-11-11);
  the `tailwindcss` row of `DEPENDENCIES.md` and `DEPENDENCIES_ES.md`, and the
  `@tailwindcss/node` consumer named in the canon row `source-map-js`.

## Amendment of 2026-10-22: Node 26.12.1

The Maintainer, 2026-10-22: take Node 26.12.1, the security release of 2026-10-21, now, in both stages of
the four images and as the `engines.node` floor. It is the case "A 26.x security release" of
§"Revisit if", and a deviation inside the 7-day buffer, as ADR-0036 takes every security floor:
26.12.1 was published on 2026-10-21 and matures on 2026-10-28, the day of Node 26's LTS promotion
and of this ADR's re-check.

**What 26.12.1 fixes on the 26.x line** (the Node.js security releases of 2026-10-21: 26.12.1,
24.22.1 and 22.23.4; the highest severity on 26.x is High):

| CVE                              | Severity     | Subsystem                                                                                          | Reach in this repository                                                                                                                                                                                                                                               |
| -------------------------------- | ------------ | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CVE-2026-111497                  | High         | Brotli decoder out-of-bounds write                                                                 | The global `fetch` (bundled undici) decodes a `content-encoding: br` response body, so every outbound fetch whose body is read; some targets are tenant-chosen (`apps/api/src/video/uploadPipeline.ts:692`, `fetch(webhook.url, …)`). No direct `node:zlib` Brotli use |
| CVE-2026-106069, CVE-2026-106072 | High, Medium | TLS hostname check: non-canonical IP addresses; a DNS SAN authenticating an IP endpoint            | Every outbound TLS connection (provider APIs, webhooks, CRM adapters); no `checkServerIdentity` or `servername` override in the tree                                                                                                                                   |
| CVE-2026-105483                  | High         | TLS normalization of IP addresses written in fullwidth digits                                      | The same surface                                                                                                                                                                                                                                                       |
| CVE-2026-105482                  | High         | `dns.resolve` truncates a name at NUL                                                              | No `node:dns` import in `apps/`, `packages/` or `infra/`; dependencies not measured                                                                                                                                                                                    |
| CVE-2026-105481                  | Medium       | The `http` keep-alive agent processes a response written before the request                        | Outbound `http.Agent` users (axios in `providers/tiktok`, gaxios, the SDKs)                                                                                                                                                                                            |
| CVE-2026-106074                  | Medium       | `crypto.randomUUID()` and `randomInt()` caches saved into startup snapshots and single executables | Not reachable: no snapshot or single-executable build                                                                                                                                                                                                                  |
| CVE-2026-106070                  | Low          | zlib `ZipFile`                                                                                     | Not reachable: not used                                                                                                                                                                                                                                                |
| CVE-2026-106071, CVE-2026-106073 | Low          | The permission model (wildcard radix, `realpathSync`)                                              | Not reachable: no `--permission`                                                                                                                                                                                                                                       |

The release also moves the bundled undici from 8.11.2 to 8.12.2, c-ares to 1.34.9 and the root
certificates to NSS 3.131.1, rejects certificate chains that contain a blocked public key, and
reverts a change that shipped in 26.12.0 only: with it, `require(esm)` inside a module that
`module.register()` loads fails with `ERR_INTERNAL_ASSERTION` (nodejs/node#66767, reverted by
nodejs/node#66786). The upstream reproduction exits 1 on `746f728c` (v26.12.0) and prints `ok` on
`456bd22a` (v26.12.1); the one hook this repository registers in production, Sentry's
`import-in-the-middle` hook (with a DSN), did not trigger it in a reproduction on either digest.

**What moved.**

| Site                                | Before                                                            | After                                                                                                                                                                    |
| ----------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Build stage of the four Dockerfiles | `node:26.11.1-bookworm-slim@sha256:86f07bc9…`                     | `node:26.12.1-bookworm-slim@sha256:28147155d47dc31abe0a46e0d12b59b2fb3d0a2dcc5dc65fce76a074180b16fe`                                                                     |
| Production stage                    | `gcr.io/distroless/nodejs26-debian13@sha256:746f728c…` (v26.12.0) | `gcr.io/distroless/nodejs26-debian13@sha256:456bd22a48bc4b8b82b19041d7d9ff9c14e4ff0b80ea32c0b912be2f8288dbf7` (v26.12.1; the `latest` index, uploaded 2026-10-21T16:39Z) |
| `engines.node`, 101 manifests       | `>=26.11.1 <27`                                                   | `>=26.12.1 <27`                                                                                                                                                          |

`.nvmrc` stays `26`. `@types/node` stays 26.6.5, the newest 26.x types, which do not track the Node
minor. No workflow changes: `setup-node` reads `.nvmrc`, and every job of CI and Production CI/CD on
`487be6b5` already installed 26.12.1, which `actions/node-versions` listed from 2026-10-21T14:44Z.
The lockfile does not move.

**Measured on 2026-10-22.**

- At 15:09:30Z the `latest` index of `gcr.io/distroless/nodejs26-debian13` and the tag
  `node:26.12.1-bookworm-slim` resolved to the two digests above, and both images ran v26.12.1.
  Google uploaded three root indexes in the two days before, so the re-check of 2026-10-28 reads
  it again.
- Trivy 0.76.1 (database of 2026-10-22T13:15Z) with the gate's flags finds 0 HIGH or CRITICAL
  vulnerabilities in `456bd22a`, as in `746f728c` (debian 13.7). `ca-certificates` moved to
  20250419+deb13u1 (DSA-6572-1); `libssl3t64` 3.5.7-1~deb13u3 and `libc6` 2.41-12+deb13u4 did not.
  The build stage keeps glibc 2.36-9+deb12u14 and npm 11.20.0.
- The four images build with `podman` from this change; each runs `/nodejs/bin/node` v26.12.1 as
  `nonroot`; argon2 round-trips in the API image; the API and workers `CMD` entries resolve their
  module graph and stop at the environment validation; both portal images answer 200 on
  `/api/health` and `/` and pass `podman healthcheck run`; and Trivy, with the gate's flags, finds
  no HIGH or CRITICAL vulnerability in any of them.
- Build and runtime both run 26.12.1, so the Consequence "Build and runtime differ by one minor" no
  longer holds (SB-237 in `docs/reports/review-suggestions-book.md`).
- The engines gate reads 101 manifests at `>=26.12.1 <27`, runtime 26 and `@types/node` 26.6.5;
  `pnpm install --frozen-lockfile --offline` exits 0 under Node 26.11.1, below the new floor, with
  no warning and no lockfile change, as Context item 5 measured for Node 24; `pnpm check:legal`,
  `pnpm check:support`, the holds gate (52 packages, 0 undocumented) and the watchlist check pass.

**What no gate saw.** Trivy reports an image's Debian packages and its `node_modules` manifests,
never the `node` executable, so the `Container Security` gate stayed green from 2026-10-21 over
images that ran v26.12.0 (SMELL-207, the plan row DEF-160 in `docs/product/plan/chain.md`: no gate saw a Node.js runtime
advisory in the four images until #963 added the `Node Runtime Advisory` job to
`.github/workflows/production-ci.yml`). That job judges the version each leg of `Container Security`
reports, and it is not a required check: its red blocks no merge, no image scan and no push.

**The re-check.** The watchlist's date entry `contract-0.16-node-26`, still due 2026-10-28,
carries a dated reference to this amendment: that review also confirms that 26.12.1 is mature,
that no newer 26.x security release is out, and that CI and both image stages run it.

## Amendment of 2026-11-14: Node 26.13.1

Prepared on 2026-11-14 and taken on 2026-11-15 by the Maintainer's decision: Node 26.13.1, the security release of
2026-11-11 (`nodejs.org/dist/index.json` dates it 2026-11-10), in both stages of the four images. It is the case "A 26.x security release" of
§"Revisit if", and a deviation inside the 7-day buffer, as ADR-0036 takes every security floor:
26.13.1, published at 2026-11-11T16:44:25Z, matures from 2026-11-18T16:44Z, and the Maintainer decided on 2026-11-15 to publish the change inside the buffer, with its maturity reviewed on 2026-11-18. The
sentences of this ADR that name 26.12.1 and `456bd22a` as the current pins, in §"Decision" item 3,
§"Rationale", §"Consequences" and §"Revisit if", describe the state before this amendment. This amendment
inserts no pointer into those sections, which stay as accepted, and gives the reach in prose rather
than in a per-CVE table, because no per-CVE reach assessment was made.

**What 26.13.1 fixes on the 26.x line** (the [release notes](https://github.com/nodejs/node/releases/tag/v26.13.1),
read on 2026-11-14): sixteen CVEs, seven High (nine fixes between them), six Medium and three Low.
The High ones are in the `http2` stream and buffer lifecycle (CVE-2026-123863, CVE-2026-123865,
CVE-2026-123866, CVE-2026-123874), the nested parser execution on empty `tls` and `http` writes
(CVE-2026-123864), `tls` resumption and SNI changes (CVE-2026-123872) and a remotely reachable `tls`
server crash (CVE-2026-126051). The release moves the bundled undici from 8.12.2 to 8.12.4 and also
updates brotli (1.2.1), llhttp (9.4.4) and sqlite (3.54.1).

**Reach in this repository**, read on 2026-11-14: no non-test source file of `apps/api`,
`apps/workers`, `infra` or `packages` imports `node:http2`, `node:https` or `node:tls` or sets a
`https` or `http2` server option, so no process of the four images terminates TLS or serves HTTP/2
itself; the portals run Next's plain-HTTP standalone server. The reach through dependencies was not
measured, and the outbound `fetch` path takes the undici update. The floor is taken without a
per-CVE reach assessment, as ADR-0036 asks of a security floor.

**What moved.**

| Site                                | Before                                                                                                                   | After                                                                                                                                                                       |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Build stage of the four Dockerfiles | `node:26.12.1-bookworm-slim@sha256:28147155d47dc31abe0a46e0d12b59b2fb3d0a2dcc5dc65fce76a074180b16fe`                     | `node:26.13.1-bookworm-slim@sha256:5df79989ed685e09f0a98019db4cebfb22fb9df1a53c0161664a011f7ff6b0f1`                                                                        |
| Production stage                    | `gcr.io/distroless/nodejs26-debian13@sha256:456bd22a48bc4b8b82b19041d7d9ff9c14e4ff0b80ea32c0b912be2f8288dbf7` (v26.12.1) | `gcr.io/distroless/nodejs26-debian13@sha256:80631bd2f0e7ef192138a7409013b47d92fd11b8ff3bb35f5c0a65be3ecaea4c` (v26.13.1; the `latest` index, uploaded 2026-11-12T21:17:21Z) |
| `zlib-patched` stage                | present in all four Dockerfiles                                                                                          | removed: the new runtime digest holds `zlib1g` `1:1.3.dfsg+really1.3.1-1+deb13u1` itself                                                                                    |

`engines.node` stays `>=26.12.1 <27`, and `.nvmrc` stays `26`. The reason is measured: the floor
exists for CI not to resolve below the release taken, and CI does not: the `setup-node` step of the
`CI` run of `main` that began on 2026-11-14T01:27Z read `.nvmrc` and acquired 26.13.1 from
`actions/node-versions`. Raising the floor would edit 101 manifests and the local toolchain for no
change in what CI installs. The lockfile does not move.

**Measured on 2026-11-14.**

- The `latest` index of `gcr.io/distroless/nodejs26-debian13` (`80631bd2`) and the tag
  `node:26.13.1-bookworm-slim` (`5df79989`) were read with `podman image mount`: both run v26.13.1,
  and the distroless image's `var/lib/dpkg/status.d/zlib1g` reads `1:1.3.dfsg+really1.3.1-1+deb13u1`
  (DSA-6613-1).
- Trivy 0.74.0 (database of 2026-11-14T01:05:40Z) with the gate's flags finds two HIGH `zlib1g`
  vulnerabilities (CVE-2026-76844, CVE-2026-85091) in `456bd22a` and none in `80631bd2`
  (debian 13.7).
- The four images build with `podman` from this change; each runs `/nodejs/bin/node` v26.13.1 as
  `nonroot`; argon2 round-trips in the API image; the API and workers `CMD` entries resolve their
  module graph and stop at the environment validation; both portal images answer 200 on
  `/api/health` and `/` and pass `podman healthcheck run`; and the same Trivy finds no HIGH or
  CRITICAL vulnerability in any of the four.
- Build and runtime both run 26.13.1.

**The re-check.** The watchlist's date entry `contract-0.16-node-26` carries a dated line for this
amendment; the entry `zlib-stage-remove` left with the stage it watched.

## Amendment of 2026-11-18: the `engines.node` floor at 26.13.1

Taken on 2026-11-18 by the Maintainer's decision: `engines.node` moves from `>=26.12.1 <27` to
`>=26.13.1 <27` in all 101 manifests, so that every manifest declares the security release of
2026-11-11 as the lowest runtime it accepts. It is the clause of the case "A 26.x security release"
of §"Revisit if" that the amendment of 2026-11-14 left untaken, the floor "when CI must not resolve
below it". 26.13.1 was published at 2026-11-11T16:44:25Z and is mature from 2026-11-18T16:44Z, so
the floor is taken inside the 7-day buffer. `@types/node` moves from 26.6.5 to 26.6.6 in the same
change (`latest`, published 2026-10-28T18:36Z, mature since 2026-11-04T18:36Z). `.nvmrc` stays `26`,
and the four Dockerfiles, which run 26.13.1 since the amendment of 2026-11-14, do not change. The sentences of this ADR that name
26.12.1 as the `engines.node` floor describe the state before this amendment.

The floor is a declaration and fails nothing by itself, measured on 2026-11-18: this repository sets
no `engineStrict`, and pnpm documents that without it an `engines.node` that does not accept the
running Node prints a warning and the install continues; on pnpm 12.6.0,
`pnpm install --frozen-lockfile --offline` under Node 26.12.1 over the installed tree exited 0 and
printed no warning. The engines gate holds the major only, and the shared `setup-node` step sets no
`check-latest` (`.github/actions/setup-node-pnpm-cache/action.yml:20-23`). A run that resolves a
26.x below 26.13.1 therefore still fails nothing; that residual is the plan row
`ENGINES-NODE-FLOOR-FAILS-NOTHING` (`docs/product/plan/cross-cutting.md`).

Confirmed on 2026-11-19, after the maturity instant. Read at 00:52Z: the GitHub release v26.13.1 is
published and is neither a draft nor a prerelease; `nodejs.org/dist/index.json` lists it
(2026-11-10, `lts: Lithium`, `security: true`) as the newest 26.x, the only newer entries being
27.0.0 prereleases, outside the `<27` ceiling; the `actions/node-versions` manifest lists 26.13.1 as
its newest 26.x; and the distroless `latest` is still the digest the four Dockerfiles pin
(`sha256:80631bd2`). Nothing withdrew or superseded the release, so the floor taken inside the
buffer stands on a mature release. The review is recorded in the watchlist entry
`contract-0.16-node-26` (`scripts/testing/maturity-watchlist.json`).

## Amendment of 2026-12-09: the story runs without the DEP0205 flag

Taken on 2026-12-09, the case of §"Revisit if" that read "A stable Storybook 11 is published" until this amendment: the five
Storybook catalog members move from 10.6.9 to 11.0.0, the newest stable 11.x seven days old when the
registry was read at 2026-12-09T08:05:13Z (published 2026-12-01 between 15:15:25Z and 15:23:53Z),
and `--disable-warning=DEP0205` leaves the `test:stories` of `apps/client` and `apps/admin`, which
run `vitest run --config vitest.stories.config.ts` with the caller's `NODE_OPTIONS`.

Storybook 11.0.0 carries storybookjs/storybook#35337: `importModule` registers the TypeScript loader
with `module.registerHooks({ load })` when the Node major is 26 or higher, and calls
`module.register()` only if that call throws (`code/core/src/shared/utils/module.ts` at `v11.0.0`,
lines 52 to 70). Measured on 2026-12-09 under Node 26.13.1, with `NODE_OPTIONS` unset and the flag
left out of the command: the client stories, 69 of 69 in 10 files, and the admin's, 15 of 15 in 3,
print no DEP0205, no `DeprecationWarning` and no warning line. Loading `apps/client/.storybook/main.ts`
through each copy's own `importModule`, the call `loadMainConfig` makes, prints
`[DEP0205] DeprecationWarning: module.register() is deprecated` on 10.6.9 and nothing on 11.0.0, so
the same measurement shows the warning where the call is made, and its absence on 11.0.0 is the
absence of the call.

The cost this ADR stated for the flag, another DEP0205 in the story process hidden with it, is gone:
a DEP0205 a later release prints there, the fallback to `module.register()` among them, reaches the
run's output, where the battery reads it as a warning line. The review is recorded in the watchlist
entry `storybook-11-dep0205` (`scripts/testing/maturity-watchlist.json`).

## Amendment of 2026-12-14: Node 26.15.0

Taken on 2026-12-14 by the Maintainer's decisions of 2026-12-09 and 2026-12-14: Node 26.15.0, the
security release of 2026-12-09 (`nodejs.org/dist/index.json` dates it 2026-12-07), in both stages of
the four images. It is the case "A 26.x security release" of §"Revisit if", and a deviation inside
the 7-day buffer, as ADR-0036 takes every security floor: 26.15.0, published at
2026-12-09T08:56:45Z, matures from 2026-12-16T08:56Z. The Maintainer decided on 2026-12-09 that Node
is raised in a change of its own as soon as images that run the release exist, and on 2026-12-14
that the change is made that day. The sentences of the amendments of 2026-11-14 and 2026-11-18 that
name 26.13.1 as the release both image stages run describe the state before this amendment. This
amendment inserts no pointer into those sections, which stay as accepted, and gives the reach in
prose rather than in a per-CVE table, because no per-CVE reach assessment was made.

**What 26.15.0 fixes on the 26.x line** (the [release notes](https://github.com/nodejs/node/releases/tag/v26.15.0),
read on 2026-12-14): seventeen CVEs, four High, twelve Medium and one Low. The High ones are
"http2: keep FileHandle alive during in-flight reads" (CVE-2026-143941), "tls: reset authorized
when renegotiating" (CVE-2026-143942), "tls: handle bracketed IPv6 server identities"
(CVE-2026-143943) and "crypto: avoid prompts when parsing public PEM" (CVE-2026-143948). The Medium
ones are in `http2`, `tls`, `https`, `http`, `net` and `fs`, and the Low one in the permission
model. The release moves the bundled OpenSSL to 3.5.10 and undici to 8.14.1, and also updates
llhttp (9.5.0), libffi (3.8.2), simdjson (5.3.0), nbytes (0.1.5) and zstd (1.6.0). The
`llhttp_errno` list of llhttp 9.5.0 holds the same 37 names, in the same order, as that of 9.4.4,
which 26.13.1 vendors (`deps/llhttp/include/llhttp.h` at the tags `v26.13.1` and `v26.15.0`).

**Reach in this repository**, read on 2026-12-14: no non-test source file of `apps/api`,
`apps/workers`, `infra` or `packages` imports `node:http2`, `node:https` or `node:tls`, under
either name, so no process of the four images terminates TLS or serves HTTP/2 itself; the portals
run Next's plain-HTTP standalone server. The reach through dependencies was not measured, and the
outbound `fetch` path takes the undici update. The floor is taken without a per-CVE reach
assessment, as ADR-0036 asks of a security floor.

**What moved.**

| Site                                | Before                                                                                                                   | After                                                                                                                                                                       |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Build stage of the four Dockerfiles | `node:26.13.1-bookworm-slim@sha256:5df79989ed685e09f0a98019db4cebfb22fb9df1a53c0161664a011f7ff6b0f1`                     | `node:26.15.0-bookworm-slim@sha256:4a5807762790d6e489c993634938788d597859e636be4c5219f4f3690119ba2f`                                                                        |
| Production stage                    | `gcr.io/distroless/nodejs26-debian13@sha256:13e3ac17e2911d238622fea7808a7a161ba6b33a41e542ded6e399387e1dbc84` (v26.13.1) | `gcr.io/distroless/nodejs26-debian13@sha256:a307edfda334371b461bf80568737212ebe54ce19db8d52a258b97b89d9350ed` (v26.15.0; the `latest` index, uploaded 2026-12-09T21:24:05Z) |
| `libc6-patched` stage               | present in all four Dockerfiles                                                                                          | removed: the new runtime digest holds `libc6` `2.41-12+deb13u6` itself                                                                                                      |

`engines.node` moves from `>=26.13.1 <27` to `>=26.15.0 <27` in the same pull request, in a commit
of its own, by the Maintainer's decision of 2026-12-14; `.nvmrc` stays `26`.

Measured on 2026-12-14 on that commit, under Node 26.15.0: `scripts/testing/engines-node-gate.mjs`
reads 92 manifests at `>=26.15.0 <27`; `pnpm install --frozen-lockfile` leaves `pnpm-lock.yaml`
unchanged; and the `actions/node-versions` manifest lists 26.15.0 as its newest 26.x, the release
the shared `setup-node` step resolves from `.nvmrc`. The floor is a declaration and fails nothing by
itself: that residual is still the plan row `ENGINES-NODE-FLOOR-FAILS-NOTHING`
(`docs/product/plan/cross-cutting.md`).

**Measured on 2026-12-14.**

- The `latest` index of `gcr.io/distroless/nodejs26-debian13` (`a307edfd`) and the tag
  `node:26.15.0-bookworm-slim` (`4a580776`) were read at their registries, and the `linux/amd64`
  image of each was run with `podman`: both run v26.15.0, and the distroless image's
  `var/lib/dpkg/status.d/libc6` reads `2.41-12+deb13u6` (DSA-6693-1) and its
  `var/lib/dpkg/status.d/libssl3t64` reads `3.5.10-1~deb13u1` (DSA-6682-1).
- Trivy 0.76.2 (database of 2026-12-14T01:16:37Z) with the gate's flags and an ignore file that
  holds no entry finds three HIGH vulnerabilities in `13e3ac17` (CVE-2026-136270 in `libc6`,
  CVE-2026-107494 and CVE-2026-124709 in `libssl3t64`) and none in `a307edfd` (debian 13.8).
- The four images build with `podman` from this change; each runs `/nodejs/bin/node` v26.15.0 as
  `nonroot`; argon2 round-trips in the API image; the API and workers `CMD` entries resolve their
  module graph and stop at the environment validation; both portal images answer 200 on
  `/api/health` and `/` and pass `podman healthcheck run`; and the same Trivy finds no HIGH or
  CRITICAL vulnerability in any of the four, with the ignore file that holds no entry and with this
  repository's `.trivyignore`, which the two OpenSSL entries left with this change.
- Build and runtime both run 26.15.0.

**The re-check.** The watchlist entry `libc6-stage-remove` left with the stage it watched.

## Legal impact

None: the runtime version changes. No personal data, cookie or storage key, OAuth scope, recipient,
retention period, acceptance record or controller role changes, and the legal inventories record no
runtime version.

## Support impact

`none for node-26-ahead-of-lts — no support document under docs/support/ lists the paths this
decision touches (.nvmrc, the workspace manifests, pnpm-workspace.yaml, the four Dockerfiles, .github/)`

## Deployment impact

- `docs/deployment/DEPLOYMENT_CHECKLIST.md — added: Node.js 26 and pnpm 12.6.0` (Infrastructure):
  every `pnpm` command an operator runs needs that runtime.
- The base images change in both stages of the four Dockerfiles, recorded in
  `docs/deployment/base-images.md` (§"Moved to Node 26 on 2026-10-15", §"pnpm in the build stage").
  The `Container Security` job builds, runs and scans the new images on every pull request; no
  repository variable or secret, runtime variable or external account changes.
- The amendment of 2026-10-22:
  `docs/deployment/DEPLOYMENT_CHECKLIST.md — updated: Node.js 26 and pnpm 12.6.0` (operators need
  v26.12.1 or a later 26.x; `engines.node` `>=26.12.1 <27`); both stages of the four Dockerfiles,
  recorded in `docs/deployment/base-images.md` (§"Moved to Node 26.12.1 on 2026-10-22"). No
  repository variable or secret, runtime variable or external account changes.
- The amendment of 2026-11-14: both stages of the four Dockerfiles move to 26.13.1 and the
  `zlib-patched` stage leaves, recorded in `docs/deployment/base-images.md` (§"Moved to Node
  26.13.1 on 2026-11-14"). `docs/deployment/DEPLOYMENT_CHECKLIST.md` is unchanged: `engines.node`
  stays `>=26.12.1 <27`. No repository variable or secret, runtime variable or external account
  changes.
- The amendment of 2026-11-18:
  `docs/deployment/DEPLOYMENT_CHECKLIST.md — updated: Node.js 26 and pnpm 12.6.0` (operators need
  v26.13.1 or a later 26.x; `engines.node` `>=26.13.1 <27`). No Dockerfile, repository variable or
  secret, runtime variable or external account changes.
- The amendment of 2026-12-14: both stages of the four Dockerfiles move to 26.15.0 and the
  `libc6-patched` stage leaves, recorded in `docs/deployment/base-images.md` (§"Moved to Node
  26.15.0 on 2026-12-14");
  `docs/deployment/DEPLOYMENT_CHECKLIST.md — updated: Node.js 26 and pnpm 12.6.0` (operators need
  v26.15.0 or a later 26.x; `engines.node` `>=26.15.0 <27`). No repository variable or secret,
  runtime variable or external account changes.

## Revisit if

- **2026-10-28**, the watchlist's date entry: confirm Node 26's promotion to Active LTS; re-read the
  `gcr.io/distroless/nodejs26-debian13` `latest` index digest and its `var/lib/dpkg/status.d`
  against `456bd22a` (the pin since 2026-10-22; `746f728c` before); re-measure the build stage's
  26.x, the `setup-node` resolution, the `engines.node` floor and `@types/node`; read Prisma's
  support statement.
- A 26.x security release: a floor, taken immediately (ADR-0036), in the build stage, the distroless
  digest and, when CI must not resolve below it, the `engines.node` floor.
- Prisma, or a production dependency, states Node 26 unsupported, or fails on it.
- Node moves 26's LTS date.
- A story run prints DEP0205 again: Storybook 11 calls `module.registerHooks()` on Node 26 and falls
  back to `module.register()` only when that call throws (§"Amendment of 2026-12-09: the story runs
  without the DEP0205 flag"). The warning is fixed at its source or reported, and neither
  `test:stories` silences it.
- pnpm's release stops being immutable, or pnpm publishes its own checksums.

## Risks and Mitigations

| Risk                                                      | Mitigation                                                                                                                               |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| A defect in a Current release reaches production          | Thirteen days to the LTS promotion of the same line; security releases are taken immediately; the re-check on 2026-10-28                 |
| Prisma does not test Current                              | Prisma's engines admit 26; the integration tier runs on 26; the re-check reads Prisma's statement                                        |
| A Node 24 process installs or tests the tree              | The engines gate exits 1 on another major than `.nvmrc`, in CI and in the battery; `pnpm install` does not refuse it (no `engineStrict`) |
| The pnpm asset changes after the pin                      | The release is immutable, and `sha256sum -c` fails the build on any other bytes                                                          |
| The runtime digest goes stale                             | Dependabot tracks it; the re-check re-reads it; base-images.md item 3 moves the four together                                            |
| An operator runs `pnpm` on Node 24                        | The checklist row names the check, `node --version`, because pnpm installs on Node 24 without a warning                                  |
| The distroless image carries a newer minor than the build | N-API addons; the `Container Security` smoke runs every image and the API's argon2 round trip                                            |

## References

- Node.js: [release schedule](https://github.com/nodejs/Release/blob/main/schedule.json) (v24
  Maintenance 2026-10-20, v26 LTS 2026-10-28); [distribution history](https://github.com/nodejs/node/pull/61207),
  nodejs/node#61207, "no longer distributed as of Node.js v25.0.0" for corepack;
  [`actions/node-versions` manifest](https://github.com/actions/node-versions/blob/main/versions-manifest.json)
- Prisma: [system requirements](https://www.prisma.io/docs/orm/reference/system-requirements)
- pnpm: [release v12.6.0](https://github.com/pnpm/pnpm/releases/tag/v12.6.0), immutable, asset
  digests `3f4c66f6…` (`pnpm-linux-x64.tar.gz`) and `973af2b3…` (`pnpm-linux-arm64.tar.gz`)
- Images: `docker.io/library/node:26.11.1-bookworm-slim@sha256:86f07bc9c5dce4578cf37e5a418b7bfc7f817cda25cde66e2b66e95ed86c4567`;
  `gcr.io/distroless/nodejs26-debian13@sha256:746f728c8b61c9beb5d0350f054b4049c4cef0ae71d5b3f8f33bc57904bbc37e`;
  since 2026-10-22, `docker.io/library/node:26.12.1-bookworm-slim@sha256:28147155d47dc31abe0a46e0d12b59b2fb3d0a2dcc5dc65fce76a074180b16fe`
  and `gcr.io/distroless/nodejs26-debian13@sha256:456bd22a48bc4b8b82b19041d7d9ff9c14e4ff0b80ea32c0b912be2f8288dbf7`;
  since 2026-11-14, `docker.io/library/node:26.13.1-bookworm-slim@sha256:5df79989ed685e09f0a98019db4cebfb22fb9df1a53c0161664a011f7ff6b0f1`
  and `gcr.io/distroless/nodejs26-debian13@sha256:80631bd2f0e7ef192138a7409013b47d92fd11b8ff3bb35f5c0a65be3ecaea4c`;
  since 2026-12-14, `docker.io/library/node:26.15.0-bookworm-slim@sha256:4a5807762790d6e489c993634938788d597859e636be4c5219f4f3690119ba2f`
  and `gcr.io/distroless/nodejs26-debian13@sha256:a307edfda334371b461bf80568737212ebe54ce19db8d52a258b97b89d9350ed`;
  since 2026-12-29, the runtime alone, `gcr.io/distroless/nodejs26-debian13@sha256:351a33934f885827006929ac6195ad0b6dacd860f039285affa9ff7f23daa578`
- Node.js 26.15.0: [release notes](https://github.com/nodejs/node/releases/tag/v26.15.0)
- Node.js 26.13.1: [release notes](https://github.com/nodejs/node/releases/tag/v26.13.1)
- Node.js 26.12.1: [release notes](https://nodejs.org/en/blog/release/v26.12.1);
  [security releases of 2026-10-21](https://nodejs.org/en/blog/vulnerability/october-2026-security-releases);
  nodejs/node#66767 and its revert, nodejs/node#66786
- Map: the surface map of the dependency catch-up, explorer N0, 2026-10-15; this change is its unit
  N2
- Docs: [base-images.md](../deployment/base-images.md); [DEPLOYMENT_CHECKLIST.md](../deployment/DEPLOYMENT_CHECKLIST.md);
  [SECURITY_CANON.md](../security/SECURITY_CANON.md) row `@types/node`
- Code: `scripts/testing/engines-node-gate.mjs`; `scripts/testing/maturity-watchlist.json`, entries
  `contract-0.16-node-26` and `@types/node@26.6.5`; `NODE_TEST_EXEC_ARGV` in
  `packages/vitest-shared/src/index.ts`
- Upstream: Tailwind CSS 4.3.1 changelog, "Remove deprecation warnings by using
  `Module#registerHooks` instead of `Module#register` on Node 26+"; Node.js CLI,
  [`--no-experimental-webstorage`](https://nodejs.org/docs/latest-v26.x/api/cli.html)
- Branch: `workstream/node-26`; the amendment of 2026-10-22, `workstream/runtime-node-26-12-1`; the
  amendment of 2026-11-14, `workstream/node-26-13-1`; the amendment of 2026-12-14,
  `workstream/node-26-15-0`
