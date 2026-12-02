# File Type Icons Sprite

This directory keeps the source file-type SVG icons and the generated sprite used by the UI.

## Runtime behavior

- The UI resolves an icon id in `packages/ui/src/lib/fileTypeIcons.ts`.
- Valid icon ids are loaded from `packages/ui/src/lib/fileTypeIconIds.ts`.
- `packages/ui/src/components/icons/FileTypeIcon.tsx` renders the icon with `<use href="...#icon-id" />` from `sprite.svg`.
- Vite handles `sprite.svg` as a normal asset URL automatically.

The sprite generator rewrites internal SVG ids per icon (gradients, clip paths, filters) so ids do not collide after packing all icons into one file.

## Build step

Regenerate `sprite.svg` and `packages/ui/src/lib/fileTypeIconIds.ts` only when source SVGs in this folder change:

```bash
bun run icons:sprite
```

Both generated files are committed and consumed by app builds; normal `dev`, `build`, `lint`, and `type-check` require no extra step.
