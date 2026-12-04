# Desktop build and release scripts

## Ownership

These scripts own desktop asset staging, Electron bundling and native-module repair, package validation, update manifests, and signing handoffs. Native runtime behavior belongs to [the desktop shell](../DOCUMENTATION.md). Build commands and release procedures live in [README.md](../README.md).

## Invariants

- Packaging requires both each unpacked Git helper bootstrap and its sibling
  runtime. The helpers are launched from their physical unpacked paths.

- `type-check` type-checks every production `*.mjs`/`*.cjs` module with
  `checkJs` (`strict`, `noImplicitAny: false`) through
  `scripts/check-types.mjs`. `tsc` resolves `ohpichamber/*` imports into the
  web server's TypeScript sources and checks them as part of the program;
  under `noImplicitAny: false` its evolving-array inference is disabled, so
  server modules that pass their own strict check produce false-positive
  `never`-assignability diagnostics. Those belong to the web package's
  `type-check:server` (which keeps `noImplicitAny` enabled), so the wrapper
  fails only on diagnostics inside `packages/electron` and filters the rest.

- Development preloads the web package's `register-server-sources.mjs` before
  the launcher and Electron entry load. It resolves converted source modules
  behind `.js` specifiers; packaged builds continue to read emitted JavaScript.

- Tests select `ohpichamber-source` for both Node and Bun children. Node also
  preloads the source registration hook using an absolute path so subprocesses
  can change directories without requiring emitted web server artifacts.

- The web package contributes `build/server` and `build/bin` to the archive. Its original source trees, TypeScript sources, and source maps across dependencies stay out.

- Packaging rebuilds the SDK before the web server is bundled because the server imports its built exports. Asset-copy failure removes partially staged output so a later package cannot consume it.
- `early-startup.mjs` remains a shared runtime import of both main bundles. Inlining it gives entry and main separate handoff slots. The web server and native dependencies remain external: inlining the server can promote bun-pty's guarded dynamic import into a load-time `bun:ffi` import that Node cannot resolve.
- macOS executable UUIDs derive from appId and remain stable across versions so Local Network consent survives updates. Rewriting the UUID precedes signing. ARM64 receives an ad-hoc signature after the rewrite so unsigned builds launch; x64 runs unsigned and its unsigned Electron framework prevents the same codesign operation.
- `generate-macos-icon-assets.mjs` compiles `AppIcon.icon` into `Assets.car` and `icon.icns` from `resources/icons` (or a passed icon directory) for both old and current macOS versions.
- Package-content validation checks both accidental inclusions and missing runtime inputs. The UI ships once in Resources/web-dist; helper executables used by git and SSH exist outside ASAR, and the server's package manifest remains available for version reads. Target-specific ripgrep binaries ship in resources while build-host platform packages stay out of the archive.
- Electron repair validates executable architecture as well as version and presence. A same-version binary for another architecture still cannot launch. Repair removes partial extraction and stale path metadata before rerunning postinstall, preferring Bun extraction and retaining the Node fallback. Architecture selection follows Electron's Rosetta behavior.
- Native rebuilding uses the hoisted workspace node_modules and forces relinking against Electron. Prebuilt Node-API addons used by the separate speech worker receive architecture verification rather than an Electron rebuild.
- The staged Agent Runtime carries pinned Bun, the Agent Service, the matching OMP SDK and its native assets outside ASAR. `verify:agent-runtime` validates the payload before packaging.
- Agent Runtime staging rejects any Bun version other than the root `package.json` pin. GitHub Actions reads that same pin for setup.
- Cross-built Windows ARM64 executables cannot run on x64 builders. Header checks verify the architecture of staged native files because ARM64 Windows can also run an incorrect x64 binary. Executable probes require a compatible host.
- Archive the Windows portable candidate before launching its Agent Runtime. Runtime startup creates local dependency junctions, which ZIP creation follows. Verify the packaged runtime from a fresh extraction of the ZIP instead.
- Archive extraction uses paths relative to the destination because GNU tar under Git Bash interprets an absolute Windows drive path as a remote host.
- A macOS update manifest contains both architectures. Otherwise electron-updater can choose Intel files for Apple Silicon through its x64 fallback. Minimum system versions use Darwin kernel versions because electron-updater compares with `os.release()`; Darwin 22 is the floor for Electron 45.
- Release finalization can reconstruct Windows manifests from uploaded installers when earlier manifest artifacts are unavailable. Draft release assets are addressed by release id. Manifest hashes and blockmaps describe the final signed bytes, and Linux feeds contain each supported installer format for their architecture.
- `windows-signpath.mjs` implements a two-pass SignPath signing flow (app build then installer build) that signs only app-owned executables while keeping upstream binaries with their upstream signatures. The second pass reuses the unpacked app because the signed executable contains its ASAR hash, and the sign hook swaps the uninstaller between NSIS generation and embedding.

## Decisions

### Why executable headers and not installation metadata alone

Version files and path metadata can survive a partial or wrong-architecture Electron installation. Reading Mach-O, ELF, and PE headers verifies the binary that actually launches, including Rosetta and cross-build cases.

### Why archive validation and not packaging patterns alone

Electron Builder configuration changes can duplicate UI output or exclude a required runtime file. Checking the resulting ASAR header proves the package contains the intended runtime inputs independently of the pattern configuration.

### Why server staging resolves packages from their parent

Bun's isolated store places a package's dependencies beside it in the same `node_modules`. Walking upward from the importing package and resolving its real directory finds those dependencies as well as hoisted workspace packages.

### Why runtime assets match the target architecture

The build host can differ from the package's target architecture. The [bundled Agent Runtime documentation](../README.md#bundled-agent-runtime) owns the Bun and OMP payload contract. Host-only native dependencies remain with the in-process Node.js Host Gateway; they are not a second agent runtime.
