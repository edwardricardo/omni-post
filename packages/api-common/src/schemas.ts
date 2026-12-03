/**
 * @file schemas.ts
 * @description Common Zod schema helpers shared across route handlers — UUID and
 *              boolean query flag validators. Pure validation primitives with no
 *              framework dependency.
 * @layer infrastructure
 */
import { z } from "zod";

/** UUID validation schema */
export const IdSchema = z.string().uuid({ message: "Invalid UUID format" });

/**
 * @description Boolean flag carried by a query string. Accepts exactly the
 *              strings `"true"` and `"false"` and yields a boolean; any other
 *              value (empty, other casing, `1`, `yes`, a repeated key) is
 *              refused. `z.coerce.boolean()` is not usable here because it
 *              reads every non-empty string, `"false"` included, as true.
 *              Compose with `.optional()` or `.default(...)` to choose what an
 *              absent parameter means.
 */
export const BooleanQuerySchema = z.enum(["true", "false"]).transform((value) => value === "true");
