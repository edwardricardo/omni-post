// @ts-check
/**
 * @file grouping.mjs
 * @description The one way the routes detector groups a list by a key of its items.
 * @layer infrastructure
 */

/**
 * @description The items of a list by their key, each group in the order of the list.
 * @template Item
 * @param {readonly Item[]} items - The list.
 * @param {(item: Item) => string} keyOf - The key of an item.
 * @returns {Map<string, Item[]>} The groups.
 */
export function groupBy(items, keyOf) {
  /** @type {Map<string, Item[]>} */
  const groups = new Map();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}
