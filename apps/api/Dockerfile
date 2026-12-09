# syntax=docker/dockerfile:1.29.0@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183
# ==============================================================================
# API Service Dockerfile (self-contained, production-only)
# Multi-stage: node:26-bookworm-slim (glibc) build chain -> distroless
# non-root runtime. glibc base is BLOCKING: the argon2 prebuilt must match the
# distroless/nodejs26-debian13 (glibc) runtime ABI — never -alpine (musl).
# Dev runs via local `pnpm dev` (no container). `production` is the LAST stage
# so the CI build-push-action needs no `target:` override.
#
# Build model: TRANSPILE-ONLY (ADR-0017), shipped via `pnpm deploy`. The
# reasoning is identical for this image and the workers one, so it lives in
# docs/deployment/image-build-model.md and is not restated in either.
# ==============================================================================

FROM node:26.13.1-bookworm-slim@sha256:5df79989ed685e09f0a98019db4cebfb22fb9df1a53c0161664a011f7ff6b0f1 AS base
# Node 26 ships no corepack, so pnpm comes from its immutable v12.6.0 GitHub
# release, checked against the sha256 GitHub records for the asset; the slim
# image has no curl, so node's own fetch downloads it, three attempts 5 s then
# 10 s apart, each checked by sha256 before it counts. `packageManager` in
# package.json stays the version pnpm runs as. Why: docs/deployment/base-images.md
RUN set -eu; \
    arch="$(dpkg --print-architecture)"; \
    case "$arch" in \
      amd64) asset=pnpm-linux-x64.tar.gz; sum=3f4c66f668d0e84219679982d095b30da68325e1fac9284e7f5dc1584bd3d13e ;; \
      arm64) asset=pnpm-linux-arm64.tar.gz; sum=973af2b3eb9509416cf889a7336705062c936407d5fda07298814e7532f5dea1 ;; \
      *) echo "no pinned pnpm 12.6.0 build for $arch" >&2; exit 1 ;; \
    esac; \
    for attempt in 1 2 3; do \
      rm -f /tmp/pnpm.tar.gz; \
      if node -e 'fetch(process.argv[1], { signal: AbortSignal.timeout(120000) }).then(async (res) => { if (!res.ok) throw new Error(`${res.status} ${res.url}`); require("node:fs").writeFileSync("/tmp/pnpm.tar.gz", Buffer.from(await res.arrayBuffer())); })' \
           "https://github.com/pnpm/pnpm/releases/download/v12.6.0/$asset" \
         && echo "$sum  /tmp/pnpm.tar.gz" | sha256sum -c -; then break; fi; \
      [ "$attempt" -lt 3 ] || { echo "pnpm 12.6.0 asset $asset: 3 attempts failed" >&2; exit 1; }; \
      sleep $((attempt * 5)); \
    done; \
    mkdir /opt/pnpm; \
    tar -xzf /tmp/pnpm.tar.gz -C /opt/pnpm --no-same-owner; \
    rm /tmp/pnpm.tar.gz; \
    ln -s /opt/pnpm/pnpm /usr/local/bin/pnpm; \
    pnpm --version
WORKDIR /app

# ---- build: full install -> prisma generate -> tsc -b -> deploy prod tree ----
FROM base AS build
ENV CI=true
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.json tsconfig.base.json tsconfig.build.base.json tsconfig.build.json turbo.json ./
COPY packages/ ./packages/
COPY infra/ ./infra/
COPY apps/api ./apps/api
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store \
    pnpm fetch && \
    pnpm install --frozen-lockfile --ignore-scripts
# `prisma generate` before the app build so @infra/prisma's tsc emit sees the
# generated client. Then the project-references build (`tsc -b` driven by the
# api package build, which references its whole workspace-dep closure) emits
# each package's dist + the app's dist/index.js.
RUN pnpm --filter @infra/prisma generate && \
    pnpm --filter @apps/api build
