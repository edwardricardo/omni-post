/**
 * @file turnOffIpAllowlistCommand.ts
 * @description The command that turns the administration's IP allowlist off, as a function of its
 *              arguments, its two streams and the loader of its composition, so it runs the same in
 *              the process and in a test. It takes no option but `--help`: turning the list on is
 *              the portal's, where the address of whoever does it is known. `--help` and a usage
 *              error read no environment and open no connection. On success standard output carries
 *              one line; a refusal or a failure goes to standard error as `operatorCommand.ts`
 *              writes it.
 * @layer infrastructure
 */

import { parseArgs } from "node:util";
import { RegisteredError, SECURITY_ERRORS } from "@shared/types";
import type {
  TurnOffIpAllowlistOutput,
  TurnOffIpAllowlistUseCase,
} from "@core/compliance/TurnOffIpAllowlistUseCase.js";
import {
  EXIT,
  runComposition,
  writeFailure,
  type CommandConnections,
  type OutputStreams,
} from "./operatorCommand.js";

/** What the composition gives the command: its use case and its database connection. */
export interface TurnOffIpAllowlistCommand extends CommandConnections {
  readonly turnOffIpAllowlist: Pick<TurnOffIpAllowlistUseCase, "execute">;
}

const USAGE = "Usage: turn-off-ip-allowlist\nRun it with --help for what it does.\n";

const HELP = `Usage: turn-off-ip-allowlist

Turns off the IP allowlist of the administration, for when no administrator can sign in from an
address the list covers. Its entries are kept, an audit record is written with the system as the
actor, and the API applies it from its next request. The list is set again from the portal, in
Compliance, Security, by an administrator whose address it covers.

Options:
  --help  Prints this text.

Where it runs:
  In the API's environment, the one the API starts with. In a container of the API's image, from
  its working directory /app:
    /nodejs/bin/node dist/cli/turnOffIpAllowlist.js
  From a checkout, in apps/api, from source or from the build:
    pnpm --silent turn-off-ip-allowlist
    pnpm --silent turn-off-ip-allowlist:dist

Exit codes:
  0  The list was turned off.
  1  Refused (the list was already off, or an administrator changed it at the same moment) or
     failed.
  2  The arguments are wrong.

A refusal or a failure ends with a line Code: <CODE>, the code to quote when it is reported.
`;

/** Whether the arguments ask for the help, ask for the run, or are none the command takes. */
function readArguments(args: readonly string[]): "help" | "run" | "unknown" {
  try {
    const { values } = parseArgs({
      args: [...args],
      options: { help: { type: "boolean" } },
      strict: true,
      allowPositionals: false,
    });
    return values.help === true ? "help" : "run";
  } catch {
    // The parser's message echoes the argument; the registry's names what the command takes.
    return "unknown";
  }
}

/** The one line written when the list was turned off. */
function doneLine({ entries }: TurnOffIpAllowlistOutput): string {
  return `The IP allowlist is off and keeps its entries (${entries}): the API applies it from its next request.\n`;
}

/**
 * @function runTurnOffIpAllowlistCommand
 * @description Runs the command: reads the arguments, then loads the composition, checks the
 *   database connection, turns the list off, writes the outcome and releases what was opened.
 * @param args - The command's arguments, without the runtime and the script
 * @param streams - Standard output and standard error
 * @param load - Builds the composition; it is not called on `--help` or a usage error
 * @returns 0 when the list was turned off; 1 when it was already off, when an administrator
 *   changed it meanwhile or when something failed; 2 for arguments the command does not take
 */
export async function runTurnOffIpAllowlistCommand(
  args: readonly string[],
  streams: OutputStreams,
  load: () => Promise<TurnOffIpAllowlistCommand>
): Promise<number> {
  const asked = readArguments(args);
  if (asked === "help") {
    streams.stdout.write(HELP);
    return EXIT.OK;
  }
  if (asked === "unknown") {
    return writeFailure(
      RegisteredError.of(SECURITY_ERRORS.IP_ALLOWLIST_COMMAND_ARGUMENT_UNKNOWN),
      USAGE,
      streams
    );
  }
  return runComposition(
    {
      load,
      run: async ({ turnOffIpAllowlist }) => {
        const outcome = await turnOffIpAllowlist.execute();
        if (!outcome.ok) return writeFailure(outcome.error, USAGE, streams);
        streams.stdout.write(doneLine(outcome.value));
        return EXIT.OK;
      },
      usage: USAGE,
      failures: {
        setup: (cause) =>
          RegisteredError.of(SECURITY_ERRORS.IP_ALLOWLIST_COMMAND_SETUP_FAILED, { cause }),
        noAnswer: (cause) =>
          RegisteredError.of(SECURITY_ERRORS.IP_ALLOWLIST_TURN_OFF_NO_ANSWER, { cause }),
        close: (cause) =>
          RegisteredError.of(SECURITY_ERRORS.IP_ALLOWLIST_COMMAND_CLOSE_FAILED, { cause }),
      },
    },
    streams
  );
}
