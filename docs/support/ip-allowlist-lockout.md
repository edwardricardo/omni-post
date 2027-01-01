---
feature: ip-allowlist-lockout
owner: Maintainer
status: live
verified:
  sha: 1d34d7ed35e972b71e5b1677caafd6a882d020a4
  date: 2026-12-31
  by: agent session (run on the change that adds it, over this commit)
paths:
  - packages/core/compliance/src/AdministratorAddressPolicy.ts
  - packages/core/compliance/src/UpdateSecuritySettingsUseCase.ts
  - packages/core/compliance/src/TurnOffIpAllowlistUseCase.ts
  - packages/shared/src/error-registry/domains/security.ts
  - apps/api/src/auth/sessionStateGuard.ts
  - apps/api/src/admin/auth/adminAuthMiddleware.ts
  - apps/api/src/cli/turnOffIpAllowlist.ts
  - apps/api/src/cli/turnOffIpAllowlistCommand.ts
  - apps/api/src/infrastructure/container/turnOffIpAllowlistProcess.ts
  - apps/admin/components/compliance/SecuritySettingsForm.tsx
covers:
  - Limit the administration to a list of network addresses
  - Let an administrator back in when the address list shuts everyone out
legal:
  - register:4
  - register:5
  - personal-data:details
---

# An administrator is locked out by the address list

## What it does for the user

An administrator can limit the administration portal to a list of network addresses, in Compliance, Security, "IP Allowlist". While the list is on, everything an administrator does from any other address is refused, the sign-in included; only signing out still works. When no administrator is at an address the list covers any more, because the office changed its network or the only covered administrator left, an operator turns the list off with a command run where the API runs. Members are never affected.

## How it works end to end

Every administrator's request passes `admitAdministrator` (`apps/api/src/auth/sessionStateGuard.ts`), and the routes with no session (the sign-in, the renewal, the required password change and both steps of a reset) pass `requireAdministratorAddress` (`apps/api/src/admin/auth/adminAuthMiddleware.ts`). Both ask `AdministratorAddressPolicy` whether the list, stored in the one row of `SecuritySettings`, covers the address `resolveClientIp` gives. An address outside it is answered 403 `IP_NOT_ALLOWED`, and settings that cannot be read 503. The database refuses a list that is on with no entry (the constraint `SecuritySettings_ipAllowlist_entry_while_on_check`); that each entry is an address or a range is checked by the save, not by the database.

The portal saves the list through `PUT /admin/compliance/settings/security` (`UpdateSecuritySettingsUseCase`), which refuses to turn it on, or to change it while it is on, unless it covers the address the save comes from. So the administrator who saves the list is never shut out by that save; the others are when it leaves out their addresses, and anyone is when their address changes afterwards.

### Turning the list off

The command runs in the API's environment and needs no terminal:

```bash
# In a container of the API's image, from its working directory /app
docker exec <container> /nodejs/bin/node dist/cli/turnOffIpAllowlist.js

# From a checkout, in apps/api
pnpm --silent turn-off-ip-allowlist
```

`TurnOffIpAllowlistUseCase` turns the list off, keeps its entries and writes one audit row, `IP_ALLOWLIST_TURNED_OFF`, with the system as the actor, in one transaction. The API reads the stored list on each administrator's request, so every process of it applies the change from its next one. No option turns the list on: an administrator does it from the portal. On success it prints one line and exits 0:

```text
The IP allowlist is off and keeps its entries: the API applies it from its next request.
```

The command opens the database alone. Every other outcome goes to standard error and ends with `Code: <CODE>`:

| Exit | Code                                                                                                      | What it means                                                                                           |
| ---- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| 1    | `IP_ALLOWLIST_ALREADY_OFF`                                                                                | The list was already off and nothing changed: the refusal the administrator sees has another cause      |
| 1    | `SECURITY_SETTINGS_CHANGED_SINCE_READ`                                                                    | An administrator saved the security settings at the same moment; nothing changed. Run it again          |
| 1    | `DATABASE_UNREACHABLE`, `ENV_VARIABLES_REFUSED`, `IP_ALLOWLIST_COMMAND_SETUP_FAILED`                      | The command does not run in the API's environment, or the database does not answer; nothing changed     |
| 1    | `SECURITY_SETTINGS_READ_FAILED`, `SECURITY_SETTINGS_WRITE_FAILED`, `SECURITY_SETTINGS_AUDIT_WRITE_FAILED` | A step failed and nothing changed                                                                       |
| 1    | `SECURITY_SETTINGS_OUTCOME_UNKNOWN`, `IP_ALLOWLIST_TURN_OFF_NO_ANSWER`                                    | Whether the list is off is not known: run it again, and `IP_ALLOWLIST_ALREADY_OFF` then says that it is |
| 2    | `IP_ALLOWLIST_COMMAND_ARGUMENT_UNKNOWN`                                                                   | It takes no argument but `--help`                                                                       |

