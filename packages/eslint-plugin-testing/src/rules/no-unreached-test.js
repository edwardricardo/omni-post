// @ts-check
/**
 * @file no-unreached-test.js
 * @description ESLint rule `testing/no-unreached-test`: a test block depends on code outside its
 *   own file. One that asserts on a literal it wrote, or on a double it implements itself, stays
 *   green whatever the code it is named for does.
 *
 *   What the rule reports is a block that asserts something and whose `reached` the classifier
 *   gives as `false`, in vitest, node:test and Playwright alike. What counts as reached, and that
 *   the read errs toward it, is in `../reach.js`. A block with no assertion is
 *   `testing/no-empty-test`'s.
 *
 *   A block that tests a function its own file holds reaches nothing either: the function moves to a
 *   module the test imports. An inline directive is no way out, since fitness #49 refuses it.
 *
 *   A file the classifier cannot read is reported once, at its first line, by `classifiedBlocks`
 *   (`../classified.js`), and none of its blocks is checked.
 * @layer infrastructure
 */
import { CLASSIFIER_ERROR_MESSAGE, blockLoc, classifiedBlocks } from "../classified.js";

/** @type {import("eslint").Rule.RuleModule} */
const rule = {
  meta: {
    type: "problem",
    docs: { description: "Disallow a test block that reaches no code outside its own file" },
    schema: [],
    messages: {
      unreachedTest:
        "`{{title}}` reaches no code outside this file: it asserts on its own data, so no change " +
        "of the code it is named for turns it red. Call that code and assert on what it returns, " +
        "or delete the block.",
      classifierError: CLASSIFIER_ERROR_MESSAGE,
    },
  },
  create(context) {
    return {
      Program() {
        for (const block of classifiedBlocks(context)) {
          if (block.reached) continue;
          context.report({
            loc: blockLoc(block),
            messageId: "unreachedTest",
            data: { title: block.title },
          });
        }
      },
    };
  },
};

export default rule;
