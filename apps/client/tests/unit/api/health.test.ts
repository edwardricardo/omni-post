/**
 * @file health.test.ts
 * @description Pins the client container's liveness contract. This route was
 *              ABSENT while both portal Dockerfiles' HEALTHCHECK requested it,
 *              so every client container reported `unhealthy` for its whole life.
 *              The HEALTHCHECK is the route's only consumer and it is never
 *              exercised in CI, so without this test any App Router change that
 *              renames the path, drops the export, or turns the handler static
 *              reproduces that exact defect with no failing signal until deploy.
 * @layer infrastructure
 */

import { describe, it, expect } from "vitest";

import { GET, dynamic } from "../../../app/api/health/route";

describe("GET /api/health (client liveness)", () => {
  // The handler is called without `await` on purpose. A liveness probe that calls the backend turns
  // that backend's outage into a restart loop of portals that serve correctly, and an awaited call
  // forces the handler to be `async`: it would then return a Promise, which has no status to read.
  it("returns 200, which is the only status the Dockerfile HEALTHCHECK accepts", async () => {
    const response = GET();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      status: "ok",
      service: "omnipost-client",
    });
  });

  it("is never prerendered, so a stopped process cannot answer from disk", () => {
    expect(dynamic).toBe("force-dynamic");
  });
});
