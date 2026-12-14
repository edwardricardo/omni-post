/**
 * @file index.ts
 * @description Barrel of the built-in Platform adapters. A composition root builds them with
 *   `createBuiltInAdapters({ logger })`.
 * @layer infrastructure
 */

export { createBuiltInAdapters } from "./builtInAdapters.js";
