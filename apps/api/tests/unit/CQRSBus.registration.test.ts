/**
 * @file CQRSBus.registration.test.ts
 * @description Tests for CQRSBus - Command Handler Registration
 * @layer infrastructure
 */
import { describe, it, beforeEach, expect } from "vitest";
import { CQRSBusImpl } from "../../src/cqrs/CQRSBus.js";
import { MockEventService, TestCommandHandler, makeCommand } from "./CQRSBus.test-helpers.js";

describe("CQRSBus - Command Handler Registration", () => {
  let bus: CQRSBusImpl;
  let mockEventService: MockEventService;

  beforeEach(() => {
    mockEventService = new MockEventService();
    bus = new CQRSBusImpl({
      eventService: mockEventService as any,
      enableMetrics: true,
    });
  });

  it("should prevent duplicate command handler registration", () => {
    const handler1 = new TestCommandHandler();
    const handler2 = new TestCommandHandler();

    bus.registerCommandHandler(handler1);

    expect(() => bus.registerCommandHandler(handler2)).toThrow(/already registered/);
  });

  it("dispatches each command only to the handler of its own type when two types are registered", async () => {
    const first = new TestCommandHandler();
    const second = new TestCommandHandler("test.other");
    bus.registerCommandHandler(first);
    bus.registerCommandHandler(second);

    const firstResult = await bus.executeCommand(makeCommand());
    const secondResult = await bus.executeCommand(makeCommand({ id: "cmd-2", type: "test.other" }));

    expect(firstResult.success).toBe(true);
    expect(secondResult.success).toBe(true);
    expect(first.callCount).toBe(1);
    expect(second.callCount).toBe(1);
  });
});

describe("CQRSBus - Command Execution", () => {
  let bus: CQRSBusImpl;
  let mockEventService: MockEventService;
  let handler: TestCommandHandler;

  beforeEach(() => {
    mockEventService = new MockEventService();
    bus = new CQRSBusImpl({
      eventService: mockEventService as any,
      enableMetrics: true,
    });
    handler = new TestCommandHandler();
    bus.registerCommandHandler(handler);
  });

  it("should execute command successfully", async () => {
    const command = makeCommand();

    const result = await bus.executeCommand(command);

    expect(result.success).toBeTruthy();
    expect(handler.callCount).toBe(1);
  });

  it("should return error when handler not found", async () => {
    const command = makeCommand({ type: "unknown.command" });

    const result = await bus.executeCommand(command);

    expect(result.success).toBe(false);
    expect(result.error?.includes("No handler registered")).toBeTruthy();
  });

  it("should handle command execution errors gracefully", async () => {
    handler.shouldFail = true;

    const command = makeCommand();

    const result = await bus.executeCommand(command);

    expect(result.success).toBe(false);
    expect(result.error).toBeTruthy();
    expect(handler.callCount).toBe(1);
  });

  it("should publish events after successful command", async () => {
    handler.shouldGenerateEvents = true;

    const command = makeCommand();

    const result = await bus.executeCommand(command);

    expect(result.success).toBeTruthy();
    expect(mockEventService.events.length).toBe(1);
    expect(mockEventService.events[0]!.type).toBe("test.event");
  });

  it("should not publish events if command fails", async () => {
    handler.shouldFail = true;
    handler.shouldGenerateEvents = true;

    const command = makeCommand();

    await bus.executeCommand(command);

    expect(mockEventService.events.length).toBe(0);
  });
});
