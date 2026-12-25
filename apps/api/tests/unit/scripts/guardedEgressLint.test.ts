/**
 * @file guardedEgressLint.test.ts
 * @description Pins the lint block that keeps every outgoing request of the servers on the guarded
 *   `fetch` of `@packages/egress`: which files it reads, each way around it that it refuses, and
 *   what it leaves alone. Each case lints one fixture source through the ESLint Node API with the
 *   repository's own configuration, under a path no file of the repository holds.
 * @layer infrastructure
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { findMonorepoRoot } from "@packages/vitest-shared";
import { describe, expect, it } from "vitest";

const REPO_ROOT = findMonorepoRoot(path.dirname(fileURLToPath(import.meta.url)));
const eslint = new ESLint({ cwd: REPO_ROOT });

/** A server file outside the type-aware block, whose parser reads only files that exist. */
const SERVER_FILE = "apps/api/src/zzFixture.ts";
const REQUEST = 'export const answer = await fetch("https://example.com/");\n';

/**
 * @description Lints one source as if it were the file and keeps what this block reports.
 * @param file - The path, from the repository root, the source is linted under
 * @param source - The text of the file
 * @returns The line of each report, in order
 * @throws {Error} When ESLint cannot parse the source, so an empty answer always means no report
 */
async function reportedLines(file: string, source: string): Promise<number[]> {
  const [result] = await eslint.lintText(source, { filePath: path.join(REPO_ROOT, file) });
  if (result === undefined || result.fatalErrorCount > 0) {
    throw new Error(`ESLint did not read ${file}: ${JSON.stringify(result?.messages)}`);
  }
  return result.messages
    .filter(({ message }) => message.includes("guardedFetch of @packages/egress"))
    .map((message) => message.line);
}

describe("the lint block of the servers' outgoing requests", () => {
  it.each([
    "apps/api/src/zzFixture.ts",
    "apps/api/src/integrations/zzFixture.ts",
    "apps/workers/src/zzFixture.ts",
    "packages/adapters/storage-s3/src/zzFixture.ts",
    "packages/api-common/src/zzFixture.ts",
    "packages/core/settings/src/zzFixture.ts",
    "packages/monitoring/health-checks/src/zzFixture.ts",
    "packages/observability/logger/src/zzFixture.ts",
    "packages/providers/x/src/features/zzFixture.ts",
    "packages/shared/src/zzFixture.ts",
    "packages/api-errors/src/zzFixture.ts",
    "packages/i18n/src/zzFixture.ts",
    "packages/one-added-tomorrow/src/zzFixture.ts",
    "infra/prisma/src/zzFixture.ts",
    "apps/api/scripts/zzFixture.ts",
  ])("reads %s", async (file) => {
    expect(await reportedLines(file, REQUEST)).toEqual([1]);
  });

  it.each([
    ["the platform's fetch as a value", "export const send = fetch;\n"],
    ["an event stream", 'export const s = new EventSource("https://example.com/");\n'],
    [
      "a module that sends datagrams",
      'import { createSocket } from "node:dgram";\nexport const s = createSocket;\n',
    ],
    [
      "undici by a path inside it",
      'import { request } from "undici/index.js";\nexport const s = request;\n',
    ],
    [
      "the guard's own parts, which take another policy",
      'import { createGuardedFetch } from "../../../packages/egress/src/guardedFetch.js";\nexport const s = createGuardedFetch;\n',
    ],
    ["fetch through globalThis", 'export const a = globalThis.fetch("https://example.com/");\n'],
    ["fetch through global", 'export const a = global.fetch("https://example.com/");\n'],
    ["fetch by a computed name", 'export const send = globalThis["fetch"];\n'],
    ["fetch taken apart from globalThis", "export const { fetch: send } = globalThis;\n"],
    ["a socket of its own", 'export const ws = new WebSocket("wss://example.com/");\n'],
    ["undici", 'import { request } from "undici";\nexport const send = request;\n'],
    ["node:http", 'import { request } from "node:http";\nexport const send = request;\n'],
    ["https", 'import https from "https";\nexport const send = https.get;\n'],
    ["node:net", 'import { connect } from "node:net";\nexport const open = connect;\n'],
    ["node:tls", 'import tls from "node:tls";\nexport const open = tls.connect;\n'],
    ["axios", 'import axios from "axios";\nexport const send = axios.get;\n'],
  ])("refuses %s", async (_way, source) => {
    expect(await reportedLines(SERVER_FILE, source)).toEqual([1]);
  });

  it.each([
    [
      "the guarded fetch",
      'import { guardedFetch } from "@packages/egress";\nexport const a = guardedFetch("https://example.com/");\n',
    ],
    [
      "a server and the types of a request",
      'import { createServer, STATUS_CODES, type IncomingMessage } from "node:http";\nimport type { Socket } from "node:net";\nexport const x = [createServer, STATUS_CODES] as const;\nexport type Y = IncomingMessage | Socket;\n',
    ],
    [
      "a method of another object named fetch",
      "export const a = (repository: { fetch(): number }) => repository.fetch();\n",
    ],
  ])("leaves %s alone", async (_what, source) => {
    expect(await reportedLines(SERVER_FILE, source)).toEqual([]);
  });

  it("keeps the shared kernel's own restriction beside this one", async () => {
    const [result] = await eslint.lintText("export const a = [Buffer, fetch];\n", {
      filePath: path.join(REPO_ROOT, "packages/shared/src/zzFixture.ts"),
    });

    const restricted = result?.messages.filter(({ ruleId }) => ruleId === "no-restricted-globals");
    expect(restricted?.map(({ message }) => message.match(/'(\w+)'/)?.[1])).toEqual([
      "Buffer",
      "fetch",
    ]);
  });

  it.each([
    "apps/client/lib/zzFixture.ts",
    "apps/admin/app/zzFixture.tsx",
    "packages/ui/src/zzFixture.tsx",
    "packages/observability/browser-logger/src/zzFixture.ts",
    "packages/egress/src/zzFixture.ts",
    "apps/api/tests/unit/zzFixture.test.ts",
  ])("leaves %s alone", async (file) => {
    expect(await reportedLines(file, REQUEST)).toEqual([]);
  });
});
