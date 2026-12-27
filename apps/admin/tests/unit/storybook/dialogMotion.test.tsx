/**
 * @file dialogMotion.test.tsx
 * @description Pins the readings the Dialog and AlertDialog stories of both portals compare with
 *   the motion they expect: `enterStyleOf` and `exitStyleOnceClosed` each return the variables of
 *   their own phase and the keyframe the content plays, the second as a promise that settles when
 *   the content becomes closed, with the reading taken at that change, neither when it was armed
 *   nor in a later task; a reading equals the motion without a slide only when the content
 *   declares no translation, and the reading of a content that declares no variable equals
 *   neither motion; and `restingCentreOffsetOf` returns the distance between the centre of the
 *   content and the centre of the viewport, measured once every animation on the content has
 *   finished. jsdom copies an element's inline declarations into its computed style, registers
 *   no initial value for a custom property, runs no animation and lays nothing out, so the
 *   variables are declared inline, a test closes the content by setting the attribute an overlay
 *   sets, and the animations, the boxes and the viewport are doubles.
 *   The suite sits in the admin's unit suite because `@packages/ui`, the package that owns the
 *   module, has no unit runner of its own.
 * @layer infrastructure
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import {
  ENTRANCE_WITHOUT_SLIDE,
  EXIT_WITHOUT_SLIDE,
  enterStyleOf,
  exitStyleOnceClosed,
  restingCentreOffsetOf,
  type ContentMotion,
} from "@packages/ui/storybook";
import { until } from "@packages/vitest-shared/determinism";

/** The variables a content declares for one phase, entrance or exit. */
type PhaseVariables = Omit<ContentMotion, "animationName">;

/** What a content declares: the variables of each phase, and the keyframe it plays. */
interface DeclaredMotion {
  /** The variables of the entrance. */
  enter?: PhaseVariables;
  /** The variables of the exit. */
  exit?: PhaseVariables;
  /** The keyframe the content plays. */
  animationName?: string;
}

/** A viewport's size, in CSS pixels. */
interface ViewportSize {
  /** Its width. */
  width: number;
  /** Its height. */
  height: number;
}

/** A promise a test settles by hand, standing for the `finished` of one animation. */
interface Deferred {
  /** The promise the animation double exposes. */
  promise: Promise<void>;
  /** Settles the promise. */
  finish: () => void;
}

/** The variables of a content that fades and zooms with no slide, unless a test overrides one. */
const makeVariables = (overrides: Partial<PhaseVariables> = {}): PhaseVariables => ({
  translateX: "0px",
  translateY: "0px",
  opacity: "0",
  scale: "0.95",
  ...overrides,
});

const makeViewport = (overrides: Partial<ViewportSize> = {}): ViewportSize => ({
  width: 1000,
  height: 800,
  ...overrides,
});

/** A box 200 wide and 100 high at the viewport's origin, unless a test overrides its place. */
const makeBox = (overrides: DOMRectInit = {}): DOMRect =>
  DOMRect.fromRect({ x: 0, y: 0, width: 200, height: 100, ...overrides });

const makeDeferred = (): Deferred => {
  let finish: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    finish = resolve;
  });
  return { promise, finish };
};

/** Declares a motion on a content already in the document, over what the content declared before. */
const declare = (content: HTMLElement, declared: DeclaredMotion): void => {
  for (const phase of ["enter", "exit"] as const) {
    const variables = declared[phase];
    if (variables === undefined) continue;
    content.style.setProperty(`--tw-${phase}-translate-x`, variables.translateX);
    content.style.setProperty(`--tw-${phase}-translate-y`, variables.translateY);
    content.style.setProperty(`--tw-${phase}-opacity`, variables.opacity);
    content.style.setProperty(`--tw-${phase}-scale`, variables.scale);
  }
  if (declared.animationName !== undefined) {
    content.style.setProperty("animation-name", declared.animationName);
  }
};

const renderContent = (declared: DeclaredMotion = {}): HTMLElement => {
  render(<div data-testid="content" />);
  const content = screen.getByTestId("content");
  declare(content, declared);
  return content;
};

