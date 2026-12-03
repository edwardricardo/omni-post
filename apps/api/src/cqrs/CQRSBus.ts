/**
 * @file CQRSBus.ts
 * @description CQRS command bus: dispatches each command to the one handler registered for its
 *              type and publishes the events a successful command returns.
 * @layer infrastructure
 */

import type { Command, CommandHandler, CommandResult, CQRSBus } from "@shared/types/cqrs.js";
import { EventService } from "../events/EventService.js";
import { logger } from "../lib/logger.js";

interface CQRSBusConfig {
  eventService: EventService;
  /** Logs each dispatched command at debug level. */
  enableMetrics?: boolean;
}

export class CQRSBusImpl implements CQRSBus {
  private commandHandlers = new Map<string, CommandHandler>();

  constructor(private config: CQRSBusConfig) {}

  /**
   * @method registerCommandHandler
   * @description Registers the handler of one command type; a second handler for the same type is
   *              refused.
   * @param handler - The handler, keyed by its `commandType`
   */
  registerCommandHandler<TCommand extends Command, TResult = void>(
    handler: CommandHandler<TCommand, TResult>
  ): void {
    if (this.commandHandlers.has(handler.commandType)) {
      throw new Error(`Command handler for ${handler.commandType} is already registered`);
    }

    this.commandHandlers.set(handler.commandType, handler as CommandHandler);
    logger.debug({ commandType: handler.commandType }, "Registered command handler");
  }

  /**
   * @method executeCommand
   * @description Runs the handler registered for the command's type and, when it succeeds with
   *              events, publishes them. A missing handler or a thrown error comes back as an
   *              unsuccessful result.
   * @param command - The command to dispatch
   * @returns The handler's result, or an unsuccessful result naming why it could not run
   */
  async executeCommand<TCommand extends Command, TResult = void>(
    command: TCommand
  ): Promise<CommandResult<TResult>> {
    try {
      // Find handler
      const handler = this.commandHandlers.get(command.type);
      if (!handler) {
        return {
          success: false,
          error: `No handler registered for command type: ${command.type}`,
        };
      }

      if (this.config.enableMetrics) {
        logger.debug({ commandType: command.type, commandId: command.id }, "Executing command");
      }

      // Execute handler
      const result = await handler.handle(command);

      // Publish events if command was successful and generated events
      if (result.success && result.events && result.events.length > 0) {
        await this.config.eventService.publishEvents(result.events);
      }

      return result as CommandResult<TResult>;
    } catch (error) {
      logger.error({ err: error, commandType: command.type }, "Command execution failed");

      return {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error occurred",
      };
    }
  }
}
