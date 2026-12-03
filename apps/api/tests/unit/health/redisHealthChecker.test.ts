/**
 * @file redisHealthChecker.test.ts
 * @description Pins what `RedisHealthChecker.check` asks Redis and how it grades the answers. The
 *              readiness and detailed health routes run the same checker on one client, and a
 *              deployment runs it in every pod against one Redis, so two checks can start in the
 *              same millisecond: each must still read back the test key it wrote. The key lives
 *              under the `health_check:` prefix, apart from every application key, and carries an
 *              expiry, so a check that dies between its write and its delete leaves nothing that
 *              lasts. The double keeps a real key-value store in memory and opens no socket.
 * @layer infrastructure
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { RedisHealthChecker } from "@monitoring/health-checks";

/** A command the checker sends, by the name a case orders it by. */
type Command = "ping" | "set" | "get" | "del" | "info";

/** One SET the double received. */
interface Write {
  readonly key: string;
  readonly value: string;
  readonly expiry: readonly [string, number];
}

/** A command waiting for its turn, and what running it does. */
interface Pending {
  readonly command: Command;
  readonly run: () => void;
}

/**
 * A Redis double over a real key-value store. While `order` lasts, a command runs only when it is
 * the next one `order` names, the commands of one name in the order they arrived; once `order`
 * runs out, each command runs as it arrives.
 */
interface RedisDouble {
  readonly order: readonly Command[];
  readonly store: Map<string, string>;
  readonly writes: Write[];
  ping(): Promise<string>;
  set(key: string, value: string, expiryMode: "EX", seconds: number): Promise<"OK">;
  get(key: string): Promise<string | null>;
  del(key: string): Promise<number>;
  info(): Promise<string>;
}

/** The class, by name, that ioredis rejects a command the server refuses with. */
class ReplyError extends Error {}

/** The fields of INFO the checker reads. */
interface InfoFields {
  readonly version: string;
  readonly connectedClients: string;
  readonly usedMemory: string;
  readonly maxMemory: string;
}

/** The text of INFO, its sections and lines as Redis separates them. */
function makeInfo(overrides: Partial<InfoFields> = {}): string {
  const fields: InfoFields = {
    version: "7.2.4",
    connectedClients: "3",
    usedMemory: "1048576",
    maxMemory: "4194304",
    ...overrides,
  };
  return [
    "# Server",
    `redis_version:${fields.version}`,
    "# Clients",
    `connected_clients:${fields.connectedClients}`,
    "# Memory",
    `used_memory:${fields.usedMemory}`,
    `maxmemory:${fields.maxMemory}`,
    "",
  ].join("\r\n");
}

/** A Redis double that answers every command at once, unless `overrides` sets an order. */
function makeRedis(overrides: Partial<RedisDouble> = {}): RedisDouble {
  const order = overrides.order ?? [];
  const store = new Map<string, string>();
  const writes: Write[] = [];
  const pending: Pending[] = [];
  let turn = 0;

  const drain = (): void => {
    for (;;) {
      const next = order[turn];
      const index =
        next === undefined ? 0 : pending.findIndex((waiting) => waiting.command === next);
      const ready = pending[index];
      if (ready === undefined) return;
      pending.splice(index, 1);
      if (next !== undefined) turn += 1;
      ready.run();
    }
  };

  const send = <T>(command: Command, apply: () => T): Promise<T> =>
    new Promise<T>((resolve) => {
      pending.push({ command, run: () => resolve(apply()) });
      drain();
    });

  return {
    order,
    store,
    writes,
    ping: () => send("ping", () => "PONG"),
    set: (key, value, expiryMode, seconds) =>
      send("set", () => {
        store.set(key, value);
        writes.push({ key, value, expiry: [expiryMode, seconds] });
        return "OK" as const;
      }),
    get: (key) => send("get", () => store.get(key) ?? null),
    del: (key) => send("del", () => (store.delete(key) ? 1 : 0)),
    info: () => send("info", () => makeInfo()),
    ...overrides,
  };
}

