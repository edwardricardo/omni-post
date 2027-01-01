/**
 * @file addressAllowlist.ts
 * @description The two readings of the administration's IP allowlist: whether each entry is an IP
 *   address or a CIDR range, and whether the list covers an address. The check of a request and
 *   the save of the list go through the same contract, so a list is never saved under one reading
 *   and enforced under another.
 * @layer application
 */

/** Reads one entry of the list; the composition root gives the one implementation. */
export interface AddressRanges {
  /**
   * Whether an entry is an IP address or a CIDR range.
   * @param entry - The entry as written
   */
  isRange(entry: string): boolean;
  /**
   * Whether an entry includes an address. An IPv4 address and its IPv4-mapped IPv6 spelling are
   * one address. An entry or an address that is not valid gives `false`, never an error.
   * @param entry - The entry as written
   * @param address - The address, as the API resolved it
   */
  includes(entry: string, address: string): boolean;
}

/**
 * @function invalidEntryPosition
 * @description Finds the first entry that is neither an IP address nor a CIDR range.
 * @param ranges - Reads an entry
 * @param entries - The list as it would be saved
 * @returns The entry's position, counted from one, or undefined when every entry is valid
 */
export function invalidEntryPosition(
  ranges: AddressRanges,
  entries: readonly string[]
): number | undefined {
  const index = entries.findIndex((entry) => !ranges.isRange(entry));
  return index === -1 ? undefined : index + 1;
}

/**
 * @function allowlistCovers
 * @description Whether a list covers an address; an empty list covers none.
 * @param ranges - Reads an entry
 * @param entries - The list's entries
 * @param address - The address to look for, as the API resolved it
 * @returns `true` only when an entry includes the address
 */
export function allowlistCovers(
  ranges: AddressRanges,
  entries: readonly string[],
  address: string
): boolean {
  return entries.some((entry) => ranges.includes(entry, address));
}