# `deploy` replaces the in-place `--prod` prune. It writes ONE self-contained
# tree for this app alone: its prod closure, with every workspace dependency
# materialised into the target's own store and packed by that package's `files`
# field. --ignore-scripts because @infra/prisma's `postinstall: prisma generate`
# has no CLI to run in a prod tree, and the emit it would produce is already in
# the dist this copies.
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store \
    pnpm --filter @apps/api deploy --prod --ignore-scripts /prod/api
# The CMD at the end of this file is a bare path into the deploy tree's root, so
# it is correct only while `deploy` puts the entry there AND everything that
# entry imports is inside the tree. Nothing downstream would catch a drift:
# distroless has no shell, and the first symptom would be a production
# crash-loop on `Cannot find module`. This asserts it where a shell still
# exists, in the same file as the CMD.
#
# IMPORTING is the point, not stat-ing. A stat proves one file exists; an import
# proves the whole module graph that entry pulls resolves from THIS tree — which
# is exactly what shrinking the closure with `pnpm deploy` puts at risk, and a
# stat would have passed straight through it.
#
# WHAT COUNTS AS A FAILURE, and the list is deliberately two-sided. The app
# cannot finish booting here (no database, no Redis), so SOME rejection is
# expected and must not fail the build. Two families do fail:
#   - the resolver codes, which mean the tree is missing something;
#   - TypeError / ReferenceError / SyntaxError, which are module-evaluation
#     DEFECTS and would otherwise have been reported as "boot stopped at a
#     runtime error" and passed. A review named that hole before this closed it.
# Anything else — a Zod env rejection, a refused connection — means the graph
# loaded and only infrastructure was missing, which is this stage's normal.
#
# The timeout and the explicit exits are the other half: an entry that opens a
# socket or registers a timer at import would otherwise leave the RUN hanging
# with no bound, and a build that hangs is worse than one that fails.
#
# THE FIRST-ADMINISTRATOR COMMAND is a second entry of this tree, run by an
# operator as `dist/cli/createFirstAdministrator.js`, and no static graph of the
# CMD reaches it: its entry loads its composition by a dynamic import. So the
# same rule is applied, in order, to the CMD and to the two modules that hold
# the command's graph: the module of its function and the composition module
# the entry loads. The entry itself is not imported, because importing it runs
# the command. Each import resolves and parses its whole graph before any of it
# runs; evaluation stops where the API's env module refuses this stage's
# environment, which is the normal case above.
WORKDIR /prod/api
RUN timeout 120 node --input-type=module -e '\
  const unresolved = new Set(["ERR_MODULE_NOT_FOUND", "MODULE_NOT_FOUND", "ERR_PACKAGE_PATH_NOT_EXPORTED", "ERR_UNSUPPORTED_DIR_IMPORT"]); \
  const defects = new Set(["TypeError", "ReferenceError", "SyntaxError"]); \
  const graphs = [["./dist/index.js", "the CMD graph"], \
    ["./dist/cli/firstAdministratorCommand.js", "the first-administrator command graph"], \
    ["./dist/infrastructure/container/firstAdministratorProcess.js", "the first-administrator composition graph"]]; \
  let failed = false; \
  for (const [entry, graph] of graphs) { \
    try { await import(entry); console.log(entry + " and its whole import graph resolve"); } \
    catch (e) { const code = (e && e.code) || ""; const kind = (e && e.constructor && e.constructor.name) || ""; \
      if (unresolved.has(code)) { console.error("deploy tree cannot resolve " + graph + " (" + code + "): " + e.message); failed = true; } \
      else if (defects.has(kind)) { console.error(graph + " loaded but evaluating it threw " + kind + ": " + e.message); failed = true; } \
      else { console.log(entry + ": import graph resolved; evaluation stopped at " + (code || kind || "a runtime error") + ", which needs services this stage has none of"); } } \
  } \
  process.exit(failed ? 1 : 0);'
WORKDIR /app

