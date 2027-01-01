/**
 * @file secondApiInstance.ts
 * @description A second instance of the API for a suite whose subject is what one instance sees of
 *              a change another one made: a process of its own, over the same database, that builds
 *              the application as the entry point does and listens on a loopback port. The file is
 *              both the helper a suite calls and the program that process runs.
 * @layer infrastructure
 */
import { fork } from "node:child_process";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { createApp } from "../../../src/index.js";

const THIS_FILE = fileURLToPath(import.meta.url);

/** How long the second instance may take to listen. */
const START_LIMIT_MS = 60_000;

/** A running second instance. */
export interface SecondApiInstance {
  /** Where it listens; its requests come from 127.0.0.1. */
  readonly origin: string;
  stop(): Promise<void>;
}

/**
 * @function startSecondApiInstance
 * @description Starts the process with this one's environment and waits until it listens.
 * @returns The instance, which the suite stops
 */
export async function startSecondApiInstance(): Promise<SecondApiInstance> {
  const child = fork(THIS_FILE, [], {
    execArgv: ["--conditions", "development", "--import", "tsx"],
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  const limit = AbortSignal.timeout(START_LIMIT_MS);
  const origin = await new Promise<string>((resolve, reject) => {
    const endIt = () => {
      child.kill("SIGKILL");
      reject(new Error(`the second instance did not listen within ${START_LIMIT_MS} ms`));
    };
    limit.addEventListener("abort", endIt);
    child.once("message", (message) => {
      // The limit is the start's: an instance that listens lives until the suite stops it.
      limit.removeEventListener("abort", endIt);
      resolve(String(message));
    });
    child.once("exit", (code) => reject(new Error(`the second instance ended with ${code}`)));
  });
  return {
    origin,
    stop: async () => {
      // One that already ended emits no other "exit", so waiting for it would never return.
      if (child.exitCode !== null || child.signalCode !== null) return;
      const ended = once(child, "exit");
      child.kill("SIGKILL");
      await ended;
    },
  };
}

if (process.argv[1] === THIS_FILE && process.send) {
  const app = await createApp();
  await app.listen({ host: "127.0.0.1", port: 0 });
  process.send(`http://127.0.0.1:${(app.server.address() as AddressInfo).port}`);
}