/** The horizontal exit translation the content declares now, read from its inline declarations. */
const exitTranslateXOf = (content: HTMLElement): string =>
  content.style.getPropertyValue("--tw-exit-translate-x");

/** Marks the content closed, the change of state an overlay makes on the element it keeps. */
const close = (content: Element): void => {
  content.setAttribute("data-state", "closed");
};

/** Gives the content the animations a browser would report for it: jsdom has no `getAnimations`. */
const playAnimations = (content: Element, finished: readonly Promise<void>[]): void => {
  Object.defineProperty(content, "getAnimations", {
    configurable: true,
    value: () => finished.map((promise) => ({ finished: promise })),
  });
};

/** Gives the document the viewport a browser would lay it out in: jsdom reports a size of zero. */
const layOutViewport = (content: Element, viewport: ViewportSize): void => {
  const root = content.ownerDocument.documentElement;
  vi.spyOn(root, "clientWidth", "get").mockReturnValue(viewport.width);
  vi.spyOn(root, "clientHeight", "get").mockReturnValue(viewport.height);
};

beforeEach(() => {
  vi.restoreAllMocks();
});

describe("enterStyleOf", () => {
  it("returns the enter variables and the keyframe the content plays when the content declares both phases", () => {
    const enter = makeVariables({
      translateX: "3px",
      translateY: "-48%",
      opacity: "0.2",
      scale: ".9",
    });
    const exit = makeVariables({
      translateX: "-7px",
      translateY: "52%",
      opacity: "0.4",
      scale: ".8",
    });
    const content = renderContent({ enter, exit, animationName: "enter" });

    expect(enterStyleOf(content)).toEqual({ ...enter, animationName: "enter" });
  });

  it("returns the motion without a slide when the content fades and zooms in with no translation", () => {
    const content = renderContent({ enter: makeVariables(), animationName: "enter" });

    expect(enterStyleOf(content)).toEqual(ENTRANCE_WITHOUT_SLIDE);
  });

  it("returns a motion other than the one without a slide when the content also slides in", () => {
    const content = renderContent({
      enter: makeVariables({ translateY: "-48%" }),
      animationName: "enter",
    });

    expect(enterStyleOf(content)).not.toEqual(ENTRANCE_WITHOUT_SLIDE);
  });

  it("returns empty variables, which the motion without a slide does not equal, when the content declares none", () => {
    const content = renderContent({ animationName: "enter" });

    const reading = enterStyleOf(content);

    expect(reading).toEqual({
      translateX: "",
      translateY: "",
      opacity: "",
      scale: "",
      animationName: "enter",
    });
    expect(reading).not.toEqual(ENTRANCE_WITHOUT_SLIDE);
  });
});

