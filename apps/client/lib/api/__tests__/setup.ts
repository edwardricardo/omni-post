/**
 * @file setup.ts
 * @description Vitest test setup — configures jsdom, mocks the localStorage global, keeps
 *              jsdom's own File and FormData, exposes React globally, and resets mocks before
 *              each test.
 * @layer infrastructure
 */
import { beforeEach, vi } from "vitest";
import "@testing-library/jest-dom";
import React from "react";

// Mock localStorage with actual storage
class LocalStorageMock {
  private store: Record<string, string> = {};

  getItem(key: string): string | null {
    return this.store[key] || null;
  }

  setItem(key: string, value: string): void {
    this.store[key] = value.toString();
  }

  removeItem(key: string): void {
    delete this.store[key];
  }

  clear(): void {
    this.store = {};
  }

  get length(): number {
    return Object.keys(this.store).length;
  }

  key(index: number): string | null {
    const keys = Object.keys(this.store);
    return keys[index] || null;
  }
}

const localStorageMock = new LocalStorageMock();

Object.defineProperty(window, "localStorage", {
  value: localStorageMock,
});

// `File` and `FormData` are jsdom's own. vitest's jsdom environment hands a body that is an
// instance of the window's `FormData` to Node's `Request` through its iteration, and an
// assignment to a global replaces the window's class, so a partial stand-in here breaks every
// request that carries a form.

// Make React globally available
global.React = React;

beforeEach(() => {
  vi.clearAllMocks();
  localStorageMock.clear();
});
