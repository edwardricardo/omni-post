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
import { UNSAVED_ROW_STATES, makeIpAllowlistFixture } from "../helpers/ipAllowlistFixture.js";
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

/** The one line of the command that turned the list off. */
const TURNED_OFF =
  "The IP allowlist is off and keeps its entries: the API applies it from its next request.\n";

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
  const suiteStartedAt = new Date();

  before(async () => {
    app = await createApp();
    await app.ready();
    const administrator = await administrators.create("SUPER_ADMIN");
    administratorId = administrator.id;
    session = await administrators.signIn(app, administrator);
  });

  beforeEach(async () => {
    startedAt = new Date();
    await allowlist.begin("as the seed leaves it");
  });

  after(async () => {
    await allowlist.restore();
    await app?.close();
    await prisma.auditLog.deleteMany({
      where: { action: "IP_ALLOWLIST_TURNED_OFF", createdAt: { gte: suiteStartedAt } },
    });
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

  for (const state of UNSAVED_ROW_STATES) {
    describe(`from the row ${state}`, () => {
      beforeEach(() => allowlist.begin(state));

      it("saves another setting, and a second one after it", async () => {
        const first = await send("PUT", OFFICE, { require2FA: true });
        const second = await send("PUT", OFFICE, { maxLoginAttempts: 7 });

        assert.deepEqual([first.status, second.status], [200, 200]);
        const { body } = await send("GET", OFFICE);
        const { require2FA, maxLoginAttempts } = body.data as Record<string, unknown>;
        assert.deepEqual(
          { require2FA, maxLoginAttempts },
          { require2FA: true, maxLoginAttempts: 7 }
        );
      });

      it("turns the list on with the author's address, and answers the settings as stored", async () => {
        const saved = await send("PUT", OFFICE, {
          ipAllowlistEnabled: true,
          ipAllowlist: [OFFICE_RANGE],
        });

        assert.equal(saved.status, 200);
        assert.deepEqual((saved.body.data as { ipAllowlist: unknown }).ipAllowlist, [OFFICE_RANGE]);
        assert.deepEqual(await allowlist.read(), {
          ipAllowlistEnabled: true,
          ipAllowlist: [OFFICE_RANGE],
        });
      });
    });
  }

  it("saves over a row whose time of change has more precision than the client reads", async () => {
    await prisma.$executeRaw`
      UPDATE "SecuritySettings" SET "updatedAt" = '2026-01-01T00:00:00.123456Z'`;

    assert.equal((await send("PUT", OFFICE, { require2FA: true })).status, 200);
  });

  it("gives each save a later version, though the stored one is ahead of the clock", async () => {
    const ahead = new Date(Date.now() + 86_400_000);
    await prisma.securitySettings.updateMany({ data: { updatedAt: ahead } });

    const first = await send("PUT", OFFICE, { require2FA: true });
    const afterFirst = await prisma.securitySettings.findFirstOrThrow();
    const second = await send("PUT", OFFICE, { require2FA: false });
    const afterSecond = await prisma.securitySettings.findFirstOrThrow();

    assert.deepEqual([first.status, second.status], [200, 200]);
    assert.ok(afterFirst.updatedAt > ahead, "the first save must leave a later version");
    assert.ok(afterSecond.updatedAt > afterFirst.updatedAt, "and so must the second");
  });

  it("refuses a number outside its policy's range and stores nothing", async () => {
    const before = await prisma.securitySettings.findFirst();

    const answers = [];
    for (const changes of [
      { sessionTimeoutMinutes: 14 },
      { sessionTimeoutMinutes: 10_081 },
      { maxLoginAttempts: 2 },
      { maxLoginAttempts: 21 },
      { passwordMinLength: 5 },
      { passwordMinLength: 129 },
    ]) {
      answers.push((await send("PUT", OFFICE, changes)).status);
    }

    assert.deepEqual(answers, [400, 400, 400, 400, 400, 400]);
    assert.deepEqual(await prisma.securitySettings.findFirst(), before);
  });

  for (const [what, turnOn] of [
    ["was never given an entry", () => allowlist.turnOn()],
    ["is empty", () => allowlist.write({ ipAllowlistEnabled: true, ipAllowlist: [] })],
  ] as const) {
    it(`admits nobody while the list is on and ${what}, and the command turns it off`, async () => {
      await turnOn();
      const whileOn = await send("GET", OFFICE);

      const command = await runCommand();
      const onceOff = await send("GET", OFFICE);

      assert.equal(whileOn.status, 403);
      assert.deepEqual(command, { code: 0, stdout: TURNED_OFF, stderr: "" });
      assert.equal(onceOff.status, 200);
    });
  }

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

  it("refuses a list past its bounds before it reads any entry", async () => {
    const tooMany = await send("PUT", OFFICE, { ipAllowlist: Array(501).fill(OFFICE) });
    const tooLong = await send("PUT", OFFICE, { ipAllowlist: ["1".repeat(65)] });
    const atBound = await send("PUT", OFFICE, { ipAllowlist: Array(500).fill(OFFICE) });

    assert.deepEqual(
      [tooMany.status, tooMany.body.error, tooLong.status, tooLong.body.error, atBound.status],
      [400, "VALIDATION_ERROR", 400, "VALIDATION_ERROR", 200]
    );
  });

  it("refuses an entry that is neither an address nor a range, and answers its position", async () => {
    const refused = await send("PUT", OFFICE, { ipAllowlist: [OFFICE, "10.0.0.0/33"] });

    assert.equal(refused.status, 422);
    assert.equal(refused.body.code, "IP_ALLOWLIST_ENTRY_INVALID");
    assert.deepEqual(refused.body.params, { position: 2 });
  });

  // Each first save leaves the list on and covering its author. The second, which reads the list
  // while it is off, replaces it with one that covers neither.
  for (const [what, prepare, turnsOn] of [
    [
      "a list was saved",
      () => allowlist.write({ ipAllowlistEnabled: false, ipAllowlist: [OFFICE] }),
      { ipAllowlistEnabled: true },
    ],
    [
      "no list was ever saved",
      () => allowlist.begin("as the seed leaves it"),
      { ipAllowlistEnabled: true, ipAllowlist: [OFFICE] },
    ],
  ] as const) {
    it(`never leaves a list on that covers neither of two saves made at once, when ${what}`, async () => {
      const wrong: unknown[] = [];
      for (let round = 0; round < ROUNDS; round += 1) {
        await prepare();

        const answers = await Promise.all([
          send("PUT", OFFICE, turnsOn),
          send("PUT", ELSEWHERE, { ipAllowlist: [NOBODY] }),
        ]);

        const statuses = answers.map(({ status }) => status);
        const stored = await allowlist.read();
        const coversItsAuthor = !stored?.ipAllowlistEnabled || stored.ipAllowlist.includes(OFFICE);
        const answered =
          statuses.includes(200) &&
          statuses.every((status) => [200, 403, 409, 422].includes(status));
        if (!coversItsAuthor || !answered) wrong.push({ statuses, stored });
      }

      assert.deepEqual(wrong, []);
    });
  }

  it("is turned off by the command, run as an operator runs it, and prints one line", async () => {
    await allowlist.write({ ipAllowlistEnabled: true, ipAllowlist: [LOOPBACK, OFFICE_RANGE] });
    const whileOn = await send("GET", ELSEWHERE);

    const first = await runCommand();
    const onceOff = await send("GET", ELSEWHERE);
    const second = await runCommand();

    assert.equal(whileOn.status, 403);
    assert.deepEqual(first, {
      code: 0,
      stdout: TURNED_OFF,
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