describe("exitStyleOnceClosed", () => {
  it("resolves with the exit variables and the keyframe the content plays when the content becomes closed", async () => {
    const enter = makeVariables({
      translateX: "3px",
      translateY: "-48%",
      opacity: "0.2",
      scale: ".9",
    });
    const exit = makeVariables({
      translateX: "-7px",
      translateY: "52%",
      opacity: "0.4",
      scale: ".8",
    });
    const content = renderContent({ enter, exit, animationName: "exit" });

    const reading = exitStyleOnceClosed(content);
    close(content);

    await expect(reading).resolves.toEqual({ ...exit, animationName: "exit" });
  });

  it("resolves with the motion without a slide when the content fades and zooms out with no translation", async () => {
    const content = renderContent({ exit: makeVariables(), animationName: "exit" });

    const reading = exitStyleOnceClosed(content);
    close(content);

    await expect(reading).resolves.toEqual(EXIT_WITHOUT_SLIDE);
  });

  it("resolves with a motion other than the one without a slide when the content also slides out", async () => {
    const content = renderContent({
      exit: makeVariables({ translateX: "-48%" }),
      animationName: "exit",
    });

    const reading = exitStyleOnceClosed(content);
    close(content);

    await expect(reading).resolves.not.toEqual(EXIT_WITHOUT_SLIDE);
  });

  it("resolves with empty variables, which the motion without a slide does not equal, when the content declares none", async () => {
    const content = renderContent({ animationName: "exit" });

    const pending = exitStyleOnceClosed(content);
    close(content);
    const reading = await pending;

    expect(reading).toEqual({
      translateX: "",
      translateY: "",
      opacity: "",
      scale: "",
      animationName: "exit",
    });
    expect(reading).not.toEqual(EXIT_WITHOUT_SLIDE);
  });

  it("stays pending when the state the content changes to is open", async () => {
    const content = renderContent({ exit: makeVariables(), animationName: "exit" });
    let settled = false;

    const reading = exitStyleOnceClosed(content).then((motion) => {
      settled = true;
      return motion;
    });
    content.setAttribute("data-state", "open");
    // fixed-wait: interleaving — the observer's callback and every continuation it queues must run before the flag is read
    await new Promise((resolve) => setTimeout(resolve, 0));
    const settledWhileOpen = settled;
    close(content);

    await expect(reading).resolves.toEqual(EXIT_WITHOUT_SLIDE);
    expect(settledWhileOpen).toBe(false);
  });

  it("resolves with what the content declares as it becomes closed, not with what it declared when the reading was armed", async () => {
    const content = renderContent({ animationName: "enter" });

    const reading = exitStyleOnceClosed(content);
    declare(content, { exit: makeVariables(), animationName: "exit" });
    close(content);

    await expect(reading).resolves.toEqual(EXIT_WITHOUT_SLIDE);
  });

  it("resolves with what the content declares as it becomes closed, not with what it declares in a later task", async () => {
    const content = renderContent({ exit: makeVariables(), animationName: "exit" });
    const slidesOut = makeVariables({ translateX: "-48%" });

    const reading = exitStyleOnceClosed(content);
    close(content);
    setTimeout(() => declare(content, { exit: slidesOut }), 0);
    await until(() => exitTranslateXOf(content) === slidesOut.translateX, {
      description: "the later task to declare the slide on the content",
    });

    await expect(reading).resolves.toEqual(EXIT_WITHOUT_SLIDE);
  });
});

describe("restingCentreOffsetOf", () => {
  it("returns how far right of and how far above the viewport's centre the content's centre rests", async () => {
    const content = renderContent();
    playAnimations(content, []);
    layOutViewport(content, makeViewport());
    vi.spyOn(content, "getBoundingClientRect").mockReturnValue(makeBox({ x: 500, y: 100 }));

    const offset = await restingCentreOffsetOf(content);

    expect(offset).toEqual({ x: 100, y: -250 });
  });

  it("returns no distance when the content rests at the centre of the viewport", async () => {
    const content = renderContent();
    playAnimations(content, []);
    layOutViewport(content, makeViewport());
    vi.spyOn(content, "getBoundingClientRect").mockReturnValue(makeBox({ x: 400, y: 350 }));

    const offset = await restingCentreOffsetOf(content);

    expect(offset).toEqual({ x: 0, y: 0 });
  });

  it("measures the content once every animation on it has finished, not when the first one has", async () => {
    const content = renderContent();
    const first = makeDeferred();
    const last = makeDeferred();
    playAnimations(content, [first.promise, last.promise]);
    layOutViewport(content, makeViewport());
    let box = makeBox({ x: 500, y: 100 });
    const measure = vi.spyOn(content, "getBoundingClientRect").mockImplementation(() => box);

    const reading = restingCentreOffsetOf(content);
    first.finish();
    // fixed-wait: interleaving — every continuation the first animation's end queued must run before the count is read, however many promises the helper chains
    await new Promise((resolve) => setTimeout(resolve, 0));
    const measuredBeforeTheLastFinished = measure.mock.calls.length;
    box = makeBox({ x: 400, y: 350 });
    last.finish();
    const offset = await reading;

    expect(measuredBeforeTheLastFinished).toBe(0);
    expect(offset).toEqual({ x: 0, y: 0 });
  });
});