`IP_ALLOWLIST_COMMAND_CLOSE_FAILED` after an outcome changes nothing of it: only the release of the database connection failed.

## Where to look when a ticket opens

- **Identify the request**: the API writes one `warn` line per refusal, with `code` `IP_NOT_ALLOWED` and `clientIp`, the address it saw. That address is what the list has to cover.
- **Metrics**: none of its own; the 403 answers count in the HTTP metrics.
- **Admin screens**: Compliance, Security shows the list to an administrator who can still sign in.
- **Database**: `SELECT "ipAllowlistEnabled", "ipAllowlist", "updatedBy", "updatedAt" FROM "SecuritySettings";` No row means that no settings were ever saved, and the list is off; an empty `ipAllowlist`, shown as `NULL` or `{}`, is a list with no entry. An empty `updatedBy` means that no administrator made the last change: the command did, the migration `20261231140000_ip_allowlist_on_needs_an_entry` turned off a list that was on with no entry, or nothing was saved since the installation. `AuditLog` tells which: `SECURITY_SETTINGS_UPDATED` is a save, `IP_ALLOWLIST_TURNED_OFF` the command, and the migration leaves no row. Do not write the row by hand: the command and the portal leave the audit record a change needs.
- **Queues and jobs**: none.
- **Provider side**: none.

## Known failure modes

| The ticket looks like                                                      | Usually because                                                                                                                                                                    | Check                                      | Fix or escalate                                                                                                                                                                     |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "Access from this network address is not allowed" at the sign-in           | The administrator's address is not in the list                                                                                                                                     | `clientIp` of the refusal against the list | Another administrator at a covered address, whose role may save the settings, adds it; with none left, the operator runs the command                                                |
| Every administrator is refused at once, and `clientIp` is the same for all | The API sees the portal's or a proxy's address instead of each administrator's: `TRUSTED_PROXY_MODE` is not `trusted-ranges`, or `TRUSTED_PROXY_RANGES` no longer lists that proxy | `clientIp` against the portal's address    | Run the command, correct the two variables ([DEPLOYMENT_CHECKLIST.md](../deployment/DEPLOYMENT_CHECKLIST.md)), and turn the list on again only once `clientIp` is each person's own |
| Every administrator is refused at once, each from an address of their own  | None of the entries of the stored list covers any of them                                                                                                                          | The row's `ipAllowlist`                    | Run the command; the list is turned on again from the portal, with entries that cover them                                                                                          |
| A signed-in administrator is sent back to the sign-in, which then refuses  | The administrator moved to another network: the check is made on every request, not only at the sign-in                                                                            | `clientIp` before and after                | As in the first row                                                                                                                                                                 |
| "Nothing was saved: the IP allowlist would be on without covering …"       | The list being saved leaves out the address the administrator saves from, which the message names                                                                                  | That address against the list              | Add the address or a range that includes it. When it is not the administrator's own address, see the second row                                                                     |
| The form shows the settings and no Save button                             | The administrator's role does not hold `system:configure`                                                                                                                          | The role's permissions, in Security        | A super administrator grants it, or makes the change                                                                                                                                |
| The command says that the list was already off                             | The refusal is not `IP_NOT_ALLOWED`: a 403 can also be `PERMISSION_DENIED`, `CSRF_MISSING` or `CSRF_INVALID`                                                                       | The `code` of the answer                   | Sign out and in again for the two CSRF codes; the role's permissions for the first                                                                                                  |

## Configuration

`TRUSTED_PROXY_MODE` and `TRUSTED_PROXY_RANGES` decide which address the API sees; an operator sets them in the API's environment. The list itself is saved in the portal by an administrator whose role holds `system:configure`; one who holds only `audit:read` sees it and is offered no change.

## Data and privacy

`SecuritySettings.ipAllowlist` holds network addresses an administrator typed, which can be a person's own. The audit rows of a save keep the list as it was saved in `AuditLog.details`, for the audit log's retention. A refusal's log line holds the client's address.

## Related documents

- [AUTH.md §What an administrator's request must carry](../security/AUTH.md#what-an-administrators-request-must-carry)
- [SECURITY_CANON.md §Rate Limiting](../security/SECURITY_CANON.md#rate-limiting--client-ip-derivation-behind-proxies), for the address
- [ERROR_CODES.md](../api/ERROR_CODES.md), domain `security`

## Verification

Last verified against main 1d34d7ed35e972b71e5b1677caafd6a882d020a4 on 2026-12-31 by agent session (run on the change that adds it, over this commit)
