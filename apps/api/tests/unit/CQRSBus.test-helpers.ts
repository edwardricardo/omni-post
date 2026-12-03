/**
 * @file CQRSBus.test-helpers.ts
 * @description Test helpers for cqrsbus test helpers
 * @layer infrastructure
 */
import type { EventStoreEvent } from "@shared/types/events.js";
import type { Command, CommandHandler, CommandResult } from "@shared/types/cqrs.js";

export class MockEventService {
  public events: EventStoreEvent[] = [];

  /**
   * @method publishEvents
   * @description Records the events the bus publishes, in order, in `events`.
   * @param events - The events a successful command returned
   */
  async publishEvents(events: EventStoreEvent[]): Promise<void> {
    this.events.push(...events);
  }
}

export class TestCommandHandler implements CommandHandler {
  public callCount = 0;
  public shouldFail = false;
  public shouldGenerateEvents = false;

  /**
   * @description Builds a handler of the given command type.
   * @param commandType - The type the bus routes to this handler; `test.command` by default
   */
  constructor(readonly commandType: string = "test.command") {}

  /**
   * @method handle
   * @description Counts the call, then throws when `shouldFail` is set; otherwise succeeds,
   *   with one `test.event` on the command's aggregate when `shouldGenerateEvents` is set.
   * @param command - The command the bus dispatches
   * @returns A successful result, carrying the event when one is generated
   */
  async handle(command: Command): Promise<CommandResult> {
    this.callCount++;

    if (this.shouldFail) {
      throw new Error("Command execution failed");
    }

    const result: CommandResult<{ success: boolean; timestamp: Date }> = {
      success: true,
      data: {
        success: true,
        timestamp: new Date(),
      },
    };

    if (this.shouldGenerateEvents) {
      result.events = [
        {
          id: "event-1",
          type: "test.event",
          version: 1,
          timestamp: new Date(),
          aggregateId: command.aggregateId,
          aggregateType: command.aggregateType,
          data: { message: "Test event" },
          metadata: { source: "test" },
        },
      ];
    }

    return result;
  }
}

/**
 * @description Builds a command of the type `TestCommandHandler` handles, on aggregate `agg-1`.
 * @param overrides - The id and the type to use instead of `cmd-1` and `test.command`
 * @returns The command
 */
export function makeCommand(overrides: Partial<{ type: string; id: string }> = {}) {
  return {
    id: overrides.id ?? "cmd-1",
    type: overrides.type ?? "test.command",
    aggregateId: "agg-1",
    aggregateType: "Test",
    data: {},
    metadata: {
      correlationId: "corr-1",
      source: "test",
    },
    timestamp: new Date(),
  };
}