describe("RedisHealthChecker", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-03T06:47:00.263Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns healthy for both checks when two checks of one millisecond interleave and the first deletes its key before the second reads", async () => {
    // One client sends a check's next command only once its previous one is answered, and Redis
    // answers in the order it receives, so with one check a step ahead of the other the commands
    // reach Redis in this order: the first check's DEL lands between the second's SET and GET.
    const redis = makeRedis({ order: ["ping", "set", "ping", "get", "set", "del", "get"] });
    const checker = new RedisHealthChecker(redis);

    const results = await Promise.all([checker.check(), checker.check()]);

    expect(results.map(({ status, message }) => ({ status, message }))).toEqual([
      { status: "healthy", message: "Redis is healthy" },
      { status: "healthy", message: "Redis is healthy" },
    ]);
  });

  it("returns unhealthy with the message Redis connection failed when PING does not answer PONG", async () => {
    const redis = makeRedis({ ping: async () => "LOADING" });

    const result = await new RedisHealthChecker(redis).check();

    expect({ status: result.status, message: result.message }).toEqual({
      status: "unhealthy",
      message: "Redis connection failed",
    });
  });

  it("returns unhealthy when the test key reads back another value", async () => {
    const redis = makeRedis({ get: async () => "another_value" });

    const result = await new RedisHealthChecker(redis).check();

    expect({ status: result.status, message: result.message }).toEqual({
      status: "unhealthy",
      message: "Redis connection failed",
    });
  });

  it("returns healthy with the latency, memory, client count and version in its details when every command answers", async () => {
    const result = await new RedisHealthChecker(makeRedis()).check();

    expect(result).toEqual({
      status: "healthy",
      latency: 0,
      message: "Redis is healthy",
      details: {
        responseTime: 0,
        usedMemory: 1048576,
        maxMemory: 4194304,
        memoryUsagePercent: 25,
        connectedClients: 3,
        version: "7.2.4",
      },
    });
  });

  it("returns degraded when memory use is above 90 % of maxmemory", async () => {
    const redis = makeRedis({
      info: async () => makeInfo({ usedMemory: "950", maxMemory: "1000" }),
    });

    const result = await new RedisHealthChecker(redis).check();

    expect({ status: result.status, message: result.message }).toEqual({
      status: "degraded",
      message: "Redis memory usage is high",
    });
  });

  it("returns with the store empty when a check deletes the one key it wrote", async () => {
    const redis = makeRedis();

    await new RedisHealthChecker(redis).check();

    expect({ writes: redis.writes.length, held: [...redis.store.keys()] }).toEqual({
      writes: 1,
      held: [],
    });
  });

  it("returns after writing its test key under the health_check: prefix with a 10 s expiry", async () => {
    const redis = makeRedis();

    await new RedisHealthChecker(redis).check();

    expect(redis.writes).toEqual([
      {
        key: expect.stringMatching(/^health_check:[^:]+$/),
        value: "health_check_value",
        expiry: ["EX", 10],
      },
    ]);
  });

  it("returns degraded with the message Redis response time elevated when the check takes over one second", async () => {
    const redis = makeRedis();
    const slow = {
      ...redis,
      get: async (key: string) => {
        vi.setSystemTime(Date.now() + 1001);
        return redis.get(key);
      },
    };

    const result = await new RedisHealthChecker(slow).check();

    expect({ status: result.status, message: result.message, latency: result.latency }).toEqual({
      status: "degraded",
      message: "Redis response time elevated",
      latency: 1001,
    });
  });

  it("returns unhealthy with the error's message and class and nothing else when a command rejects", async () => {
    const refusal = "OOM command not allowed when used memory > 'maxmemory'.";
    const redis = makeRedis({
      set: async () => {
        throw new ReplyError(refusal);
      },
    });

    const result = await new RedisHealthChecker(redis).check();

    expect(result).toEqual({
      status: "unhealthy",
      latency: 0,
      message: "Redis connection failed",
      error: refusal,
      details: { errorType: "ReplyError" },
    });
  });

  it("returns healthy for both checks when two checkers on one Redis interleave and the first deletes its key before the second reads", async () => {
    // Two pods hold a client each, so their commands reach Redis in any order, this one
    // included: both pings, both writes, the first check's read and delete, the second's read.
    const redis = makeRedis({ order: ["ping", "ping", "set", "set", "get", "del", "get"] });

    const results = await Promise.all([
      new RedisHealthChecker(redis).check(),
      new RedisHealthChecker(redis).check(),
    ]);

    expect(results.map(({ status, message }) => ({ status, message }))).toEqual([
      { status: "healthy", message: "Redis is healthy" },
      { status: "healthy", message: "Redis is healthy" },
    ]);
  });
});
