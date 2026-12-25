# ADR-0051: Every outgoing request of the servers goes through one guarded fetch

- **Status**: Accepted
- **Date**: 2026-12-24
- **Decision-makers**: Maintainer ([GOVERNANCE.md](../GOVERNANCE.md))
- **Consulted**: —
- **Informed**: Product Owner
- **Supersedes**: —
- **Superseded by**: —
- **Related**: [SECURITY_CANON.md](../security/SECURITY_CANON.md) §Outgoing requests (the rule);
  [ADR-0018](ADR-0018-dependency-freshness-canon.md) (the terms `undici` is pinned under)

## Context

The API and the workers send requests to addresses they did not choose:

- a customer gives the address of a webhook, of a notification channel, of a single sign-on issuer
  and of the media of a post;
- an administrator gives the endpoint of the storage settings;
- a third party's answer gives the endpoints of a single sign-on provider, a Bluesky account's
  server and the address of an upload.

Nothing kept one of those requests from reaching a machine of our own network. The checks at the
moment of saving read the address as text, most of them only its `https://` prefix, and a text says
nothing of where a name resolves nor of where a redirection leads.

## Decision

1. `@packages/egress` exports one function, `guardedFetch`: the platform's `fetch` over connections
   that reach the public internet alone.
2. It refuses, with `EGRESS_DESTINATION_REFUSED`: a protocol other than `http` and `https`; an
   address of a block that the IANA special-purpose registries do not mark globally reachable
   (private, loopback, link-local, shared, documentation, metadata services among them) or that is
   multicast; an IPv6 form that carries an IPv4 address inside; and a name when any one of the
   addresses it resolves to is such an address. The list and its sources are in
   [`publicAddress.ts`](../../packages/egress/src/publicAddress.ts).
3. The address is checked where the connection opens, and the connection goes to the address that
   was checked. A redirection opens its connection the same way, so each hop is checked.
4. Every `fetch` of the servers is `guardedFetch`, the ones to a fixed host too.
5. Nothing turns the guard off: no variable, no parameter, no test hook. The package exports no way
   to build a `fetch` over another policy.
6. A webhook and a notification follow no redirection.
7. A refusal says that the address was refused and never what a name resolved to, in the answer and
   in the log.
8. The core imports no transport: a service of the core that sends a request receives the function,
   or `HttpClientPort`, from the composition root.
9. A lint rule refuses the platform's `fetch` and the modules that open connections in every package
   and every script of the servers but the ones it names, which are the guard itself and the packages
   that run in a browser (`eslint.config.ts`; `guardedEgressLint.test.ts` holds its red path).

## Rationale

- **At the connection, not before it.** A name checked first and connected to later can answer
  differently the second time, which the OWASP cheat sheet names: checking the DNS answer
  separately does not prevent rebinding. One resolution, whose result is the address the socket
  takes, leaves no second answer to use.
- **Fixed hosts too.** The cost is one import. The gain is a rule with no exception: nobody has to
  decide, and nobody has to review, whether an address is fixed, and a fixed host that answers with
  a redirection is covered.
- **`undici` as a direct dependency.** The dispatcher is what the `fetch` of Node takes to open its
  connections, and `undici` is the package that builds one: `Agent` for the dispatcher and
  `buildConnector` for its sockets. Node ships its own copy and exports neither. The version,
  8.14.1, is the one the lockfile already held through `jsdom`, so no new code entered the tree.

## What it does not cover

- **SDKs with a transport of their own**, whose hosts are fixed: `openai`, `@anthropic-ai/sdk`,
  `@google/genai`, `stripe`, `@paddle/paddle-node-sdk`, `twitter-api-v2`, Google's client for
  YouTube, the AWS client of the storage, Sentry and the OpenTelemetry exporter. An SDK whose
  address someone gives receives `guardedFetch` through its own option, as `openid-client` does.
- **`ffmpeg` and `ffprobe`**, child processes: they open no connection of ours to guard, so they are
  given a local file and never an address, one container format and a limit of time.
- **What the lint rule cannot read**, because it reads names: a module imported at run time, an alias
  of the global object and a plain JavaScript script. The review of a change holds those.
- **PostgreSQL and Redis**, which are internal by design.
- **The portals**: their servers send to the backend alone, whose address is the operator's.
- **An address of ours that is public.** The guard knows ranges, not owners.

The network closes what the code cannot: the deployment checklist asks for it as a layer of its own
([DEPLOYMENT_CHECKLIST.md](../deployment/DEPLOYMENT_CHECKLIST.md) §Infrastructure).

## Alternatives Considered

- **A check of the address when it is saved.** Not instead: a name can change its answer after it
  is saved. It is worth having for the message it gives, and it is a plan row.
- **A list of allowed hosts.** Rejected: a customer's webhook, issuer and media live anywhere.
- **An egress proxy.** Not instead: it is a service to run, and the platform that will hold the
  images is not chosen. The network layer asked for above is the same defence without one.
- **The network layer alone.** Rejected: it is invisible to the code, no test shows it, and it is
  absent from a development machine.

## Consequences

- A storage endpoint, a webhook receiver or an identity provider inside a private network cannot be
  reached, and the connection test of the storage settings says that the endpoint is unreachable.
- A development stack that serves such an endpoint on the same machine is refused too.
- A test of a caller stubs the global `fetch` or answers on the wire, as before; it cannot reach a
  server of its own on the loopback interface through the guard.
- An advisory of `undici` is now about code that carries requests in production.

## Legal impact

`none — no personal data, cookie or storage key, OAuth scope, recipient, retention period,
acceptance record or controller role changes`

## Support impact

`none — no page under docs/support/ describes a path whose answer changes`

## Deployment impact

One prerequisite is added: outgoing traffic of the API and the workers to internal ranges is closed
at the network ([DEPLOYMENT_CHECKLIST.md](../deployment/DEPLOYMENT_CHECKLIST.md) §Infrastructure).
No variable, secret or external account changes.

## Revisit if

- The runtime itself refuses a connection to a private address by configuration: the lint rule and
  the package may leave together.
- A customer needs an endpoint inside a private network: that is a product decision, with a path of
  its own, and not an exception of this guard.
- The IANA registries add or change a block.

## References

- OWASP, Server-Side Request Forgery Prevention Cheat Sheet:
  <https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html>
- IANA IPv4 Special-Purpose Address Registry:
  <https://www.iana.org/assignments/iana-ipv4-special-registry/iana-ipv4-special-registry.xhtml>
- IANA IPv6 Special-Purpose Address Registry:
  <https://www.iana.org/assignments/iana-ipv6-special-registry/iana-ipv6-special-registry.xhtml>
