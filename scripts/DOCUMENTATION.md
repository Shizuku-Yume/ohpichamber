# Changed-files gate

## Ownership

The fork's OMP runtime probes live in `perf/` and use its isolated Host/Agent Service setup.

`check-changed.mjs` runs pre-commit checks (`type-check`, `lint`, `dead-code`, the anti-slop ratchet, and an 800-line file-size limit) against the merge-base with `origin/main` (`--base` overrides the ref). Package scripts own the individual checks. The review workflow (`.github/workflows/oc-review.yml`) runs it in `--ratchet-only` mode after the lint job against the pull request's merge-base with its base branch: the frozen `refs/pull/N/merge` checkout advances with the base branch, so a plain base ref would flag the base's own later commits as reversed changes in files the PR never touched.

Root `type-check` includes `tsc -p tsconfig.scripts.json`, which type-checks `scripts/**/*.ts` and the package sources they import. The read-only OpenCode checkout beside the repository only exists on maintainer machines, so its untyped resolver modules (`opencode/packages/ui/src/theme/resolve`, `theme/v2/resolve`) are declared in `scripts/opencode-resolver.d.ts` with the upstream return shape (string-valued token maps); at runtime bun resolves the real files and the declarations play no part. Root `lint` lints `scripts/` and `tools/` with the shared oxlint config after the workspace lint scripts.

## Invariants

- Dead-code analysis sees tracked files in their current state and untracked files that Git does not ignore. Deleted files stay absent.
- Knip's gitignore rules must not match ancestors outside the checkout.
- The analysis snapshot retains root and workspace dependencies through links. Cleanup removes only the snapshot, including after a failed check.

## Decisions

### Why Knip runs in a temporary source snapshot

Knip 5.80.0 passes absolute package entry patterns to fast-glob with relative gitignore patterns. The repository's `*.local` rule then matches a `.local` ancestor directory and loses package source mappings. A root symlink also produces incorrect results because resolvers canonicalize paths back into the original checkout.

Checkouts without a dot-prefixed path segment run Knip in place. For hidden paths, the gate copies only the files listed by `git ls-files --cached --others --exclude-standard` into a system temporary directory and links root and package `node_modules` directories. Git metadata and ignored outputs, including `tmp`, `dist`, browser profiles and `packages/web/build`, stay out of the snapshot. The clean-tree and unused-export reports match an ordinary worktree without those outputs.

Runtime sockets and other special filesystem entries are skipped because Knip analyzes files and they cannot be copied. Copy-on-write is requested where available, but the snapshot also stays source-sized on filesystems without it. No ignore rules or findings change, and the original checkout stays in place. POSIX uses `/tmp` so a hidden `TMPDIR` cannot reintroduce the failure.
