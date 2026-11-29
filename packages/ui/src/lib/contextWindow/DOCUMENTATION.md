# Context panel window channel

This module owns the mechanics of putting the context panel into a window of
its own: role detection, the BroadcastChannel protocol between the main window
and the panel window, ui-store routing in the panel window, and the panel
window's split persistence.

## Files

- `role.ts` — a renderer either is the main window or a panel window. The
  panel role comes from `?contextWindow=<owner id>` in the URL, validated so a
  hand-written or stale value cannot silently claim ownership.
- `protocol.ts` — the zod-validated message union both windows speak on the
  `ohpichamber.context-window` BroadcastChannel: hello/gone (presence),
  return/close (lifecycle), follow (which directory the panel mirrors),
  action forwarding (context actions the panel routes back to the owner),
  attachments and shared-preference propagation.
- `routing.ts` — `withContextWindowRouting` wraps the ui-store slice so a
  panel window forwards the routed context actions (`openContextSurface`,
  `closeContextPanel`, tab ops, zone moves …) to its owner over the channel
  instead of applying them locally. The main window applies them itself.
- `owner.ts` — main-window side: `detachContextPanel` (Electron BrowserWindow
  or a web popup named `ohpichamber-context-<id>`), `showContextPanelWindow`,
  `bringContextPanelBack`, follow-state sync, attachment forwarding and the
  restart restore path.
- `panel.ts` — panel-window side bootstrap: handshake, apply/persist restore
  state, return-to-owner request handling.
- `store.ts` — `useContextWindowStore`: `detached` (main window) and
  `followedDirectory` (panel window) live state.
- `layoutState.ts` — panel-window placement (`bottom` means the center of the
  panel window), carry-shown-surfaces on detach, and the persisted record
  schema (`ohpichamber.context-window.v1`).
- `storage.ts` — the panel window writes shared preferences back to ui-store
  field by field (a save never overwrites what another window changed since)
  while its zone layout and open tabs live in the context-window record, so a
  panel move never moves a surface in the main window.

## Invariants

- One panel window per owner window. The owner id names the BrowserWindow or
  the browser tab that detached; a second detach from the same owner reveals
  the existing panel.
- The panel window follows the owner's directory unless the user picks
  otherwise; follow state rides the channel, never the URL. The page URL
  belongs to the main window, so `useRouter` is inert in a panel window:
  no reading, no writing, no popstate handling, no notification deep links.
- Closing the panel returns the panel to the owner (Electron asks first via
  `desktop_*_context_window`; on the web the owner hears `gone` and reopens
  the zones in place). After a desktop restart the shell answers which owner
  ids had a panel open at quit (`desktop_take_context_window_restore`, a
  one-shot read); the layout record itself never leaves the page's storage,
  and the most recently touched matching entry is the one restored.
- Layout in the panel window is physical: the center zone answers to the
  bottom zone id everywhere except presentation (labels, icons), so persisted
  placement survives moves between the main window and the panel window.
