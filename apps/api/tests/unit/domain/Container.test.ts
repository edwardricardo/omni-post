/**
 * Infrastructure Layer - Container Unit Tests
 *
 * Tests for the dependency injection container.
 *
 * @file Container.test.ts
 * @description Tests for Container
 * @layer infrastructure
 */

import { describe, it, beforeEach, expect } from "vitest";
import {
  Container,
  getContainer,
  resetContainer,
} from "../../../src/infrastructure/container/Container.js";
import { TOKENS } from "../../../src/infrastructure/container/types.js";

describe("Container", () => {
  let container: Container;

  beforeEach(() => {
    container = new Container();
  });

  describe("register and resolve", () => {
    it("should register and resolve a service", () => {
      const mockService = { doSomething: () => "done" };

      container.register(TOKENS.PostRepository, () => mockService);

      const resolved = container.resolve(TOKENS.PostRepository);
      expect(resolved).toBe(mockService);
    });

    it("should create singleton by default", () => {
      let callCount = 0;
      container.register(TOKENS.PostRepository, () => {
        callCount++;
        return { id: callCount };
      });

      const first = container.resolve(TOKENS.PostRepository);
      const second = container.resolve(TOKENS.PostRepository);

      expect(callCount).toBe(1);
      expect(first).toBe(second);
    });

    it("should create transient when configured", () => {
      let callCount = 0;
      container.register(
        TOKENS.PostRepository,
        () => {
          callCount++;
          return { id: callCount };
        },
        false // transient
      );

      const first = container.resolve(TOKENS.PostRepository);
      const second = container.resolve(TOKENS.PostRepository);

      expect(callCount).toBe(2);
      expect(first).not.toBe(second);
    });

    it("should throw error for unregistered service", () => {
      expect(() => container.resolve(Symbol.for("UnknownService"))).toThrow(
        /Service not registered/
      );
    });
  });

  describe("registerInstance", () => {
    it("should register an existing instance", () => {
      const instance = { name: "test" };

      container.registerInstance(TOKENS.PostRepository, instance);

      const resolved = container.resolve(TOKENS.PostRepository);
      expect(resolved).toBe(instance);
    });

    it("should always return same instance", () => {
      const instance = { name: "test" };

      container.registerInstance(TOKENS.PostRepository, instance);

      const first = container.resolve(TOKENS.PostRepository);
      const second = container.resolve(TOKENS.PostRepository);

      expect(first).toBe(instance);
      expect(second).toBe(instance);
    });

    it("should refuse a by-value undefined at registration and register nothing", () => {
      const token = Symbol.for("UndefinedInstance");

      expect(() => {
        // canon-exception: test-fixture
        container.registerInstance(token, undefined as never);
      }).toThrow(`Cannot register undefined as an instance: ${token.toString()}`);

      expect(() => container.resolve(token)).toThrow(/Service not registered/);
      expect(container.tryResolve(token)).toBeUndefined();
    });

    it("should keep resolving a real object and null to the registered value", () => {
      const instance = { name: "test" };
      const nullToken = Symbol.for("NullInstance");

      container.registerInstance(TOKENS.PostRepository, instance);
      container.registerInstance(nullToken, null);

      expect(container.resolve(TOKENS.PostRepository)).toBe(instance);
      expect(container.resolve(nullToken)).toBeNull();
    });
  });

  describe("tryResolve", () => {
    it("should return service if registered", () => {
      const service = { id: 1 };
      container.register(TOKENS.PostRepository, () => service);

      const result = container.tryResolve(TOKENS.PostRepository);
      expect(result).toBe(service);
    });

    it("should return undefined if not registered", () => {
      const result = container.tryResolve(Symbol.for("Unknown"));
      expect(result).toBe(undefined);
    });
  });

  describe("createChild", () => {
    it("should create child that inherits from parent", () => {
      const parentService = { id: "parent" };
      container.register(TOKENS.PostRepository, () => parentService);

      const child = container.createChild();
      const resolved = child.resolve(TOKENS.PostRepository);

      expect(resolved).toBe(parentService);
    });

    it("should allow child to override parent", () => {
      const parentService = { id: "parent" };
      const childService = { id: "child" };

      container.register(TOKENS.PostRepository, () => parentService);

      const child = container.createChild();
      child.register(TOKENS.PostRepository, () => childService);

      expect(container.resolve(TOKENS.PostRepository)).toBe(parentService);
      expect(child.resolve(TOKENS.PostRepository)).toBe(childService);
    });
  });

  describe("getRegisteredTokens", () => {
    it("should return all registered tokens", () => {
      container.register(TOKENS.PostRepository, () => ({}));
      container.register(TOKENS.EventDispatcher, () => ({}));

      const tokens = container.getRegisteredTokens();

      expect(tokens.includes(TOKENS.PostRepository)).toBeTruthy();
      expect(tokens.includes(TOKENS.EventDispatcher)).toBeTruthy();
      expect(tokens.length).toBe(2);
    });

    it("should include parent tokens", () => {
      container.register(TOKENS.PostRepository, () => ({}));

      const child = container.createChild();
      child.register(TOKENS.EventDispatcher, () => ({}));

      const tokens = child.getRegisteredTokens();

      expect(tokens.includes(TOKENS.PostRepository)).toBeTruthy();
      expect(tokens.includes(TOKENS.EventDispatcher)).toBeTruthy();
    });
  });

  describe("peekInstance", () => {
    it("returns undefined for a singleton that has never been resolved (no construction)", () => {
      let callCount = 0;
      container.register(TOKENS.PostRepository, () => {
        callCount++;
        return { id: callCount };
      });

      const peeked = container.peekInstance(TOKENS.PostRepository);

      expect(peeked).toBe(undefined);
      // Peeking MUST NOT invoke the factory — the connection/service stays
      // unconstructed until something actually resolves it.
      expect(callCount).toBe(0);
    });

    it("returns the cached instance after the singleton has been resolved", () => {
      const service = { id: "resolved" };
      container.register(TOKENS.PostRepository, () => service);

      const resolved = container.resolve(TOKENS.PostRepository);
      const peeked = container.peekInstance(TOKENS.PostRepository);

      expect(peeked).toBe(resolved);
      expect(peeked).toBe(service);
    });

    it("returns the registered instance for registerInstance even before resolve", () => {
      const instance = { name: "eager" };
      container.registerInstance(TOKENS.PostRepository, instance);

      expect(container.peekInstance(TOKENS.PostRepository)).toBe(instance);
    });

    it("returns undefined for a transient registration (never cached)", () => {
      container.register(TOKENS.PostRepository, () => ({ id: 1 }), false);

      container.resolve(TOKENS.PostRepository);

      expect(container.peekInstance(TOKENS.PostRepository)).toBe(undefined);
    });

    it("returns undefined for an unregistered token", () => {
      expect(container.peekInstance(Symbol.for("UnknownPeek"))).toBe(undefined);
    });
  });
});

describe("Global Container", () => {
  beforeEach(() => {
    resetContainer();
  });

  describe("getContainer", () => {
    it("should return same container instance", () => {
      const first = getContainer();
      const second = getContainer();

      expect(first).toBe(second);
    });
  });

  describe("resetContainer", () => {
    it("should create new container after reset", () => {
      const first = getContainer();
      first.register(TOKENS.PostRepository, () => ({}));

      resetContainer();

      const second = getContainer();
      expect(second.tryResolve(TOKENS.PostRepository)).toBeUndefined();
    });
  });
});
