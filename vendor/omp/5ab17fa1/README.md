# Pinned OMP 19.6.1 package inputs

The twelve core archives are the official npm archives for OMP 19.6.1, revision `5ab17fa19e9128932c8cf8a923704e82870fd913`. Keep the archive bytes unchanged. [The copy manifest](copy-manifest.json) records source URLs, sizes and digests, including the six platform-specific native leaves. The leaves resolve from npm rather than Git; Docker and Electron consume the same pinned closure.

Root `patchedDependencies` applies the SDK patch to the vendored archive. The patch spans 11 files (+524/−9 body lines) and keeps only non-authorization fork behavior: Bash job observation (including foreground-to-background promotion and `sanitizeOutput` isolation), settings migrations, the offline initial model-discovery pin, credential-shaped URL path redaction, and the GUI-worker settings governance (`softPinDefault`, single watcher seat, persisted-layers session freeze before adopt/commit, and frozen soft-pin sync). [PATCH-SHAPE.md](PATCH-SHAPE.md) records the per-file counts. Fork-owned modules live under `src/ohpichamber/`; Agent Service imports them directly through `@oh-my-pi/pi-coding-agent/ohpichamber/*`.

## Restore a clean checkout

Git ignores `*.tgz`. From the repository root, before installing dependencies or building the Docker image:

```sh
bun --no-env-file vendor/omp/5ab17fa1/restore.mjs
bun install --frozen-lockfile --ignore-scripts
```

The restore step fetches only missing core archives from the official npm registry, validates their sizes, manifest SHA-256 and lockfile SHA-512, and refuses to replace unexpected files. Use `bun --no-env-file vendor/omp/5ab17fa1/restore.mjs --check` for offline verification. Both modes check the six native registry pins against `bun.lock`; Bun installs the applicable native package. The install command above skips lifecycle scripts, so run the required workspace builds separately.
