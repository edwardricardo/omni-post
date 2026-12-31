/**
 * @file ipAllowlistSave.integration.test.ts
 * @description The IP allowlist from the portal's save to its effect and to the operator's way
 *              out, against the running application and a real database: a save that would leave
 *              its own author outside the list is refused with the address the API saw, of two
 *              saves at once no list is left on that covers neither, only a role that may
 *              configure the system saves it, and a change made in one process is applied by
 *              another on its next request.
 *              Requires Postgres and Redis up (`pnpm db:up`).
 * @layer infrastructure
 */
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "@infra/prisma";
import { createApp } from "../../../src/index.js";
import {
  makeAdministratorFixtures,
  type AdministratorSession,
} from "../helpers/administratorFixtures.js";
import { makeIpAllowlistFixture } from "../helpers/ipAllowlistFixture.js";
import { startSecondApiInstance } from "../helpers/secondApiInstance.js";
import {
  assertSeedChannelConfigured,
  createSeedPrismaClient,
} from "../helpers/seedPrismaClient.js";

// Module scope on purpose: a missing seed channel aborts the file before any test is registered.
assertSeedChannelConfigured();

const API_DIR = fileURLToPath(new URL("../../..", import.meta.url));

const LOOPBACK = "127.0.0.1";
const OFFICE = "192.0.2.40";
const OFFICE_RANGE = "192.0.2.0/24";
const ELSEWHERE = "203.0.113.9";
const NOBODY = "198.51.100.1";
const SETTINGS = "/admin/compliance/settings/security";

/** How many times the race is run: each round starts both saves in the same turn. */
const ROUNDS = 25;

