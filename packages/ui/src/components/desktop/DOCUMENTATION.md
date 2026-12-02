# Desktop controls

## Ownership

This module owns the desktop instance menu, host-switching UI, project app
launcher, and custom window controls. Host configuration, status storage,
runtime transport, and native window operations belong to `src/lib` and the
Electron shell.

## Invariants

- The menu trigger and switcher header resolve the current instance through the
  same resolver, including runtime fallback when saved instances are missing.
  Endpoint-change notifications refresh the sidebar label.
- The default label names only a selectable host; Local is omitted when no local
  server exists.
- Remote update checks are status-only and preserve `installBlocked` from shared
  response parsing so unusable update commands are never offered.
- The switcher keyboard shortcut opens the sidebar before its footer menu so a
  collapsed sidebar does not give the menu a zero-width anchor.
- Configuration is authoritative for pruning host statuses; an in-flight probe
  cannot treat a host as removed before configuration loads.
- Selecting an SSH instance or opening it in a new window connects the tunnel
  first and reloads the host entry for the rewritten forward URL and client
  token; a new tunnel invalidates cached probes for the previous forward.
- On an SSH instance, `OpenInAppButton` lists only installed editors in
  `OPEN_IN_SSH_APP_IDS`. It captures the window's runtime key before awaiting,
  refuses if the window switched instances mid-request, and reports distinct
  failure messages (`packages/electron/DOCUMENTATION.md`).
- New-window opens are tracked per host at module scope while the menu unmounts.
  Pending SSH connects block host-list saves (default star, edit) until the
  refreshed forward URL and client token replace the menu/switcher store entry;
  non-SSH window opens do not block saves.
- Switch probes publish their final direct-or-relay outcome once so transient
  direct failures do not flash over a usable relay connection.
- Closing a switch-check dialog preserves the current instance, skips relay
  setup if cancelled after direct check, and closes any unadopted relay tunnel.
  The closing dialog keeps its host label through fade-out.
- Relay-only rows display the connection type rather than a raw `relay://` URI.
- Both window-control styles keep their physical edge and button order across
  all text directions. Traffic-light hit targets preserve the titlebar band and
  circle spacing, separate from Windows flush-edge controls.

## Decisions

### Why shared host statuses and not component-local state

Opening the dropdown remounts its content while startup warms the shared status
store. Keeping results in the store preserves measured latency across opens and
falls back to an active connection as success only when no probe exists yet.

### Why cached switch probes and not an unconditional second probe

Usable probes cached by the dropdown avoid extra switch latency; pending probes
run a fresh check before navigation so a window is not stranded on an
unavailable host.

### Why relay adoption and not a second tunnel handshake

Adopting a probe's retained tunnel into the singleton E2EE tunnel registry
avoids opening a duplicate WebSocket and handshake; background candidate refresh
still discovers LAN address changes.

### Why host-based new windows and not fixed relay URLs

Relay-capable hosts need the new window to choose direct or tunnel transport on
startup, which a fixed navigation URL cannot express.

### Why shell-assisted Local switching

Pages served by a remote origin cannot reach the local loopback server directly,
so switching to Local asks the desktop shell to load the local UI; same-origin
app pages switch runtime endpoints in place.

### Why memoize the project app launcher

The header re-renders on session updates while directory and class props remain
unchanged.

### Why fixed traffic-light colors and measured control widths

macOS traffic-light colors reproduce native window chrome outside theme status
tokens with translucent black glyphs. `TitlebarLeftControls` measures the
cluster via `ResizeObserver` so left-side classic controls update reserved
titlebar width automatically; the classic close button pairs solid error red
with its authored foreground rather than the translucent error-background token.
