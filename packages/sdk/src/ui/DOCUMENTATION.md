# Guest UI kit

## Purpose

`ohpichamber-sdk/ui` is a dependency-free plain-DOM UI kit for guest panels inside the sandboxed iframe. Do not import it from `packages/ui`.

## Entrypoints

Every `mountX(root, props)` returns `{ update(partial), dispose() }`.

- `theme.ts`: `applyHostReady(ctx, document.documentElement)` writes host tokens as CSS variables (host names and `--oc-*` aliases) plus `data-oc-surface` / `data-oc-theme`; `applyHostTheme` writes tokens only. Optional syntax colors map to `--oc-syntax-{keyword,string,number,function,type,comment,variable,operator}` and matching legacy `--syntax-*` aliases.
- `button.ts`: `mountButton` with variants `default` (tinted primary), `secondary`, `outline`, `ghost`, `destructive` and sizes `default` (32px), `sm` (28px), `xs` (24px). `loading` shows a ring and blocks clicks.
- `field.ts`: `mountTextField` (`input` or `textarea` via `multiline`, optional label, helper, error, `password`, `mono`).
- `search.ts`: `mountSearchField` with leading search icon, clear button when non-empty, and Escape-to-clear.
- `select.ts`: `mountSelect` (28px trigger + popup listbox; chosen option shows a checkmark without selection fill). `searchable` adds a filter backed by `filterSelectOptions`.
- `checkbox.ts`: `mountCheckbox` (`role="checkbox"`) and `mountSwitch` (`role="switch"`).
- `tabs.ts`: `mountTabs` (pill tabs, `role="tablist"`, left/right arrow navigation).
- `badge.ts`: `mountBadge` (toned pill; exports `applyTone` shared with list and progress).
- `list.ts`: `mountList` (`role="listbox"`, leading/title/subtitle/meta/badge, Up/Down/Home/End/Enter).
- `navigation.ts`: `moveListSelection(items, currentId, key)` and `navigationKey(event)` (Ctrl+N/P mirror arrows; shared by list, select, menu, tabs).
- `empty.ts`: `mountEmpty` (centered title, body, optional outline `sm` button).
- `spinner.ts`: `mountSpinner` (16px ring, `role="status"`).
- `banner.ts`: `mountBanner` (toned box with title, body, optional `xs` outline action).
- `separator.ts`: `mountSeparator` (hairline, optional label).
- `progress.ts`: `mountProgress` (`role="progressbar"`, clamped `0..100` rounded down so 100% only shows on completion, turning green with a checkmark unless explicitly tinted).
- `menu.ts`: `mountMenu` (button trigger + `role="menu"` popup; items support `destructive`, `disabled`, `{ separator: true }`).
- `text.ts`: `mountText` (`textContent` by default; `![alt](https://…)` becomes `img`, `[label](https://…)` becomes `a` calling `onOpenUrl`; `splitTextMedia` is pure).
- `popover-anchor.ts`: `mountPopoverAnchor` binds an element to a host-positioned sandboxed popover, managing opening IDs, hover/focus intent, touch tap-to-open, scroll/removal cleanup, and focus restoration. Gate behind `ready.features.popovers`, render from `ready.popover`, and dispose before replacing rows. See [Anchored popovers](../../API.md#anchored-popovers).
- `style.ts`: exports `UI_CSS`, combining scrollbar defaults, `UI_SIZE_CSS` (geometry, bundled), and `GUEST_UI_LOOK_CSS` (appearance, also host-served to installed bundles; see [package documentation](../../DOCUMENTATION.md)). Rules affecting both use matching selectors; light and dark differ only in `--oc-sdk-*` properties on `:root` and `:root[data-oc-theme="dark"]`. `dom.ts` `ensureStyle` injects it once; `popup.ts` handles fixed placement, flipping, and close triggers; `option.ts` renders shared select/menu rows; `icons.ts` holds inline SVG shapes.

## Invariants

- Text updates preserve unchanged text nodes so repaints do not disturb selection or layout.
- Menu and select close paths clear the popup slot before disposing rows so synchronous `focusout` on a focused row cannot re-enter close and interrupt `onChange`.
- Popover anchors treat pointer movement as fresh hover intent (crossing opaque iframes can omit enter transitions); a keyboard click after a cancelled touch keeps the element's click behavior.
- Untinted completed progress uses the host green completion state; explicitly tinted bars keep their tone.
- Inline SVG attributes supply fallback dimensions when kit styles are absent; CSS scales icons with frame text when present.
- `applyHostTheme` sets root font, `font-size` (`fontSize` token or `0.875rem` fallback), and foreground so plain guest DOM inherits app typography. Every non-border kit length in `UI_SIZE_CSS` uses `len(px)` (`calc(<px>rem / 14)`), scaling with interface size while 1px borders/hairlines stay in pixels. Look distances driven by geometry (e.g. `--oc-sdk-thumb-travel`) keep old pixel fallbacks for older bundles.
- Under `@media (pointer: coarse)`, `UI_SIZE_CSS` switches to app touch targets: `len(44)` rows/select options, `len(40)` default buttons/inputs, `len(36)` small buttons/triggers/tabs/check rows, 36px search clear, and `max(16px, 0.875rem)` input text to prevent iOS focus zoom. The host-served look never alters geometry (`style.test.ts`).
- Each primitive mirrors its twin in `packages/ui/src/components/ui`; size, radius, or state changes update both and rebuild example bundles.
- Call `applyHostReady` from `onReady` before the first mount. Required `*Text` tokens come from the host's `lib/theme/readableColors.ts` (never recomputed here) and style tinted button labels, badge text, banner titles, and error text while fills keep base colors.
- Colors use only `var(--host-name, var(--oc-alias, fallback))` (no literal hex in `style.ts`). Inputs/triggers use elevated tokens; popups scope text foreground for nested neutral controls; secondary buttons use muted surface; selected tabs use selection tokens; focus uses `:focus-visible` `box-shadow` (never `outline`); disabled uses `opacity: .5; pointer-events: none`.
- Hidden state is UI-only (open popup, highlighted row, typed filter); `update()` merges props and preserves UI state unless the governing prop changes.
- Strings land via `textContent`; `mountText` is the only creator of `a` and `img`, restricted to `http(s)` URLs.
- `dispose()` removes the node and all listeners, including document/window listeners added by popups.
- `GUEST_SCROLLBAR_CSS` (`src/scrollbar-style.ts`) provides thin/6px auto-hiding scrollbars via `installGuestScrollbarActivity` (`data-oc-scrolling` cleared after 1s of quiet) using `--oc-muted` or forced-colors system text.
- Buttons, select triggers, tabs, and popups reserve a 1px border in geometry rather than inset shadow rings; text fields have no border and draw the ring.
- Popups render inside the mount wrapper with `position: fixed`, so guests must not apply CSS transforms to kit ancestors.
- Tests run in `bun:test` without a DOM; keep DOM painting thin and test pure helpers (`navigation.ts`, `filterSelectOptions`, `splitTextMedia`, `clampProgress`).
