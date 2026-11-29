# Session assist

Next-prompt suggestions run on the OMP worker side at completed `agent_end`
(`packages/agent-service/src/worker/suggestion.ts`), using OMP's
`runEphemeralTurn` with `composer-prediction-user.md` on the session model or the
small model, configured by the setting `suggestion.generator: session | small | off`.
Suggestions are published as transient canonical events (`session.suggestion`),
cleared on the next send, and are no longer persisted in session metadata.

Native recaps are owned by OMP's `enableIdleMaintenance` (`session.recap`).

The legacy Host suggestion runtime, quiet window (`IDLE_QUIET_MS`), metadata
persistence, and `evaluateTurn` suggestion gates have been deleted.

## Retained Host Modules

- `context.js` reads bounded history and constructs human turns. It is retained
  for `routing/runtime.js` and `session-work/runtime.js` (`loadSettledTurns`,
  `loadAssistContext`). Tool payloads never enter this view; only the bounded
  activity record below does.
- `activity.js` reduces canonical `tool_call`, `tool_result`, and
  `async_job_result` notice parts to the short record of what ran in a turn:
  names and outcomes, never tool outputs, file contents, or raw arguments.
- `prompt.js` contains assist prompt formatting helpers and fits the activity
  record within the prompt budget by dropping whole entries (`+N more`).
- `runtime.js` provides `createSessionAssistRuntime`, which observes canonical
  events to trigger `onTurnSettled` for stream lease teardown.

The normalized records retain canonical message IDs and creation times, not SDK
file snapshots or per-turn diffs. `loadAssistContext` checks the final message
before exposing it as `last`. Array lookups remain optional, and an earlier
human turn can have no assistant reply.

### The record of what ran

Each turn in the prompt ends with a record read from its canonical tool parts:
names of changed files (from `editPreview.files`, `tool_result.output.details`,
or completed `write`/`edit` paths), shell commands with their outcome, subagent
descriptions with their outcome, and counts of other tools, newest first, with
counts that include a failure ahead of the rest. A turn without tool calls says
`none`. A background job starts as "started in background" and settles from its
`async_job_result` notice part when that arrives. Command descriptions keep
only the program basename, one lowercase subcommand, a script file basename or
bare flag, the script name after `run`, and a redirect-target basename. What is
stripped: leading env assignments (`KEY=value` prefixes), quoted arguments,
heredoc bodies, and command substitutions — the usual places a credential or
payload hides. The stripping is a budget-and-shape measure, not a secrecy
guarantee: basenames of changed files and scripts, subcommand names, redirect
targets, and subagent descriptions still go into the recap prompt, and any of
them can name something sensitive (a file called `.env.production` keeps its
basename). Tool outputs and file contents never enter the record at all.
Completed turns that worked solely through tools with no assistant prose
remain settled turns with their activity record attached.