describe("Saving the IP allowlist (integration)", () => {
  const prisma: PrismaClient = createSeedPrismaClient();
  const administrators = makeAdministratorFixtures(prisma);
  const allowlist = makeIpAllowlistFixture(prisma);
  let app: FastifyInstance;
  let administratorId: string;
  let session: AdministratorSession;
  let startedAt: Date;

  before(async () => {
    app = await createApp();
    await app.ready();
    const administrator = await administrators.create("SUPER_ADMIN");
    administratorId = administrator.id;
    session = await administrators.signIn(app, administrator);
  });

  beforeEach(async () => {
    startedAt = new Date();
    await allowlist.write({ ipAllowlistEnabled: false, ipAllowlist: [] });
  });

  after(async () => {
    await allowlist.restore();
    await app?.close();
    await prisma.auditLog.deleteMany({ where: { action: "IP_ALLOWLIST_TURNED_OFF" } });
    await administrators.remove();
    await prisma.$disconnect();
  });

  /** One request of an administrator, from an address. */
  async function send(
    method: "GET" | "PUT",
    from: string,
    payload?: Record<string, unknown>,
    as: AdministratorSession = session
  ) {
    const res = await app.inject({
      method,
      url: SETTINGS,
      remoteAddress: from,
      headers: {
        authorization: `Bearer ${as.accessToken}`,
        "x-csrf-token": as.csrfToken,
      },
      ...(payload !== undefined && { payload }),
    });
    return { status: res.statusCode, body: res.json() as Record<string, unknown> };
  }

  /** The command as its script runs it, in a process whose environment sets no log level. */
  async function runCommand(): Promise<{ code: number; stdout: string; stderr: string }> {
    const { LOG_LEVEL: _unset, ...env } = process.env;
    return new Promise((resolve) => {
      execFile(
        process.execPath,
        ["--conditions", "development", "--import", "tsx", "src/cli/turnOffIpAllowlist.ts"],
        { cwd: API_DIR, env, timeout: 60_000 },
        (error, stdout, stderr) =>
          resolve({ code: error === null ? 0 : Number(error.code ?? -1), stdout, stderr })
      );
    });
  }

  it("turns the list on for its author, and the next request from elsewhere is refused", async () => {
    const saved = await send("PUT", OFFICE, {
      ipAllowlistEnabled: true,
      ipAllowlist: [OFFICE_RANGE],
    });

    assert.equal(saved.status, 200);
    assert.equal((await send("GET", OFFICE)).status, 200);
    assert.equal((await send("GET", ELSEWHERE)).status, 403);
    const records = await prisma.auditLog.findMany({
      where: { action: "SECURITY_SETTINGS_UPDATED", userId: administratorId },
      select: { actorType: true, resource: true, details: true },
      orderBy: { createdAt: "desc" },
      take: 1,
    });
    assert.deepEqual(records, [
      {
        actorType: "ADMIN",
        resource: "security_settings",
        details: {
          category: "SECURITY",
          severity: "MEDIUM",
          ipAllowlistEnabled: true,
          ipAllowlist: [OFFICE_RANGE],
        },
      },
    ]);
  });

  it("refuses to turn it on without the author's address, and answers the address it saw", async () => {
    const refused = await send("PUT", OFFICE, {
      ipAllowlistEnabled: true,
      ipAllowlist: [NOBODY],
    });

    assert.equal(refused.status, 422);
    assert.equal(refused.body.code, "IP_ALLOWLIST_EXCLUDES_CALLER");
    assert.deepEqual(refused.body.params, { address: OFFICE });
    assert.deepEqual(await allowlist.read(), { ipAllowlistEnabled: false, ipAllowlist: [] });
  });

  it("refuses an entry that is neither an address nor a range, and answers its position", async () => {
    const refused = await send("PUT", OFFICE, { ipAllowlist: [OFFICE, "10.0.0.0/33"] });

    assert.equal(refused.status, 422);
    assert.equal(refused.body.code, "IP_ALLOWLIST_ENTRY_INVALID");
    assert.deepEqual(refused.body.params, { position: 2 });
  });

  it("never leaves a list on that covers neither of two saves made at once", async () => {
    const leftOut: unknown[] = [];
    const statuses = new Set<number>();
    for (let round = 0; round < ROUNDS; round += 1) {
      await allowlist.write({ ipAllowlistEnabled: false, ipAllowlist: [OFFICE] });

      // The first turns on the stored list, which covers it; the second replaces that list, still
      // off as it read it, with one that covers neither.
      const answers = await Promise.all([
        send("PUT", OFFICE, { ipAllowlistEnabled: true }),
        send("PUT", ELSEWHERE, { ipAllowlist: [NOBODY] }),
      ]);

      for (const { status } of answers) statuses.add(status);
      const stored = await allowlist.read();
      if (stored?.ipAllowlistEnabled && !stored.ipAllowlist.includes(OFFICE)) leftOut.push(stored);
    }

    assert.deepEqual(leftOut, []);
    assert.deepEqual(
      [...statuses].filter((status) => ![200, 403, 409, 422].includes(status)),
      []
    );
  });

  it("is turned off by the command, run as an operator runs it, and prints one line", async () => {
    await allowlist.write({ ipAllowlistEnabled: true, ipAllowlist: [LOOPBACK, OFFICE_RANGE] });
    const whileOn = await send("GET", ELSEWHERE);

    const first = await runCommand();
    const onceOff = await send("GET", ELSEWHERE);
    const second = await runCommand();

    assert.equal(whileOn.status, 403);
    assert.deepEqual(first, {
      code: 0,
      stdout:
        "The IP allowlist is off and keeps its entries (2): the API applies it from its next request.\n",
      stderr: "",
    });
    assert.equal(onceOff.status, 200);
    assert.deepEqual(second, {
      code: 1,
      stdout: "",
      stderr:
        "Refused: The IP allowlist is already off, so nothing was changed\nCode: IP_ALLOWLIST_ALREADY_OFF\n",
    });
    assert.deepEqual(await allowlist.read(), {
      ipAllowlistEnabled: false,
      ipAllowlist: [LOOPBACK, OFFICE_RANGE],
    });
    const records = await prisma.auditLog.findMany({
      where: { action: "IP_ALLOWLIST_TURNED_OFF", createdAt: { gte: startedAt } },
      select: { actorType: true, userId: true, resource: true, details: true },
    });
    assert.deepEqual(records, [
      {
        actorType: "SYSTEM",
        userId: null,
        resource: "security_settings",
        details: { category: "SECURITY", severity: "HIGH", task: "turn-off-ip-allowlist" },
      },
    ]);
  });

  it("is applied by another instance of the API on its next request", async () => {
    const other = await startSecondApiInstance();
    // Its requests come from the loopback address, which the list leaves out.
    const statusThere = async () =>
      (
        await fetch(`${other.origin}/admin/auth/me`, {
          headers: { authorization: `Bearer ${session.accessToken}` },
        })
      ).status;
    try {
      const turnedOn = await send("PUT", OFFICE, {
        ipAllowlistEnabled: true,
        ipAllowlist: [OFFICE_RANGE],
      });
      const whileOn = await statusThere();
      const turnedOff = await send("PUT", OFFICE, { ipAllowlistEnabled: false });
      const onceOff = await statusThere();

      assert.deepEqual([turnedOn.status, whileOn, turnedOff.status, onceOff], [200, 403, 200, 200]);
    } finally {
      await other.stop();
    }
  });

  it("refuses the save to an administrator who only reads the audit log, who still reads the settings", async () => {
    const reader = await administrators.signIn(app, await administrators.create("SUPPORT"));

    const read = await send("GET", OFFICE, undefined, reader);
    const refused = await send("PUT", OFFICE, { ipAllowlist: [OFFICE], require2FA: true }, reader);

    assert.equal(read.status, 200);
    assert.deepEqual(
      [refused.status, refused.body.error],
      [403, { code: "PERMISSION_DENIED", message: "Required permissions: system:configure" }]
    );
    assert.deepEqual(await allowlist.read(), { ipAllowlistEnabled: false, ipAllowlist: [] });
  });
});
