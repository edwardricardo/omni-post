/**
 * @file typeUtils.ts
 * @description Utility functions for handling exactOptionalPropertyTypes in TypeScript strict
 *              mode including undefined removal, conditional spreading, and form data extraction.
 * @layer infrastructure
 */

/**
 * @description Copies the enumerable properties of an object whose value is not undefined, so the result can be
 *   passed where `exactOptionalPropertyTypes` forbids an explicit undefined. Properties holding null are kept.
 * @param obj - Source object; not modified
 * @returns A new object without the undefined-valued properties
 */
export function removeUndefinedProperties<T extends Record<string, unknown>>(obj: T): Partial<T> {
  const result: Partial<T> = {};

  for (const key in obj) {
    if (obj[key] !== undefined) {
      result[key] = obj[key];
    }
  }

  return result;
}
