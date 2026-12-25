/**
 * @file publicAddress.ts
 * @description Whether an IP address is one of the public internet. The ranges are the blocks the
 *   IANA special-purpose registries do not mark globally reachable, and the multicast ranges, which
 *   those registries do not list:
 *   https://www.iana.org/assignments/iana-ipv4-special-registry/iana-ipv4-special-registry.xhtml
 *   (updated 2026-12-08) and
 *   https://www.iana.org/assignments/iana-ipv6-special-registry/iana-ipv6-special-registry.xhtml
 *   (updated 2025-10-09), read on 2026-12-24. Every form of IPv6 that carries an IPv4 address
 *   inside is refused whole, `64:ff9b::/96` included, as the OWASP deny-list does:
 *   https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html
 * @layer infrastructure
 */
import { BlockList, isIP } from "node:net";

/** IPv4 blocks that are not the public internet, as network and prefix. */
const IPV4_NOT_PUBLIC: readonly (readonly [network: string, prefix: number])[] = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];

/** IPv6 blocks that are not the public internet, or that carry an IPv4 address inside. */
const IPV6_NOT_PUBLIC: readonly (readonly [network: string, prefix: number])[] = [
  ["::", 96],
  ["::ffff:0:0", 96],
  ["::ffff:0:0:0", 96],
  ["64:ff9b::", 96],
  ["64:ff9b:1::", 48],
  ["100::", 64],
  ["100:0:0:1::", 64],
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
  ["5f00::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
];

// One list per family: a list reads an IPv4 address as its mapped IPv6 form too, so a single one
// would hold every IPv4 address under `::ffff:0:0/96`.
const notPublicV4 = new BlockList();
for (const [network, prefix] of IPV4_NOT_PUBLIC) notPublicV4.addSubnet(network, prefix, "ipv4");
const notPublicV6 = new BlockList();
for (const [network, prefix] of IPV6_NOT_PUBLIC) notPublicV6.addSubnet(network, prefix, "ipv6");

/**
 * @function isPublicAddress
 * @description Tells an address of the public internet from any other.
 * @param address - The address, as a socket or a resolver gives it
 * @returns Whether it is public; false for a text that is no address, so nothing unread passes
 */
export function isPublicAddress(address: string): boolean {
  switch (isIP(address)) {
    case 4:
      return !notPublicV4.check(address, "ipv4");
    case 6:
      return !notPublicV6.check(address, "ipv6");
    default:
      return false;
  }
}
