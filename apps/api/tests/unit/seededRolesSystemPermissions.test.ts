/**
 * @file seededRolesSystemPermissions.test.ts
 * @description Pins which system permissions the development seed gives the `ADMIN` and `SUPPORT`
 *   roles, and holds the copy of those roles the suites seed their stores with
 *   (`helpers/seedSystemRoles.ts`) to the same answer: `ADMIN` monitors the system and does not
 *   configure it, `SUPPORT` does neither. The seed (`infra/prisma/seed.ts`) is read as text,
 *   because it is a script that writes a database when it is loaded.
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

/** The permissions the seed's text gives the role of that name, in the order it lists them. */
const seededPermissionsOf = (roleName: string): string[] => {
  const role = new RegExp(`name: "${roleName}",[\\s\\S]*?permissions: \\[([\\s\\S]*?)\\]`).exec(
    readFileSync(SEED, "utf8")
  );
  return [...(role?.[1] ?? "").matchAll(/"([^"]+)"/g)].map((match) => match[1] ?? "");
};

/** The permissions the suites' helper gives the role of that name. */
const helperPermissionsOf = (roleName: string): string[] => {
  const { stores } = createMockPrismaModule();
  seedSystemRoles(stores);
  return [...stores.rolePermission.data.values()]
    .filter((row) => row["roleId"] === getRoleId(roleName))
    .map((row) => String(row["permission"]));
};

/** The system permissions among them, sorted. */
const systemOnly = (permissions: readonly string[]): string[] =>
  permissions.filter((permission) => permission.startsWith("system:")).sort();

describe("the system permissions of the seeded roles", () => {
  it.each<[string, string[]]>([
    ["ADMIN", ["system:monitor"]],
    ["SUPPORT", []],
  ])("gives %s exactly %j, in the seed and in the suites' copy of it", (roleName, expected) => {
    const seeded = seededPermissionsOf(roleName);
    const copied = helperPermissionsOf(roleName);

    expect(seeded[0]).toBe("user:read");
    expect(systemOnly(seeded)).toStrictEqual(expected);
    expect(systemOnly(copied)).toStrictEqual(expected);
  });
});
