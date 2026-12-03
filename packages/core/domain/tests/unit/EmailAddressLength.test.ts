/**
 * @file EmailAddressLength.test.ts
 * @description The longest address the domain accepts, at each entry point that takes one:
 *   `Account.create`, `Account.updateEmail` and `CustomerUser.create` refuse an address longer
 *   than `MAX_EMAIL_ADDRESS_LENGTH` with their InvalidValueError on `email`, accept a well-formed
 *   address of exactly that length, and refuse an adversarial address before their format
 *   pattern runs over it.
 * @layer infrastructure
 */
import { describe, it, beforeEach } from "vitest";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import type { Result } from "@shared/types";
import { Account } from "@core/domain/entities/Account.js";
import { CustomerUser, type CreateCustomerUserInput } from "@core/domain/entities/CustomerUser.js";
import { InvalidValueError } from "@core/domain/errors/index.js";
import { normalizeEmail } from "@core/domain/value-objects/EmailAddress.js";

/**
 * The longest address RFC 5321 leaves room for. A literal, so the cases pin the number the
 * entities enforce and fail when `MAX_EMAIL_ADDRESS_LENGTH` moves.
 */
const LONGEST_ADDRESS = 254;

/** The longest local part RFC 5321 allows, and the longest DNS label. */
const LOCAL_PART = "l".repeat(64);
const FULL_LABEL = "d".repeat(63);

/** The length of the adversarial input, on which a format pattern with no bound takes seconds. */
const ADVERSARIAL_LENGTH = 100_000;
/** A bounded check takes microseconds; a format pattern with no bound takes about 90 ms on 20 kB and grows with the square of the length. */
const QUICK_MS = 250;

/** The longest local part, two full labels and `lastLabel`, under `.com`. */
function addressWithLastLabel(lastLabel: string): string {
  return `${LOCAL_PART}@${FULL_LABEL}.${FULL_LABEL}.${lastLabel}.com`;
}

/** A well-formed address of exactly `length` characters, its last label taking up the rest. */
function makeAddressOfLength(length: number): string {
  const fixedLength = addressWithLastLabel("").length;
  return addressWithLastLabel("d".repeat(length - fixedLength));
}

/** A failing input the unbounded pattern backtracks over quadratically: dots between two `@`. */
function makeAdversarialAddress(): string {
  return `a@${".".repeat(ADVERSARIAL_LENGTH - 3)}@`;
}

function makeCustomerInput(
  overrides: Partial<CreateCustomerUserInput> = {}
): CreateCustomerUserInput {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    accountId: "acc-001",
    email: "customer@example.com",
    passwordHash: "$argon2id$v=19$hashed",
    firstName: "Jane",
    lastName: "Doe",
    roleId: "role-member",
    roleName: "MEMBER",
    roleLevel: 20,
    permissions: new Set(["post:read"]),
    ...overrides,
  };
}

function makeAccount(): Account {
  const created = Account.create({ email: "owner@example.com", name: "Acme" });
  assert.ok(created.ok, "the fixture account is valid");
  return created.value;
}

/** Holds the refusal every entry point gives an address it does not accept. */
function expectRefusedEmail(result: Result<unknown, unknown>): void {
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.ok(result.error instanceof InvalidValueError);
  assert.equal(result.error.field, "email");
}

describe("the longest e-mail address the domain accepts", () => {
  let atBound: string;
  let overBound: string;

  beforeEach(() => {
    atBound = makeAddressOfLength(LONGEST_ADDRESS);
    overBound = makeAddressOfLength(LONGEST_ADDRESS + 1);
  });

  describe("Account.create", () => {
    it("returns InvalidValueError on email when the address is one character over the bound", () => {
      expectRefusedEmail(Account.create({ email: overBound, name: "Acme" }));
    });

    it("creates the account when the address is exactly at the bound", () => {
      const result = Account.create({ email: atBound, name: "Acme" });

      assert.ok(result.ok);
      assert.equal(result.value.email, normalizeEmail(atBound));
    });
  });

  describe("Account.updateEmail", () => {
    it("returns InvalidValueError on email when the address is one character over the bound", () => {
      const account = makeAccount();

      expectRefusedEmail(account.updateEmail(overBound));
      assert.equal(account.email, "owner@example.com");
    });

    it("changes the address when the new one is exactly at the bound", () => {
      const account = makeAccount();

      const result = account.updateEmail(atBound);

      assert.ok(result.ok);
      assert.equal(account.email, normalizeEmail(atBound));
    });
  });

  describe("CustomerUser.create", () => {
    it("returns InvalidValueError on email when the address is one character over the bound", () => {
      expectRefusedEmail(CustomerUser.create(makeCustomerInput({ email: overBound })));
    });

    it("creates the user when the address is exactly at the bound", () => {
      const result = CustomerUser.create(makeCustomerInput({ email: atBound }));

      assert.ok(result.ok);
      assert.equal(result.value.email, normalizeEmail(atBound));
    });
  });

  describe("an adversarial address", () => {
    // A synchronous pattern blocks the timer a test timeout relies on, so the time is measured.
    it("is refused by every entry point within the time a bounded check takes", () => {
      const address = makeAdversarialAddress();
      const account = makeAccount();

      const started = performance.now();
      const created = Account.create({ email: address, name: "Acme" });
      const updated = account.updateEmail(address);
      const customer = CustomerUser.create(makeCustomerInput({ email: address }));
      const elapsed = performance.now() - started;

      expectRefusedEmail(created);
      expectRefusedEmail(updated);
      expectRefusedEmail(customer);
      assert.ok(elapsed < QUICK_MS, `the three refusals took ${elapsed} ms`);
    });
  });
});
