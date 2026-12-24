/**
 * @file tenantScopedPrisma.ts
 * @description Two additions to the in-memory Prisma double for a suite about Organizations: the
 *              real tenant guard in front of its models, over the context the authentication
 *              guard binds, and the related rows a relation filter reads.
 * @layer infrastructure
 */
import { tenantGuardCheck } from "@infra/prisma/extensions/tenantGuard.js";
import { getSystemContext, getTenantContext } from "../../../src/security/tenantContext.js";
import type { ModelStore } from "./mockPrisma.js";

type Row = Record<string, unknown>;
type Operation = (args: unknown) => Promise<unknown>;

/**
 * @description Puts the real tenant guard in front of every model of a Prisma double, as the
 *   client the application composes has it: a guarded model is read and written in the bound
 *   Organization, and a model outside the guard's list is not touched.
 * @param client - The double, with one object of operations per model
 * @returns The same double, guarded
 */
export function withTenantGuard<TClient extends object>(client: TClient): TClient {
  return new Proxy(client, {
    get(target, model, guarded: unknown) {
      // The composition root installs the guard through `$extends`, which a double cannot run.
      if (model === "$extends") return () => guarded;
      const operations: unknown = Reflect.get(target, model);
      if (typeof model === "symbol" || model.startsWith("$")) return operations;
      if (typeof operations !== "object" || operations === null) return operations;
      return new Proxy(operations, {
        get(delegate, operation) {
          const run: unknown = Reflect.get(delegate, operation);
          if (typeof operation === "symbol" || typeof run !== "function") return run;
          return (args: Row = {}) =>
            tenantGuardCheck(
              { model, operation, args, query: run as Operation },
              { getTenantContext, getSystemContext }
            );
        },
      });
    },
  });
}

/**
 * @description Makes the reads of a store see the rows related to each of its own, under the
 *   relation's name, so that a relation filter matches them.
 * @param store - The store whose reads are joined
 * @param relate - The related rows of one row, keyed by the relation's name
 * @returns The same store
 */
export function joinRows(store: ModelStore<Row>, relate: (row: Row) => Row): ModelStore<Row> {
  const ownRows = store.all.bind(store);
  store.all = () => ownRows().map((row) => ({ ...row, ...relate(row) }));
  return store;
}
