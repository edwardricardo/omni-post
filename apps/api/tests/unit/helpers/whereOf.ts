/**
 * @file whereOf.ts
 * @description Reads back the condition of the raw query a repository handed to a stubbed Prisma
 *   client: everything after its `WHERE`, to the end of the statement, with each bound value
 *   written in its place. A test compares it whole, so a condition added to it is seen as much as
 *   one taken away.
 * @layer infrastructure
 */

/** What `Prisma.sql` gives, and what a stub of it keeps: the template's strings and its values. */
interface RawQuery {
  readonly strings: readonly string[];
  readonly values: readonly unknown[];
}

/** What a stub records of its calls. */
interface Stub {
  readonly mock: { readonly lastCall?: readonly unknown[] | undefined };
}

/**
 * @description The condition of the last raw query a stubbed `$queryRaw` or `$executeRaw` got.
 * @param raw - The stub, called at least once with a `Prisma.sql` query
 * @returns The statement after its first `WHERE`, on one line, a bound string in double quotes and
 *   any other value as JSON
 */
export function whereOf(raw: Stub): string {
  const { strings, values } = raw.mock.lastCall?.[0] as RawQuery;
  const sql = strings
    .map((text, index) => (index === 0 ? text : `${JSON.stringify(values[index - 1])}${text}`))
    .join("")
    .replace(/\s+/g, " ")
    .trim();
  return sql.slice(sql.indexOf("WHERE ") + "WHERE ".length);
}
