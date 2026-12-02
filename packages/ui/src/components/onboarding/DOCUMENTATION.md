# Onboarding

## Ownership

This module owns the first-launch host chooser, desktop connection recovery,
the remote connection form shared by onboarding and recovery, and the legacy
data notice (`LegacyDataNotice`). Host persistence, probing, pairing import, and
URL normalization belong to `lib/desktopHosts`; the desktop shell owns the boot
outcome and app restart.

## Invariants

- Recording the first choice in desktop sets `initialHostChoiceCompleted`.
  Choosing local also sets `defaultHostId: 'local'`; choosing remote leaves the
  stored default untouched until a connection succeeds.
- In `RemoteConnectionForm`, `ok` and `update-recommended` probes allow
  connecting (`status` error blocks only on `wrong-service`, `unreachable`, and
  `incompatible`). `ok` renders a success banner with latency instead of a
  status message key.
- Saving a remote connection or importing a pairing link writes the host entry,
  sets `defaultHostId` and `initialHostChoiceCompleted: true`, and restarts the
  desktop app (or follows `redeemUrl` when present).
- From recovery, `remote-wrong-service` clears `initialUrl` and `initialLabel`
  so the remote form does not prefill a URL known to belong to another service.
- Selecting "Use Local" from recovery persists `defaultHostId: 'local'` and
  `initialHostChoiceCompleted: true`, then restarts the desktop app or reloads
  outside the desktop shell.
- `LegacyDataNotice` checks `/api/host/legacy-data` once per runtime key unless
  dismissed in storage for that key.

## Decisions

### Why the recovery subflow resets on prop changes

The remote form inside `RecoveryScreen` belongs to one recovery target.
`OnboardingScreen` clears `showRecoveryRemoteForm` when `mode`,
`recoveryVariant`, `recoveryHostUrl`, or `recoveryHostLabel` changes so a form
left open for one target cannot stay on screen for another.