# ---- libc6: Debian's fix, until a distroless digest holds it -------------------
# DSA-6693-1 fixes CVE-2026-136270 and seven more in glibc, as libc6
# 2.41-12+deb13u6, and no digest of the distroless image holds that version. This
# stage takes the package from Debian's archive, which apt verifies, and accepts it
# only from the fix up to, and not including, 2.41-13: nothing older, and no libc6
# of a later glibc line, which trixie does not ship. It names the version it
# refuses. The production stage copies its files over the image's, with the status
# entry a scanner reads.
# Remove-when: a digest of the distroless image holds that version or a later one.
# The record and the measurements: docs/deployment/base-images.md
FROM debian:trixie-slim@sha256:a72b4433de1cf7d6bae0c4cee74d0547f58601a643b3375f070c51600d63b6b2 AS libc6-patched
RUN apt-get update -qq \
  && cd /tmp \
  && apt-get download libc6 \
  && version="$(dpkg-deb -f libc6_*.deb Version)" \
  && if ! dpkg --compare-versions "$version" ge "2.41-12+deb13u6" || ! dpkg --compare-versions "$version" lt "2.41-13"; then \
       echo "libc6 $version is outside what this stage accepts: at least 2.41-12+deb13u6 and below 2.41-13" >&2; exit 1; \
     fi \
  && dpkg-deb -x libc6_*.deb /out \
  && dpkg-deb -e libc6_*.deb /tmp/control \
  && mkdir -p /out/var/lib/dpkg/status.d \
  && cp /tmp/control/control /out/var/lib/dpkg/status.d/libc6 \
  && cp /tmp/control/md5sums /out/var/lib/dpkg/status.d/libc6.md5sums

# ---- production: distroless, non-root ----------------------------------------
# Pinned by digest, and debian13 rather than debian12: the bookworm image ships
# an openssl carrying one CRITICAL and five HIGH advisories that Google had not
# rebuilt away, and trixie's is past them. The pin only works because
# `.github/dependabot.yml` already tracks the `docker` ecosystem — Dependabot
# updates an ALREADY-pinned digest and does not add one to a bare reference.
# The measurements, the glibc-direction reading and what the CI smoke proves:
# docs/deployment/base-images.md
FROM gcr.io/distroless/nodejs26-debian13@sha256:13e3ac17e2911d238622fea7808a7a161ba6b33a41e542ded6e399387e1dbc84 AS production
# Debian's libc6 over the image's, before the app and before any USER (the stage above).
COPY --from=libc6-patched /out/ /
WORKDIR /app

# ONE copy of the app. The deploy tree is already the whole runtime: `dist`, its own
# node_modules store, and the manifest. Its root IS the app, which is why the
# CMD below is `dist/index.js` and not `apps/api/dist/index.js`.
COPY --from=build --chown=nonroot:nonroot /prod/api ./

ENV NODE_ENV=production
ENV PORT=3000
ENV NODE_OPTIONS="--max-old-space-size=512"

USER nonroot
EXPOSE 3000

# EXEC FORM, and the brackets are load-bearing. Written as `CMD node -e "..."`
# Docker stores this as CMD-SHELL and runs it through `/bin/sh -c` — and this
# image is distroless, which has no shell at all (`/bin/sh`, `/bin/bash` and
# `/usr/bin/sh` are all absent, measured). The probe then cannot start: Docker
# reports the container `unhealthy` with EMPTY probe output, forever, which is
# what it did. The exec form runs the binary directly, and the path must be
# absolute for the same reason — without a shell there is no PATH lookup.
HEALTHCHECK --interval=30s --timeout=10s --start-period=5s --retries=3 \
  CMD ["/nodejs/bin/node", "-e", "const http=require('http');const req=http.request({host:'localhost',port:3000,path:'/health',timeout:5000},res=>{process.exit(res.statusCode===200?0:1)});req.on('error',()=>process.exit(1));req.end();"]

CMD ["dist/index.js"]
