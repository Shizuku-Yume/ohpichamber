# Gitea API fixtures

## Ownership

This folder holds scrubbed API recordings and the fetch double shared by Gitea and Forgejo tests. The parent Gitea documentation describes the recorded versions and their verified behavior.

## Invariants

- Routes use `METHOD /path` after `/api/v1`, without the query. `/api/forgejo/v1/version` uses `GET /forgejo/version`.
- Routes contain JSON, text, a `Response`, or a synchronous or asynchronous handler of the recorded call. Missing routes answer 404; explicit `undefined` route bodies fail JSON cloning.
- Calls retain the method, URL, original headers, redirect mode, and parsed JSON body. The client sends serialized JSON strings and `undefined` when there is no body; invalid request JSON fails before recording.
- Responses pass through unchanged. Text uses `text/plain`; other bodies make a JSON stringify/parse round trip before `Response.json`.

## Decisions

### Why request bodies are serialized JSON strings

The double models the Gitea client, which serializes JSON write bodies before calling `fetch` rather than passing streams, form data, or binary bodies.

### Why text detection uses the shared string guard

`isFixtureText` delegates to `isString` from `shared/guards.js` (primitive strings only), selecting `text/plain` for string route fixtures and `Response.json` for structured JSON values.
