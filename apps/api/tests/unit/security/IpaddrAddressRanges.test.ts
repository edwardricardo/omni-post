/**
 * @file IpaddrAddressRanges.test.ts
 * @description Unit tests of the IP allowlist's two readings over the library that reads its
 *   entries: what an entry may be, and which addresses a list covers.
 * @layer infrastructure
 */
import { describe, expect, it } from "vitest";
import { allowlistCovers, invalidEntryPosition } from "@core/compliance/addressAllowlist.js";
import { IpaddrAddressRanges } from "../../../src/security/IpaddrAddressRanges.js";

const ranges = new IpaddrAddressRanges();

describe("allowlistCovers", () => {
  it.each([
    ["the same IPv4 address", ["10.0.0.1"], "10.0.0.1"],
    ["an IPv4 range", ["192.0.2.0/24"], "192.0.2.200"],
    ["a range written with host bits", ["192.0.2.77/24"], "192.0.2.200"],
    ["another spelling of an IPv6 address", ["2001:DB8:0:0::1"], "2001:db8::1"],
    ["an IPv6 range", ["2001:db8::/32"], "2001:db8:ffff::1"],
    ["the IPv4-mapped spelling of a covered IPv4 address", ["10.0.0.0/8"], "::ffff:10.1.2.3"],
    ["an IPv4 address whose entry is IPv4-mapped", ["::ffff:10.1.2.3"], "10.1.2.3"],
    ["an IPv4 address in a range of IPv4-mapped ones", ["::ffff:10.0.0.0/104"], "10.1.2.3"],
    ["an entry that is not the first", ["198.51.100.1", "10.0.0.0/8"], "10.1.2.3"],
  ])("returns true for %s", (_what, entries, address) => {
    expect(allowlistCovers(ranges, entries, address)).toBe(true);
  });

  it.each([
    ["an empty list", [], "10.0.0.1"],
    ["an address outside a range", ["192.0.2.0/25"], "192.0.2.200"],
    ["an address that starts as an entry does", ["10.0.0.1"], "10.0.0.10"],
    ["an IPv6 address against an IPv4 range that covers everything", ["0.0.0.0/0"], "2001:db8::1"],
    ["an IPv4 address against an IPv6 range that covers everything", ["::/0"], "10.1.2.3"],
    ["an IPv4 address outside a range of IPv4-mapped ones", ["::ffff:10.0.0.0/104"], "11.1.2.3"],
    ["a list whose only entry is no address", ["office"], "10.0.0.1"],
    ["an address that is not one", ["0.0.0.0/0", "::/0"], "unknown"],
    ["a range given as the address", ["10.0.0.0/8"], "10.0.0.0/8"],
  ])("returns false for %s", (_what, entries, address) => {
    expect(allowlistCovers(ranges, entries, address)).toBe(false);
  });

  it("reads the entries after one that is no address", () => {
    expect(allowlistCovers(ranges, ["office", "10.0.0.1"], "10.0.0.1")).toBe(true);
  });
});

describe("invalidEntryPosition", () => {
  it("returns undefined when every entry is an address or a range", () => {
    const entries = ["10.0.0.1", "0.0.0.0/0", "10.0.0.0/32", "2001:db8::1", "2001:db8::/128"];

    expect(invalidEntryPosition(ranges, entries)).toBeUndefined();
  });

  it.each([
    ["a name", "office.example.com"],
    ["nothing", ""],
    ["a space around the address", " 10.0.0.1"],
    ["three octets", "10.0.0"],
    ["an octet out of range", "10.0.0.256"],
    ["an IPv4 prefix past 32", "10.0.0.0/33"],
    ["an IPv6 prefix past 128", "2001:db8::/129"],
    ["an empty prefix", "10.0.0.0/"],
    ["a prefix that is no number", "10.0.0.0/x"],
    ["a negative prefix", "10.0.0.0/-1"],
    ["a dotted mask", "10.0.0.0/255.0.0.0"],
    ["two prefixes", "10.0.0.0/8/8"],
    ["a zone", "fe80::1%eth0"],
    ["a shortened IPv4 address", "10.1"],
    ["an octal IPv4 address", "010.0.0.1"],
    ["a hexadecimal IPv4 address", "0x0a000001"],
    ["an IPv4 address written as a number", "167772161"],
    ["a prefix with a leading zero", "10.0.0.0/08"],
  ])("returns the position of an entry that is %s", (_what, entry) => {
    expect(invalidEntryPosition(ranges, ["10.0.0.1", entry])).toBe(2);
  });
});
