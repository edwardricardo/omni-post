# Runbook — Channel Credentials Unreadable

> Alert: none is wired. The signals below are read from the metrics endpoint, the worker logs and the `PublishLog` table.
> Decision: ADR-0034, `docs/technical/ADR-0034-credential-model.md`: an envelope the workers cannot read is an operator's alert, never a Member's reconnection.
> Keys and rotation: [T0-A Secrets Rotation Runbook](../security/T0A_SECRETS_ROTATION_RUNBOOK.md), section 3.

## What it means

The API encrypts each channel's provider credentials before it stores them, and the workers decrypt them before they publish or ingest mentions. A row is unreadable when the workers hold no key that decrypts it: the key of the version stamped on the row is missing, it is not the key that wrote the row, or the stored value or the channel id it is bound to changed after the write.

The channel's connection to its provider is not at fault, and reconnecting it from the client portal would not tell an operator what is. Nobody asks a Member to reconnect. The workers mark no channel for reconnection for this failure, and the client portal shows a failed publish as it shows any other.

## Signals

| Where                   | What                                                                                                                                                                                                                                                                                |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Publish worker metrics  | `worker_publish_errors_total{error_type="credentials_unreadable"}`, with `content_type` `single` or `thread`; `worker_errors_by_type_total{component="publisher", error_type="credentials_unreadable", recoverable="false"}`; `omnipost_posts_publish_failed_total` moves with them |
| Mention worker metric   | `worker_mention_credentials_failed_total{reason="unreadable"}`                                                                                                                                                                                                                      |
| Repository log line     | `getChannelsByIds: channel credentials could not be decrypted`, logger `adapter:db-prisma:channel`, at `error`, with `code`, `channelId`, `keyVersion` and the decryptor's `reason`; once per row read                                                                              |
| Publish worker log line | `Worker job error`, at `error`, whose `err.code` is `CREDENTIALS_UNREADABLE`, with `channelId`, `provider` and `dedupeKey`; once per attempt                                                                                                                                        |
| Mention worker log line | `Mention job credential lookup failed`, at `error`, whose `err.code` is `CREDENTIALS_UNREADABLE`, with `channelId`, `provider`, `operation` (`search` or `fetch`) and the queue's `jobId`; once per attempt                                                                         |
| `PublishLog`            | A row with `status` `ERR` and `payload` `{ "error": "CREDENTIALS_UNREADABLE", "keyVersion": <n>, "correlationId": <id> }`                                                                                                                                                           |
| The queue's failed job  | Its failure reason is the registry's sentence for `CREDENTIALS_UNREADABLE`, which names the key version and nothing else                                                                                                                                                            |

None of these carries a key, a plaintext credential or a column of the stored envelope. The per-provider failure counter does not move: no provider was called.

Each failed job is retried by its queue's policy (the publish queue makes three attempts with exponential backoff). No retry passes until the keys are repaired, and each attempt reads one row and calls no provider. The mentions of an affected channel are not ingested until then.

## Causes

1. A worker without the key of a version: the rows carry a key version the workers' `PLATFORM_ENCRYPTION_KEY_VERSION` does not name and that none of `PLATFORM_ENCRYPTION_KEY_V1` to `PLATFORM_ENCRYPTION_KEY_V3` holds, typically after the API rotated to a new version and the workers were not given the same variables.
2. A prior-key variable that differs between the API and the workers: the same variable name holds another key on one of the two executables, so the workers decrypt with a key that did not write the row.
3. A row whose stored value or id changed: the ciphertext, its IV, its auth tag or its key version was edited, or the row was copied under another channel id. Each row is bound to its own channel id, so a copied row never decrypts.

## Checks

Every check names variables and reads versions; none prints, pastes or compares a key's value in the open.

1. Read the key versions the failures name: the `keyVersion` of the repository log line, or, from the database:

   ```sql
   SELECT payload->>'keyVersion' AS key_version, count(*)
   FROM "PublishLog"
   WHERE status = 'ERR' AND payload->>'error' = 'CREDENTIALS_UNREADABLE'
   GROUP BY 1;
   ```

2. Read the key versions the stored rows carry; the query reads the version column and no envelope column:

   ```sql
   SELECT "credentialsKeyVersion", count(*)
   FROM "Channel"
   WHERE "deletedAt" IS NULL
   GROUP BY 1;
   ```

3. On the deployment platform, compare the two executables, `api` and `workers`, by variable name: both set `PLATFORM_ENCRYPTION_KEY_VERSION` to the same number, and each version the rows carry is either that active version or one of `PLATFORM_ENCRYPTION_KEY_V1` to `PLATFORM_ENCRYPTION_KEY_V3` on both.
4. For each of those variables, confirm that both executables read it from the same secret entry of the platform's secret store, not from two entries that were filled separately.
5. If the variables agree and a single row fails, read cause 3: the `channelId` of the repository log line names the row.

## Repair

1. Give both executables the same values: the same `PLATFORM_ENCRYPTION_KEY` and `PLATFORM_ENCRYPTION_KEY_VERSION`, and every prior key whose version a stored row still carries, under the same `PLATFORM_ENCRYPTION_KEY_V<n>` name on both.
2. Restart the workers. They build their key ring when they start, so a changed variable takes effect only then, and a malformed key stops their start with a message that names the variable.
3. Confirm: the failed jobs pass on their next attempt, or are retried from the queue, and `worker_publish_errors_total{error_type="credentials_unreadable"}` and `worker_mention_credentials_failed_total{reason="unreadable"}` stop rising.
4. A row of cause 3 is not repaired by keys: it is a data-integrity incident, and the row is restored from the database's backups.

## A failed lookup: `credentials_lookup_failed` and `credentials_lookup_scope_missing`

The lookup itself can fail in three ways; this is what each one shows:

| Cause                                      | Publish worker labels                                                                           | Mention worker `reason` | `PublishLog` code                  | Repository log line                              |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------- | ----------------------- | ---------------------------------- | ------------------------------------------------ |
| The query raised                           | `error_type="credentials_lookup_failed"`, `component="database"`, `recoverable="true"`          | `lookup_failed`         | `CREDENTIALS_LOOKUP_FAILED`        | `getChannelsByIds error`, with `err` and `code`  |
| The lookup named no tenant                 | `error_type="credentials_lookup_scope_missing"`, `component="publisher"`, `recoverable="false"` | `invalid_scope`         | `CREDENTIALS_LOOKUP_SCOPE_MISSING` | `getChannelsByIds called without a tenant scope` |
| It answered a code the workers do not know | `error_type="credentials_lookup_failed"`, `component="database"`, `recoverable="true"`          | `lookup_failed`         | the code the workers did not know  | none of its own                                  |

The channel is not at fault in any of them: no channel is marked for reconnection and no key is involved. A query that raised is the database: check its health and the workers' connections to it; the post publishes on a later attempt once the database answers. A lookup that named no tenant comes from a job that carries a blank tenant: no retry passes, and the job's payload is what to read.
