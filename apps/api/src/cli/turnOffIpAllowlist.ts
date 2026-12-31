/**
 * @file turnOffIpAllowlist.ts
 * @description The process entry of the command that turns the IP allowlist off: it hands its
 *              arguments and its two streams to `runTurnOffIpAllowlistCommand` and ends with the
 *              exit code it returns. The composition, which reads the API's typed env module and
 *              imports the database client, is imported only once the arguments are right. The exit
 *              code is set, not forced, so the process ends by itself once the database connection
 *              is released.
 * @layer infrastructure
 */

import { runTurnOffIpAllowlistCommand } from "./turnOffIpAllowlistCommand.js";

process.exitCode = await runTurnOffIpAllowlistCommand(
  process.argv.slice(2),
  { stdout: process.stdout, stderr: process.stderr },
  async () => {
    const { openTurnOffIpAllowlistCommand } =
      await import("../infrastructure/container/turnOffIpAllowlistProcess.js");
    return openTurnOffIpAllowlistCommand();
  }
);
