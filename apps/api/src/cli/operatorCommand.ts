/**
 * @file operatorCommand.ts
 * @description What the operator's commands share: their two streams, their exit codes, how a
 *              refusal or a failure is written, and the run of a composition from its loading to
 *              the release of what it opened. A refusal or a failure goes to standard error as the
 *              registry's message for its code, never the error's own message, then, for a
 *              failure, the class and code of each cause, never a cause's message, which can carry
 *              the arguments of a call, a variable's value or the database's address, and last a
 *              line that names the code.
 * @layer infrastructure
 */

import {
  ERROR_CATEGORY,
  PLATFORM_ERRORS,
  RegisteredError,
  isCodedError,
  resolveError,
} from "@shared/types";

/** A stream a command writes text to. */
export interface CommandOutput {
  write(text: string): unknown;
}

/** The two streams a command writes to. */
export interface OutputStreams {
  readonly stdout: CommandOutput;
  readonly stderr: CommandOutput;
}

/** What every composition gives its command beside its use cases. */
export interface CommandConnections {
  /** Reaches the database and rejects when no connection can be opened; it writes nothing. */
  connect(): Promise<void>;
  /** Releases what the composition opened, so the process can end. */
  close(): Promise<void>;
}

/** The exit codes of the operator's commands. */
export const EXIT = {
  OK: 0,
  REFUSED_OR_FAILED: 1,
  USAGE: 2,
} as const;

/** How deep the chain of causes is followed on standard error. */
const MAX_CAUSES = 5;

/** A code is printed only in this shape; the address, a hash and a password never have it. */
const PRINTABLE_CODE = /^[A-Z0-9_]{1,64}$/;

/** A raised value as the cause of the error that reports it: only an `Error` is one. */
function asCause(raised: unknown): Error | undefined {
  return raised instanceof Error ? raised : undefined;
}

/**
 * The lines that name each cause of an error by its class and, when it has one of a printable
 * shape, its code. A cause's message is never included.
 */
function causeLines(error: unknown): string[] {
  const lines: string[] = [];
  let cause: unknown = error;
  while (cause instanceof Error && lines.length < MAX_CAUSES) {
    const code = "code" in cause ? cause.code : undefined;
    const className = cause.constructor.name;
    lines.push(
      typeof code === "string" && PRINTABLE_CODE.test(code)
        ? `Cause: ${className}, code ${code}\n`
        : `Cause: ${className}\n`
    );
    cause = cause.cause;
  }
  return lines;
}

/**
 * @function writeFailure
 * @description Writes a refusal or a failure on standard error, worded by the registry's entry for
 *   the error's code: a validation failure is its message and then `usage`; a conflict or a
 *   not-found is `Refused: ` and its message; anything else is `Failed: `, its message and the
 *   class and code of each cause. The last line names the code, so a ticket can quote it.
 * @param error - The refusal or the failure
 * @param usage - The command's usage, written after a validation failure; empty for none
 * @param streams - The command's streams
 * @returns The exit code: 2 for a validation failure, 1 for anything else
 */
export function writeFailure(
  error: unknown,
  usage: string,
  streams: Pick<OutputStreams, "stderr">
): number {
  const { definition, message } = resolveError(error);
  const codeLine = `Code: ${definition.code}\n`;
  switch (definition.category) {
    case ERROR_CATEGORY.VALIDATION:
      streams.stderr.write(`${message}\n${usage}${codeLine}`);
      return EXIT.USAGE;
    case ERROR_CATEGORY.CONFLICT:
    case ERROR_CATEGORY.NOT_FOUND:
      streams.stderr.write(`Refused: ${message}\n${codeLine}`);
      return EXIT.REFUSED_OR_FAILED;
    default: {
      const cause = error instanceof Error ? error.cause : undefined;
      streams.stderr.write([`Failed: ${message}\n`, ...causeLines(cause), codeLine].join(""));
      return EXIT.REFUSED_OR_FAILED;
    }
  }
}

/** Builds the error a command reports for what a step raised. */
type FailureOf = (cause: Error | undefined) => RegisteredError;

/** One run of a command whose arguments are right. */
export interface CommandRun<TCommand extends CommandConnections> {
  /** Builds the composition. */
  readonly load: () => Promise<TCommand>;
  /** Runs the use case, writes its outcome and returns the exit code. */
  readonly run: (command: TCommand) => Promise<number>;
  readonly usage: string;
  readonly failures: {
    /** The composition could not be built. */
    readonly setup: FailureOf;
    /** The use case gave no answer, so its outcome is not known. */
    readonly noAnswer: FailureOf;
    /** The composition could not release what it opened. */
    readonly close: FailureOf;
  };
}

/**
 * The failure of the setup as the operator reads it: a refused environment as itself, since it
 * names the refused variables and never a value, and anything else as the setup's failure, with
 * what was raised as its cause.
 */
function setupFailure(raised: unknown, setup: FailureOf): unknown {
  if (isCodedError(raised) && raised.code === PLATFORM_ERRORS.ENV_VARIABLES_REFUSED.code) {
    return raised;
  }
  return setup(asCause(raised));
}

/**
 * Checks the database connection, then runs the command; a connection that cannot be opened runs
 * nothing.
 */
async function runConnected<TCommand extends CommandConnections>(
  command: TCommand,
  { run, usage, failures }: CommandRun<TCommand>,
  streams: OutputStreams
): Promise<number> {
  try {
    await command.connect();
  } catch (error: unknown) {
    return writeFailure(
      RegisteredError.of(PLATFORM_ERRORS.DATABASE_UNREACHABLE, { cause: asCause(error) }),
      usage,
      streams
    );
  }
  try {
    return await run(command);
  } catch (error: unknown) {
    return writeFailure(failures.noAnswer(asCause(error)), usage, streams);
  }
}

/**
 * @function runComposition
 * @description Loads a command's composition, checks its database connection, runs the command and
 *   releases what was opened, whatever the outcome. A failure of the release is written after the
 *   outcome, whose exit code stands.
 * @param commandRun - The composition's loader, the run and the errors of each step
 * @param streams - The command's streams
 * @returns The exit code of the run, or 1 when the composition or the connection fails
 */
export async function runComposition<TCommand extends CommandConnections>(
  commandRun: CommandRun<TCommand>,
  streams: OutputStreams
): Promise<number> {
  const { load, usage, failures } = commandRun;
  let command: TCommand;
  try {
    command = await load();
  } catch (error: unknown) {
    return writeFailure(setupFailure(error, failures.setup), usage, streams);
  }

  const exitCode = await runConnected(command, commandRun, streams);

  try {
    await command.close();
  } catch (error: unknown) {
    writeFailure(failures.close(asCause(error)), usage, streams);
  }
  return exitCode;
}
