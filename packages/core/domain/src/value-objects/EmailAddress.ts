/**
 * @file EmailAddress.ts
 * @description Canonical normalization for email addresses used as a registration
 *              identity, which defines what makes two typed addresses THE SAME
 *              account, and the longest address the domain accepts.
 * @layer domain
 */

/**
 * The longest e-mail address the domain accepts.
 *
 * RFC 5321, section 4.5.3.1.3 (https://www.rfc-editor.org/rfc/rfc5321#section-4.5.3.1.3):
 * "The maximum total length of a reverse-path or forward-path is 256 octets (including the
 * punctuation and element separators)." Its section 4.1.2 defines a path as
 * `"<" [ A-d-l ":" ] Mailbox ">"`, so the two angle brackets leave 254 octets to the address.
 * RFC 3696 erratum 1690, verified (https://www.rfc-editor.org/errata/eid1690), gives the same
 * number: "the upper limit on address lengths should normally be considered to be 254."
 *
 * The entities compare it with `string.length`, which counts UTF-16 code units: as many as the
 * octets of an ASCII address and never more than the octets of any address, so a non-ASCII
 * address can pass with more than 254 octets. The comparison runs before an address pattern
 * does, so no pattern runs over a longer input.
 */
export const MAX_EMAIL_ADDRESS_LENGTH = 254;

/**
 * @description Reduce an email address to its canonical identity form.
 *
 * `Foo@Example.com`, `foo@example.com` and `  FOO@EXAMPLE.COM  ` all name the
 * same account, so they must all reduce to the same stored bytes. Lowercasing
 * plus trimming is that reduction.
 *
 * WHY THIS IS ONE FUNCTION AND NOT A CONVENTION
 *   Every path that writes or looks up an address calls this one function. A
 *   lookup and a write that disagree by one `.trim()` silently stop finding each
 *   other's rows, which is how a duplicate-registration check comes to report
 *   "available" for an address that is already taken. One function makes that
 *   class of drift unrepresentable rather than merely discouraged.
 *
 * WHY LOWERCASE THE WHOLE ADDRESS
 *   RFC 5321 section 2.4 reserves case sensitivity in the LOCAL part to the receiving
 *   host, so `Foo@x.com` and `foo@x.com` MAY in principle be different mailboxes.
 *   No mail provider this product integrates with actually does that, and every
 *   one of them folds case. Treating them as one identity is therefore the
 *   behaviour users expect (they retype their address with different shift keys
 *   and expect to log in), and the alternative — case-sensitive identity — has a
 *   far worse failure mode: two accounts silently owning one human's address.
 *   This is a deliberate product decision, not an oversight of the RFC.
 *
 * IDEMPOTENT by construction: the output contains no leading/trailing whitespace
 * and no uppercase, so `normalizeEmail(normalizeEmail(x)) === normalizeEmail(x)`.
 * Both the write path and the data migration rely on that.
 *
 * NOT a validator. It does not decide whether the input IS an email — the Zod
 * schemas at the edge already do, and duplicating that here would give two
 * answers to one question. Given a non-address it returns the trimmed lowercase
 * form of whatever it was handed.
 *
 * @param email - The address as supplied by a caller, in any casing
 * @returns The canonical identity form: trimmed and lowercased
 */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}
