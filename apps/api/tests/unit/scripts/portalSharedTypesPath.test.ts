/**
 * @file portalSharedTypesPath.test.ts
 * @description No `paths` entry of a portal's tsconfig names a declaration file. Turbopack resolves an
 *              import through those entries and compiles a declaration file to nothing, so every value
 *              the portal imports through one is `undefined` while the type check still passes.
 * @layer infrastructure
 */
import { join, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "../../../../..");

/** The `paths` of a portal's own tsconfig. */
function pathsOf(portal: string): Record<string, string[]> {
  const file = join(ROOT, "apps", portal, "tsconfig.json");
  const { config, error } = ts.readConfigFile(file, ts.sys.readFile);
  if (error !== undefined) throw new Error(`${file} does not parse`);
  return config.compilerOptions.paths;
}

describe.each(["admin", "client"])("the paths of the %s portal", (portal) => {
  it("take the shared package from its compiled entry, and name no declaration file", () => {
    const paths = pathsOf(portal);

    expect(paths["@shared/types"]).toEqual(["../../packages/shared/dist/index.js"]);
    expect(
      Object.values(paths)
        .flat()
        .filter((target) => target.endsWith(".d.ts"))
    ).toEqual([]);
  });
});
