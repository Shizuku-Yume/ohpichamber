# Magic Prompts

## Ownership

Server storage for Magic Prompt overrides in two scopes: global (`<data dir>/magic-prompts.json`) and project (`magicPrompts` in the checkout's `.ohpichamber/project.json`, written through `../projects`). Built-in prompt text lives only in the client (`packages/ui/src/lib/magicPrompts.ts`); the server answers which overrides apply to a directory.

- `runtime.ts` and `service.ts` must stay free of runtime imports outside this folder (with `.js` relative import specifiers).
- `routes.ts` adapts Express and returns `overridesForDirectory` for server features whose prompts run on the server (such as `walkthrough.instructions`).

## Invariants

- **Project over global over built-in, by key presence.** An empty string is a value and wins. A directory with no owning registered project gets the global map alone.
- **Directory owner:** the deepest registered project holding the directory. In a linked git worktree, the corresponding path in the primary checkout decides unless a project registered at or inside that worktree holds the directory. Paths compare with symlinks resolved (through the nearest existing ancestor when a folder does not exist yet), and worktree mapping uses git's prefix.
- **Read failure is not empty success.** A missing file or `magicPrompts` key means no overrides. An unreadable or invalid file is an error: directory reads fail, Settings reports that scope as `invalid` beside the readable scope, and writes to the invalid scope are refused without modifying the file.
- **Global entries are filtered; project maps fail whole.** Global entries with an invalid id or non-string value are dropped on read. In `.ohpichamber/project.json`, any invalid `magicPrompts` entry marks the whole project scope `invalid` instead of silently changing which prompt applies.
- **Own-property maps.** Override maps are rebuilt with `Object.defineProperty` so ids such as `__proto__` stay ordinary own properties; `undefined` deletes a key.
- **Selectors name one scope.** Selectors (`projectId`, `scope`, `sessionDirectory`) live in query parameters. Any `scope` or `projectId` in the JSON body, or any repeated/nested/ambiguous selector, returns `400` with nothing written. Unknown `projectId` returns `404`, never falling back to global. Error responses use the shared `application/problem+json` Host problem shape (`../shared/http-problem.ts`); the machine reason (`invalid_selector`, `invalid_prompt`, `project_not_found`, `global_prompts_invalid`, `project_prompts_invalid`, `project_config_invalid`, `project_checkout_missing`, `project_id_unsupported`) rides in `details.reason`, and the client (`packages/ui/src/lib/magicPrompts.ts`) reads `detail` as the message and `details.reason` as the code. `SelectorError`, `MagicPromptValidationError`, and `MagicPromptStorageError` keep their own messages as `detail` (they are written for users); any other failure answers `500` with the fixed per-operation fallback (`'Failed to read magic prompts'`, `'Failed to save magic prompt'`, `'Failed to reset magic prompt[s]'`) as `detail` — never the caught message, since storage errors carry absolute private paths — and the raw cause is logged server-side once, redacted through `redactGitText`.
- **Response shape follows the selector.** `GET` without `projectId` or `sessionDirectory` returns global state alone; with `projectId`, it returns both `global` and `project` scopes for that project.
- **Writes preserve unrelated keys.** Unknown top-level keys in `magic-prompts.json` survive; writes replace via a temporary sibling with a per-runtime write queue. Project writes touch only `magicPrompts` without repairing other fields, and remove the `magicPrompts` key when the map becomes empty.
- **Project-file refusals are mapped explicitly.** `readSharedProjectFile` invalid files surface as `status: 'invalid'`; `updateSharedProjectEntry` refusals (`shared_config_invalid`, `project checkout not found`, `projectId contains unsupported characters`) map in the project runtime to `project_config_invalid`, `project_checkout_missing`, and `project_id_unsupported`.
- **Registered projects are read on each call**, so project additions or removals take effect without a restart.

## Decisions

- **Server resolves directory ownership:** the client only knows projects and worktrees loaded in its stores; reading the project list and git at request time gives every client one answer.
- **Read-only `sessionDirectory` selector:** `sessionDirectory` is a separate query parameter for resolved directory overrides so project/scope mutations never accept it.
- **Client owns built-in text:** keeping defaults only in `packages/ui/src/lib/magicPrompts.ts` avoids duplicating prompt text across server and client builds.
- **Legacy combined key expansion:** `mergeEffectiveOverrides` expands `git.commit.generate` and `git.pr.generate` when their split `.visible` / `.instructions` keys are absent (first line → `.visible`, remainder → `.instructions`, ignoring blank parts) to preserve overrides saved by older builds.
- **Single-element query wrapping:** `routes.ts` forwards Express `req.query` values wrapped as `MagicPromptQueryValue[]` so `service.ts` enforces one non-empty string and rejects repeated or nested query values as `400`.
