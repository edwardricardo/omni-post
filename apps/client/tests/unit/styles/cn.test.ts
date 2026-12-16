/**
 * @file cn.test.ts
 * @description Pins what `cn()` of `@packages/ui` keeps and drops on the utilities of Tailwind 4,
 *              the version the portals compile. A merger that does not know a utility either
 *              leaves two that fight, or takes it for another kind and drops one that was needed.
 * @layer infrastructure
 */

import { describe, expect, it } from "vitest";

import { cn } from "@packages/ui";

describe("cn", () => {
  it("keeps the background colour of a component beside the gradient of its caller", () => {
    expect(cn("bg-primary text-white", "bg-linear-to-r from-indigo-500")).toBe(
      "bg-primary text-white bg-linear-to-r from-indigo-500"
    );
  });

  it("keeps the last of two gradients", () => {
    expect(cn("bg-linear-to-r", "bg-linear-to-br")).toBe("bg-linear-to-br");
  });

  it("keeps the last of two outline styles, the hidden one of Tailwind 4 included", () => {
    expect(cn("focus:outline-hidden", "focus:outline-none")).toBe("focus:outline-none");
  });

  it("keeps the last of two important utilities written with the mark at the end", () => {
    expect(cn("p-2!", "p-4!")).toBe("p-4!");
  });

  it.each([
    ["two paddings", "p-2", "p-4", "p-4"],
    ["two colours of the theme", "bg-primary", "bg-destructive", "bg-destructive"],
    [
      "a size and a colour of text",
      "text-sm",
      "text-muted-foreground",
      "text-sm text-muted-foreground",
    ],
    ["the same utility under two variants", "hover:p-2", "focus:p-2", "hover:p-2 focus:p-2"],
  ])("resolves %s", (_case: string, base: string, caller: string, merged: string) => {
    expect(cn(base, caller)).toBe(merged);
  });

  it("leaves out what is false, null or undefined", () => {
    expect(cn("p-2", false, null, undefined, { hidden: false, flex: true })).toBe("p-2 flex");
  });
});
