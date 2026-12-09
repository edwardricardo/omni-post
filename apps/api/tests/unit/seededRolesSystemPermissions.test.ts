/**
 * @file seededRolesSystemPermissions.test.ts
 * @description Pins which system permissions the development seed gives the `ADMIN` and `SUPPORT`
 *   roles, and holds the copy of those roles the suites seed their stores with
 *   (`helpers/seedSystemRoles.ts`) to the same answer: `ADMIN` monitors the system and does not
 *   configure it, `SUPPORT` does neither. The seed (`infra/prisma/seed.ts`) is read as text,
 *   because it is a script that writes a database when it is loaded; a case holds the form of the
 *   lists that reading depends on, so a permission written in another form cannot pass unread.
 * @layer infrastructure
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findMonorepoRoot } from "@packages/vitest-shared";
import { describe, expect, it } from "vitest";
import { createMockPrismaModule } from "./helpers/mockPrisma.js";
import { getRoleId, seedSystemRoles } from "./helpers/seedSystemRoles.js";

const SEED = path.join(
  findMonorepoRoot(path.dirname(fileURLToPath(import.meta.url))),
  "infra/prisma/seed.ts"
);

/** Each role with the system permissions it holds, sorted. */
const ROLES: [string, string[]][] = [
  ["ADMIN", ["system:monitor"]],
  ["SUPPORT", []],
];

/**
 * A list of double-quoted literals separated by commas and nothing else: no constant, spread, other
 * quote or nested list. Every repetition starts at a comma, so no run of white space can belong to
 * two of them and no input makes the match backtrack exponentially.
 */
const QUOTED_LITERALS_ALONE = /^\s*"[^"]+"(?:\s*,\s*"[^"]+")*\s*(?:,\s*)?$/;

/**
 * The text between the brackets of the `permissions` list the seed gives the role of that name. The
 * list is looked for before the next role's name, so a role with no list of its own is not read
 * with the list of the role that follows it.
 */
const seededPermissionListOf = (roleName: string): string => {
  const list = new RegExp(
    `name: "${roleName}",(?:(?!name: ")[\\s\\S])*?permissions: \\[([\\s\\S]*?)\\]`
  ).exec(readFileSync(SEED, "utf8"))?.[1];
  if (list === undefined) {
    throw new Error(`infra/prisma/seed.ts holds no permissions list for the role ${roleName}`);
  }
  return list;
};

/** The permissions a list names as double-quoted literals, in its order. */
const quotedIn = (list: string): string[] =>
  [...list.matchAll(/"([^"]+)"/g)].map((match) => match[1] ?? "");

/** The permissions the suites' helper gives the role of that name. */
const helperPermissionsOf = (roleName: string): string[] => {
  const { stores } = createMockPrismaModule();
  seedSystemRoles(stores);
  const permissions = [...stores.rolePermission.data.values()]
    .filter((row) => row["roleId"] === getRoleId(roleName))
    .map((row) => String(row["permission"]));
  if (permissions.length === 0) {
    throw new Error(`helpers/seedSystemRoles.ts seeds no permission for the role ${roleName}`);
  }
  return permissions;
};

/** The system permissions among them, sorted. */
const systemOnly = (permissions: readonly string[]): string[] =>
  permissions.filter((permission) => permission.startsWith("system:")).sort();

describe("the system permissions of the seeded roles", () => {
  it.each(ROLES.map(([roleName]) => roleName))(
    "writes the permissions of %s in the seed as double-quoted literals alone",
    (roleName) => {
      const list = seededPermissionListOf(roleName);

      // The case below reads quoted literals: a permission given through a constant, a spread,
      // another kind of quote or a nested list would be one it cannot see.
      expect(list).toMatch(QUOTED_LITERALS_ALONE);
    }
  );

  it.each(ROLES)(
    "gives %s exactly %j, in the seed and in the suites' copy of it",
    (roleName, expected) => {
      const seeded = quotedIn(seededPermissionListOf(roleName));
      const copied = helperPermissionsOf(roleName);

      expect(systemOnly(seeded)).toStrictEqual(expected);
      expect(systemOnly(copied)).toStrictEqual(expected);
    }
  );
});
