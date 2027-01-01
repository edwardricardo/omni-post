/**
 * @file IpaddrAddressRanges.ts
 * @description The entries of the administration's IP allowlist, read with `ipaddr.js`, the
 *              library `resolveClientIp` normalizes every client address with.
 * @layer infrastructure
 */
// A default import, for the reason `resolveClientIp.ts` gives.
import ipaddr from "ipaddr.js";
import type { AddressRanges } from "@core/compliance/addressAllowlist.js";

/** An address and how many of its leading bits count. */
type Range = [ipaddr.IPv4 | ipaddr.IPv6, number];

/** How many bits of an IPv4-mapped IPv6 address come before the IPv4 address it holds. */
const MAPPED_PREFIX_BITS = 96;

const PREFIX = /^(0|[1-9]\d{0,2})$/;

/**
 * Reads an address, or undefined for a text that is not one. The library also reads the octal,
 * hexadecimal and shortened spellings of an IPv4 address, which people and programs read in
 * different ways, so only four decimal parts are taken. A zone names an interface of one machine,
 * so an address that carries one identifies nobody here.
 */
function parseAddress(text: string): ipaddr.IPv4 | ipaddr.IPv6 | undefined {
  if (ipaddr.IPv4.isValidFourPartDecimal(text)) return ipaddr.IPv4.parse(text);
  return ipaddr.IPv6.isValid(text) && !text.includes("%") ? ipaddr.IPv6.parse(text) : undefined;
}

/** Reads an entry, or undefined when it is neither an address nor a CIDR range. */
function parseRange(entry: string): Range | undefined {
  const slash = entry.indexOf("/");
  const address = parseAddress(slash === -1 ? entry : entry.slice(0, slash));
  if (address === undefined) return undefined;
  const longest = address.toByteArray().length * 8;
  if (slash === -1) return [address, longest];
  const written = entry.slice(slash + 1);
  return PREFIX.test(written) && Number(written) <= longest
    ? [address, Number(written)]
    : undefined;
}

/** A range of IPv4-mapped addresses as the IPv4 range it is; any other range unchanged. */
function collapseMapped([address, prefix]: Range): Range {
  return address instanceof ipaddr.IPv6 &&
    address.isIPv4MappedAddress() &&
    prefix >= MAPPED_PREFIX_BITS
    ? [address.toIPv4Address(), prefix - MAPPED_PREFIX_BITS]
    : [address, prefix];
}

/**
 * @class IpaddrAddressRanges
 * @description Reads an IP address or a CIDR range, and whether it includes an address.
 */
export class IpaddrAddressRanges implements AddressRanges {
  /**
   * @method isRange
   * @description Whether an entry is an IP address or a CIDR range.
   * @param entry - The entry as written
   * @returns `false` for any other text, a host name and an address with a zone included
   */
  isRange(entry: string): boolean {
    return parseRange(entry) !== undefined;
  }

  /**
   * @method includes
   * @description Whether an entry includes an address. The IPv4-mapped spelling of an address or
   *   of a range is read as the IPv4 one, and a range of one family includes no address of the
   *   other.
   * @param entry - The entry as written
   * @param address - The address, as the API resolved it
   * @returns `false` too when the entry or the address is not valid
   */
  includes(entry: string, address: string): boolean {
    const range = parseRange(entry);
    const parsed = parseRange(address);
    if (range === undefined || parsed === undefined || address.includes("/")) return false;
    const [network, prefix] = collapseMapped(range);
    const [client] = collapseMapped(parsed);
    return client.kind() === network.kind() && client.match(network, prefix);
  }
}
