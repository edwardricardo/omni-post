/**
 * @file requestIdentityLint.test.ts
 * @description Pins the lint block that keeps who acts, and for which Organization, out of the
 *   requests of the API: which files it reads, each way of taking an identity from a request that
 *   it refuses, and what it leaves alone. Each case lints one fixture source through the ESLint
 *   Node API with the repository's own configuration, under a path no file of the repository holds.
 * @layer infrastructure
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { findMonorepoRoot } from "@packages/vitest-shared";
import { describe, expect, it } from "vitest";

const REPO_ROOT = findMonorepoRoot(path.dirname(fileURLToPath(import.meta.url)));
const eslint = new ESLint({ cwd: REPO_ROOT });

/** A file of the API outside the type-aware block, whose parser reads only files that exist. */
const API_FILE = "apps/api/src/zzFixture.ts";
const BODY = "export const BodySchema = z.object({ authorId: z.string().uuid() });\n";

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
    .filter(({ message }) => message.includes("come from the session"))
    .map((message) => message.line);
}

describe("the lint block of the identity in a request", () => {
  it.each([API_FILE, "apps/api/src/comments/zzFixture.ts", "apps/api/src/admin/zzFixture.ts"])(
    "reads %s",
    async (file) => {
      expect(await reportedLines(file, BODY)).toEqual([1]);
    }
  );

  it.each([
    ["the account in a body", "export const S = z.object({ accountId: IdSchema });\n"],
    ["an optional identity", "export const S = z.object({ userId: IdSchema.optional() });\n"],
    ["an identity added to a schema", "export const S = Base.extend({ editorId: IdSchema });\n"],
    ["a strict object", "export const S = z.strictObject({ reviewerId: IdSchema });\n"],
    [
      "a query inside a request schema",
      "export const S = z.object({ query: z.object({ actorId: IdSchema }) });\n",
    ],
    ["a read of the body", "export const who = (request) => request.body.createdById;\n"],
    [
      "a query whose schema is named after its parameters",
      "export const ListQueryParamsSchema = z.object({ accountId: IdSchema });\n",
    ],
    [
      "a read of a cast body",
      "export const who = (request) => (request.body as Body).accountId;\n",
    ],
    ["a read by a computed name", 'export const who = (request) => request.body["authorId"];\n'],
    ["a header", 'export const who = (request) => request.headers["x-account-id"];\n'],
    ["a read of the query", "export const who = (request) => request.query.accountId;\n"],
    [
      "a body taken apart",
      "export function who(request) {\n  const { submitterId } = request.body;\n  return submitterId;\n}\n",
    ],
  ])("refuses %s", async (_what, source) => {
    expect(await reportedLines(API_FILE, source)).toHaveLength(1);
  });

  it.each([
    [
      "a path parameter by its schema's name",
      "export const AccountParamsSchema = z.object({ accountId: IdSchema });\n",
    ],
    [
      "a path parameter inside a request schema",
      "export const S = z.object({ params: z.object({ userId: IdSchema }) });\n",
    ],
    [
      "who receives",
      "export const S = z.object({ assigneeId: IdSchema, recipientId: IdSchema });\n",
    ],
    ["another header", 'export const from = (request) => request.headers["user-agent"];\n'],
    ["the session", "export const who = (request) => request.customerUser.accountId;\n"],
    ["an object that is no schema", "export const row = { accountId: principal.accountId };\n"],
  ])("leaves alone %s", async (_what, source) => {
    expect(await reportedLines(API_FILE, source)).toEqual([]);
  });

  it("does not read a test", async () => {
    expect(await reportedLines("apps/api/tests/unit/zzFixture.test.ts", BODY)).toEqual([]);
  });
});
