/**
 * @file dialogMotion.ts
 * @description How the content of the shared Dialog and AlertDialog moves as it opens and as it
 *              closes, read from the computed style in the browser, and the motion both are meant
 *              to play: a fade and a zoom, with no directional slide, ending at the centre of the
 *              viewport. A story of either component, or of a portal component that renders one,
 *              reads the content through these functions and compares the reading with these
 *              values, so a slide utility on the content fails the story in every portal that runs
 *              it.
 * @layer infrastructure
 */

/** The motion of an overlay's content for one phase, entrance or exit, as the browser computes it. */
export interface ContentMotion {
  /** The horizontal translation the keyframe starts from on entrance and ends at on exit. */
  translateX: string;
  /** The vertical translation, read the same way. */
  translateY: string;
  /** The opacity the keyframe starts from on entrance and ends at on exit. */
  opacity: string;
  /** The scale the keyframe starts from on entrance and ends at on exit. */
  scale: string;
  /** The keyframe the content plays: `enter` while it opens, `exit` while it closes. */
  animationName: string;
}

/** Where an element's centre sits from the viewport's centre, in CSS pixels. */
export interface CentreOffset {
  /** The horizontal distance, positive to the right. */
  x: number;
  /** The vertical distance, positive downwards. */
  y: number;
}

/**
 * What the browser computes for an enter translation no utility sets: the initial value that
 * tw-animate-css registers for the variable, which the enter keyframe reads as no movement.
 */
export const NO_ENTER_TRANSLATION = "0";

/**
 * What the browser computes for an exit translation no utility sets: tw-animate-css registers the
 * exit variables with the same initial value, which the exit keyframe reads as no movement.
 */
export const NO_EXIT_TRANSLATION = "0";

/** fade-in-0 and zoom-in-95 with no slide, in the form the browser computes them. */
export const ENTRANCE_WITHOUT_SLIDE: Readonly<ContentMotion> = {
  translateX: NO_ENTER_TRANSLATION,
  translateY: NO_ENTER_TRANSLATION,
  opacity: "0",
  scale: ".95",
  animationName: "enter",
};

/** fade-out-0 and zoom-out-95 with no slide, in the form the browser computes them. */
export const EXIT_WITHOUT_SLIDE: Readonly<ContentMotion> = {
  translateX: NO_EXIT_TRANSLATION,
  translateY: NO_EXIT_TRANSLATION,
  opacity: "0",
  scale: ".95",
  animationName: "exit",
};

/**
 * The variables of one phase. A detached element has no computed style: its reading is empty
 * strings, which no expected motion equals, so a story that reads the content after it has left
 * the document fails its comparison instead of passing on nothing.
 */
const motionOf = (element: Element, phase: "enter" | "exit"): ContentMotion => {
  const style = getComputedStyle(element);
  return {
    translateX: style.getPropertyValue(`--tw-${phase}-translate-x`),
    translateY: style.getPropertyValue(`--tw-${phase}-translate-y`),
    opacity: style.getPropertyValue(`--tw-${phase}-opacity`),
    scale: style.getPropertyValue(`--tw-${phase}-scale`),
    animationName: style.animationName,
  };
};

/**
 * @description The entrance of an overlay's content, as the browser computes it while the content
 *              is open (`data-state="open"`).
 * @param element - The content element, in the document
 * @returns Its enter translation, opacity and scale, and the keyframe it plays
 */
export const enterStyleOf = (element: Element): ContentMotion => motionOf(element, "enter");

/**
 * @description The exit of an overlay's content, as the browser computes it while the content is
 *              closing (`data-state="closed"`) and still in the document, which lasts as long as its
 *              exit animation runs.
 * @param element - The content element, in the document
 * @returns Its exit translation, opacity and scale, and the keyframe it plays
 */
export const exitStyleOf = (element: Element): ContentMotion => motionOf(element, "exit");

/**
 * @description Where the centre of an element rests from the centre of the viewport once every
 *              animation running on it has finished, so a story asserts where an overlay settles
 *              after its entrance without restating the viewport's size.
 * @param element - The element whose box is measured
 * @returns The horizontal and vertical distance between the two centres
 */
export const restingCentreOffsetOf = async (element: Element): Promise<CentreOffset> => {
  await Promise.all(element.getAnimations().map((animation) => animation.finished));
  const box = element.getBoundingClientRect();
  const viewport = element.ownerDocument.documentElement;
  return {
    x: box.left + box.width / 2 - viewport.clientWidth / 2,
    y: box.top + box.height / 2 - viewport.clientHeight / 2,
  };
};
