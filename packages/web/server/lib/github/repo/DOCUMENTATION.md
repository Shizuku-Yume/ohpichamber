# GitHub repository resolution

## Ownership

This folder parses Git remotes, applies the neighboring host-trust policy, and resolves the repository's parent/source network through Octokit. Git execution, credentials, and HTTP resource mapping remain owned by their respective modules.

## Invariants

- Remote input applies `String(raw ?? '').trim()`. Missing or unreadable remotes return `{ repo: null, remoteUrl: null }`; an untrusted host returns `{ repo: null, remoteUrl }`.
- Network entries are ordered origin-first and inherit the origin host. Parent/source duplicates are deduplicated by normalized host, owner, and name.
- Metadata caching is credential-scoped, bounded to 200 entries, and fresh for 5 minutes. Clients without a cache identity do not reuse metadata.
- Strict reads (`strictErrors: true`) reject malformed metadata and propagate provider failures. Best-effort reads suppress 403/404 and directory-resolution failures.

## Decisions

### Why provider checks use distinct string guards

Related-repository validation (`parent`/`source`) checks `Object.prototype.toString.call(value) === '[object String]'` (accepting boxed strings), while cache-key normalization accepts only primitive strings (`typeof value === 'string'`).

### Why repository types follow their owning boundaries

Parsed remotes provide validated coordinates and URLs, while provider metadata uses Octokit's response type without claiming strict validation establishes a full repository schema. External error checks read `.status` via a non-null object/function property guard.
