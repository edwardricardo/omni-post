/**
 * @file index.ts
 * @description The outgoing requests of the servers. Only the guarded `fetch` leaves this package:
 *              the policy it is built over is no caller's to choose.
 * @layer infrastructure
 */
export { guardedFetch } from "./guardedFetch.js";
