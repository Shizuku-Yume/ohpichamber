# Spaces module

Isolated spaces run a project copy inside a hardened container with a dedicated gatekeeper container as its only network exit. Every restriction must hold against an unprivileged agent inside the space, code enters and leaves only as Git transfers over `exec` with nothing host-mounted, every egress or grant crosses the boundary on explicit user action, and all data read back from a space is treated as untrusted.

The host wires spaces through `host.ts`, `dispatcher.ts`, `journey.ts`, `routes.ts`, session views, and the Places UI, controlled by `isolatedSpacesEnabled`. Isolated spaces are unreleased behind `ISOLATED_SPACES_RELEASED = false` in `release.ts`: the release gate refuses host construction, space creation, start, repair, switch enablement, and grants until the OMP space runtime is built.

## What the module owns

Creating, listing, stopping, starting, repairing, and removing isolated spaces on a place, transferring code in and out, forwarding host HTTP and WebSocket traffic into a space, enforcing gatekeeper egress rules, and proving via contract and escape suites that created containers match their requested restrictions.

- `release.ts`: `ISOLATED_SPACES_RELEASED`, `isSpacesReleased`, `requireSpacesReleased`, `spacesHostEnabled`. Server-owned release gate checked by `host.ts`, `manager.ts`, `journey.ts`, and `routes.ts`.
- `manager.ts`: `createSpaceManager({ registry, now, requireReleased })`. Enforces the release gate before calling the place, generates the space id, builds the spec with the default 4 GiB memory limit, calls `place.create` then `place.verify`, and discards unverified spaces. Keeps no state file or cache; every query reads from the place.
- `layout.ts`: fixed paths, user (`1000:1000`), HOME (`/home/space`), work path (`/spaces/<id>`), project path (`/spaces/<id>/<name>`), history side repository (`/spaces/<id>/.ohpichamber-history.git`), tools path (`/opt/ohpichamber-tools`), server port (`27600`), token and idle-stop paths, image binary paths, container commands, and environments.
- `space-server.ts`: `createSpaceServerChannel({ exec, wait, now })`. Manages the inside token (`createSpaceToken`, `readToken`), sends HTTP requests over `exec` + `curl`, and polls `/health` until `status: 'ok'`.
- `gatekeeper-channel.ts`: `createGatekeeperChannel({ exec, wait, now })`. Writes the bind file and `GATEKEEPER_PROGRAM`, waits for control `/health`, pushes network mode/allowlist and grants, and reads `/policy` and `/journal`.
- `gatekeeper-program.cjs`: self-contained CommonJS program on Node's standard library run inside the gatekeeper container and imported directly by unit tests.
- `exec-http.ts`: shared `curl` argv/config builder and bounded HTTP response parser for `space-server.ts` and `gatekeeper-channel.ts`.
- `code-in.ts`: `createCodeIn({ git, place, temporaryDirectory, removeDirectory })`. Host snapshot, travelling-file listing, transfer limits, `ext::` push into the space, background history transfer, and host ref removal. See "Code in".
- `code-out.ts`: `createCodeOut({ git, place, temporaryDirectory, removeDirectory, platform, readBackTimeoutMs, files })`. In-space snapshot, quarantine fetch with caps, promote into the host repository, and branch or working-tree apply. See "Code out".
- `code-transfer.ts`: shared git session helper, `2.29.0` git version floor, work-tree checks, `ext::` URL builder/escaping, and transfer timeout bounds.
- `host-git.ts`: `createHostGit({ runCommand, gitPath, environment })`. Runs host git commands with sanitized environment variables and empty hooks/fsmonitor config.
- `tools.ts`: tools sources (`createRegistryToolsSource`, `createPackedToolsSource`), `readHostToolVersions`, and `toolsContentKey`.
- `tools-filler.ts`: fixed filler Node script (`FILLER_PROGRAM`) and stdin binary framing (`buildFillInput`).
- `tools-pack.ts`: `packLocalTools` builds `sdk` and packs `web` and `sdk` tarballs for development builds. Only tests import it; production uses `createRegistryToolsSource`.
- `dispatcher.ts`: `createSpaceDispatcher({ transport, now, logger })`. HTTP/SSE forwarding under `/api/spaces/<id>/`, directory guards, and route allow/deny lists. See "Dispatcher".
- `websocket.ts`: `createSpaceWebSocketForwarder({ dispatcher, connect, uiAuthController, isRequestOriginAllowed, logger, maxSocketsPerSpace })`. Upgrades and pipes the four forwarded WebSocket paths. See "Sockets".
- `host.ts`: `createSpacesHost(...)`. Wires the owner id, Docker place, place registry, manager, dispatcher, WebSocket forwarder, gatekeeper channel, code in/out, space records, native archive source, and journey hooks for `server/index.js`.
- `journey.ts`: `createSpaceJourney(...)`. Background create with progress events, listing with damage and grant status, start/stop/repair, remove with ref/chat cleanup, switch stop-all, setup runs, idle stop updates, grants, journal reads, and apply preview/apply.
- `routes.ts`: `registerSpaceRoutes(...)` under `/api/ohpichamber/spaces` and `createSwitchController(...)` for live `GET`/`PUT /api/ohpichamber/spaces/switch`.
- `space-archive.ts` and `space-native-archive.ts`: export deleted-space chats as bounded uncompressed tar bundles into the Host archive catalog and enforce read-only access on archived sessions.
- `space-records.ts`: `createSpaceRecords({ dataDir, logger })`. Persists non-secret space metadata (network choice, repository, `spacePath`, base commit, history state, grant descriptors, setup state) under `spaces/records/<id>.json`.
- `space-setup.ts`: `createSpaceSetup({ exec, records, announce, logger, now })`. Runs project setup commands inside a running space and sanitizes retained failure output.
- `idle-stop.ts`: `idleStopSchema`, `readIdleStopSetting`, and `startIdleStop`. Monitors session activity inside a space and stops the server after the configured idle period.
- `places/registry.ts`: place registry, sealed after boot (same pattern as the tunnel provider registry).
- `places/docker.ts`: local Docker place (`createDockerPlace`), with injectable `wait` and `now` for tests. Production registers only this place.
- `places/docker-tools.ts`: tools volume lifecycle (`ensure`, fill, fill rollback, pruning).
- `places/docker-disk.ts`: `readDisk` and `cleanUpDisk` for the Places settings page.
- `places/docker-engine.ts`: Docker CLI runner, inspect, label queries, and resource removal helpers.
- `hardening.ts`: `docker create`/`network create`/one-shot argv builders and pure `docker inspect` checkers.
- `labels.ts`: label keys (`ohpichamber.space*`), resource names, space id and tools key generators/parsers.
- `run-command.ts`: process spawning (`runCommand`) and duplex stdio streaming (`openCommandStream`). No other file spawns subprocesses.
- `errors.ts`: `SpaceError` with stable `code` and structured `details`.
- Test support (never imported by product code): `places/contract-suite.ts`, `places/escape-suite.ts`, `places/memory-place.ts`, `places/fake-docker.ts`, `places/docker-live-support.js`, and `code-in-bait.ts`.

## Place contract

A place has a non-empty `id` and implements these required operations (validated at registration):

| Operation | Contract |
|---|---|
| `check()` | Never rejects for expected unavailability. Resolves `{ available: true, version, os, arch, hostIsolation }` or `{ available: false, code, message }`. `hostIsolation: false` indicates a space could reach services listening on the place's host. |
| `create(spec)` | `spec` is `{ id, name, project, created, memoryBytes }`. Resolves once the gatekeeper is running with its corridor accepting connections, the space is running, both verify clean, and the server inside reports ready. Rejects with `space_name_taken` if the id exists. On failure, rolls back created resources; `details.rollbackFailures` lists unremoved items and `details.uncertain: true` indicates an interrupted step that the daemon may still finish. |
| `list()` | Resolves `[{ id, name, project, created, state, orphans, damaged, missing, ... }]`. `state` is `running`, `exited`, or `missing`. `orphans` lists `{ kind, name }` resources whose space container is gone. `damaged: true` means the container exists while `missing` lists absent/stopped dependencies (network, volume, or gatekeeper). Read-only and repairs nothing; rejects on place failure rather than returning an empty list. |
| `exec(spaceId, argv, { stdin, timeoutMs, target })` | Runs `argv` as the space user inside the space (default) or, with `target: 'gatekeeper'`, inside its gatekeeper. Resolves `{ code, stdout, stderr }` for any exit code. Rejects any other target with `invalid_exec_target`. |
| `connect(spaceId)` | Resolves a duplex stream to the server's loopback port inside the space after running the same ownership and running checks as `execArgv` (`space_not_running` when stopped). Traffic never crosses the space network. |
| `execArgv(spaceId)` | Resolves the argv to run an interactive command in the space container as the space user (never the gatekeeper), for `git` over `ext::`. Verifies ownership and running state first (`space_not_running` when stopped). Contains no secret, empty string, or control character. For Docker: `<docker> exec --interactive --user 1000:1000 <space container>`. |
| `stop(spaceId)`, `start(spaceId)` | Preserve volumes. `stop` stops the space then the gatekeeper. `start` starts the gatekeeper, waits for its corridor, then starts the space and waits for `/health`. Leaves an already running space container untouched (except repairing its gatekeeper if needed). On a stopped space, upgrades to the current tools volume and repairs any unfinished tools move. |
| `remove(spaceId)` | Removes containers, networks, and volumes, resolving `{ removed, failed }`. Missing resources count as removed; unknown spaces resolve with empty lists. |
| `verify(spaceId)` | Resolves `{ check, message }` violations for both the space and its gatekeeper (`gatekeeper_missing` when absent; `gatekeeper_*` for gatekeeper checks). Empty array means verified. |

`readDisk()`, `cleanUpDisk()`, `pullImage()`, and `imagePulling()` are Docker-place methods outside the required registry contract. A new place implementation must pass both `runPlaceContractSuite` and `runEscapeSuite`.

## Labels

Docker labels are the single source of truth for space existence. Every space container, network, and volume carries:

| Label | Value |
|---|---|
| `ohpichamber.space` | `true` |
| `ohpichamber.space.id` | 12 lowercase hex characters from `crypto.randomBytes` |
| `ohpichamber.space.role` | `space`, `gatekeeper`, `setup`, `network`, `outer-network`, or `volume` |
| `ohpichamber.space.owner` | Installation id from `<dataDir>/spaces/owner`, isolating multiple installations sharing one Docker daemon |
| `ohpichamber.space.project` | First 16 hex characters of the SHA-256 of the project directory |
| `ohpichamber.space.name` | Display name |
| `ohpichamber.space.created` | ISO timestamp |

Resource names follow `ohpichamber-space-<id>-<role>[-<suffix>]`.

Tools resources belong to an owner rather than a space, carrying the marker, owner, role (`tools`, `tools-fill`, or `tools-check`), created timestamp, and:

| Label | Value |
|---|---|
| `ohpichamber.space.tools.key` | 16-hex-character content key |
| `ohpichamber.space.tools.description` | Human label, e.g. `web 1.0.0` or `development build` |

`parseSpaceLabels` returns `null` for tools resources; `parseToolsLabels` parses them.

Docker place label rules:
- Read labels from `docker inspect` JSON, never from `docker ps` `Labels` (comma-joined string breaks names containing commas).
- Filter by label, then re-verify marker, owner, and id on the inspect result. `exec`, `stop`, `start`, and `verify` inspect the target container first and reject unowned containers (`space_not_ours`).
- `create` fails if any of its resource names already exists (`docker volume create` silently succeeds on an existing volume name).

## Hardening

`buildSpaceCreateArgs`, `buildSpaceNetworkArgs`, and `findHardeningViolations` in `hardening.ts` must stay paired, as must `buildGatekeeperCreateArgs`, `buildGatekeeperNetworkArgs`, and `findGatekeeperHardeningViolations`. Add an escape test for every new restriction. Container environments and commands come from `layout.ts`.

| Flag | Purpose |
|---|---|
| `--init` | Reaps zombies and forwards signals |
| `--user 1000:1000` | Runs as non-root |
| `--read-only` | Immutable root filesystem |
| `--tmpfs /tmp:rw,exec,nosuid,size=256m` | Size-capped writable scratch space (`exec` stays enabled so tools can run binaries there) |
| `--security-opt no-new-privileges` | Blocks setuid privilege escalation while preserving Docker's default seccomp and AppArmor profiles |
| `--cap-drop ALL` | Drops all Linux capabilities |
| `--pids-limit 512` | Bounds process creation |
| `--memory N --memory-swap N` | Equal values disable swap; OOM kills only the allocating process |
| `--shm-size 64m` | Caps `/dev/shm` |
| `--ipc private --cgroupns private` | Prevents daemon defaults (`default-ipc-mode: shareable`, `default-cgroupns-mode: host`) from weakening isolation or failing creation |
| `--log-driver local --log-opt max-size=10m --log-opt max-file=1 --log-opt compress=false` | Caps container logs on the host (`local` rejects `max-file=1` with compression enabled) |
| `--network <space network>` | Attaches only to the space's inner network (shared solely with its gatekeeper) |
| `--mount type=volume` (x2) | Work volume at `/spaces/<id>` and home volume at `/home/space` (`type=volume` never falls back to a bind mount) |
| `--mount type=volume,...,readonly` | Shared tools volume at `/opt/ohpichamber-tools`, read-only so one space cannot alter tools for another |
| `--env` (x11) | Sets `SPACE_ENVIRONMENT` variables only; never `OHPICHAMBER_UI_PASSWORD`, provider keys, or grant secrets |

The inner network uses `--driver bridge --internal --ipv6=false --opt com.docker.network.bridge.gateway_mode_ipv4=isolated` (requires Docker Engine 28+). Plain `--internal` still permits TCP connections from a space to the bridge gateway on the host; `isolated` removes the host gateway IP from the bridge. `findHardeningViolations` checks both the option and the absence of a gateway IP, failing closed during `create`; `check()` reports `hostIsolation: false` when the engine version is below 28.

Forbidden items checked by `findHardeningViolations`: bind mounts, `--volumes-from`, Docker socket mounts, `--privileged`, extra security options, shared namespaces (`pid`, `uts`, `userns`, `ipc`, `cgroupns` modes other than `''` or `'private'`), sysctls, non-`runc` runtimes, devices, published ports, extra tmpfs mounts, `OHPICHAMBER_UI_PASSWORD`, and any environment variable outside `SPACE_ENVIRONMENT` and the base image's own `PATH`, `NODE_VERSION`, and `YARN_VERSION`. The allowlist checks variable names, not values; the escape suite searches process environments and files for credential patterns.

Every mount must be a volume prefixed with this space's id, except `/opt/ohpichamber-tools`, which must satisfy:
- Exactly one mount at `/opt/ohpichamber-tools` (`tools_mount`).
- Named `ohpichamber-tools-<owner>-<key>` (`tools_mount`).
- `RW === false` (`tools_read_only`).
- Inspected volume carries marker, owner, `tools` role, and matching key (`tools_labels`).

`create` runs `docker create`, then `verify` (inspecting network settings and mounts on the created container), then `docker start`. Unverified containers never start.

Each `create` also runs a `setup` one-shot container as root (`--network none --cap-drop ALL --cap-add CHOWN --security-opt no-new-privileges --read-only --ipc private --cgroupns private`, 128 MiB memory, log cap) executing `/bin/chown 1000:1000 /spaces/<id> /home/space`, because fresh Docker volumes are root-owned. Do not pass `--workdir /spaces/<id>` to the space container: Docker resets empty volume ownership to root when `--workdir` creates or enters it.

Known limit: named volumes on Docker's default driver have no disk quota; a space can fill host storage through `/spaces/<id>` or `/home/space`.

## Tools volume

Spaces share one read-only tools volume per `(owner, toolsContentKey)` at `/opt/ohpichamber-tools`, structured as an npm project (`package.json`, `node_modules/`, `node_modules/.bin/`) rather than a global install so `overrides` forces local `ohpichamber-sdk` tarballs in development builds.

### Sources and the key

`createDockerPlace` accepts only a `ToolsSource` created by:
- `createRegistryToolsSource({ webVersion, revision })`: installs the exact `ohpichamber` version read by `readHostToolVersions()` from `packages/web/package.json`. Ranges and URLs are rejected.
- `createPackedToolsSource({ webTarballPath, sdkTarballPath, revision })`: hashes local tarballs once and configures `file:` dependencies with `"overrides": { "ohpichamber-sdk": "$ohpichamber-sdk" }`.

`toolsContentKey(source, image)` hashes `{ source: source.canonical, image, filler: sha256(FILLER_PROGRAM) }` and takes the first 16 hex characters. Because Docker volume labels are immutable after creation, completion is recorded by writing the key to `/opt/ohpichamber-tools/.filled`. Filled volumes are immutable; any content change produces a new key and volume.

Known limit: only top-level packages are pinned; no lockfile travels with the source, so fills of the same key can pull different transitive versions.

### ensure

`create` and `start` call `ensure()` in `places/docker-tools.ts`:
1. Inspect `ohpichamber-tools-<owner>-<key>`. If present without matching marker, owner, `tools` role, and key labels, reject with `tools_volume_not_ours`.
2. Remove leftover `tools-fill` and `tools-check` one-shot containers for this key.
3. If the volume exists, run the `tools-check` one-shot (read-only mount, space user, `--network none`, `/bin/sh -c '[ -f "$1" ] || exit 42; /bin/cat "$1"' sh /opt/ohpichamber-tools/.filled`). Exit 42 indicates an interrupted fill (remove volume and refill). Exit 0 with the matching key means ready. Exit 0 with anything else removes and refills, or rejects with `tools_marker_mismatch` if a container mounts it. Other exit codes reject without deleting the volume so daemon errors cannot destroy valid volumes.
4. If absent, create the labeled volume, run the filler, and verify the marker as the space user.
5. Prune older tools volumes for the same owner (ignoring `in_use` failures).

Concurrent `ensure()` calls in one process share one in-flight promise. Failed fills are not cached.

Known limit: two host processes sharing an owner are uncoordinated; step 2 of one process can delete a running filler of the other.

### The filler

| Flag | Purpose |
|---|---|
| `--rm --interactive` | Self-removes; reads header + file bytes from stdin |
| `--init --read-only --cap-drop ALL --security-opt no-new-privileges --pids-limit 512 --ipc private --cgroupns private`, log cap | Matches space container hardening |
| `--user 0:0` | Writes into root-owned fresh volume with mode `644`/`755` so uid 1000 can read/execute |
| `--network bridge` | Fetches packages from the npm registry |
| `--tmpfs /tmp:rw,exec,nosuid,size=1g` | Holds staging files and `npm-cache` (~444 MB) outside the persistent volume |
| `--memory 2g --memory-swap 2g` | Accounts for the 1 GiB tmpfs |
| `--env HOME=/tmp` | Keeps npm logs writable under `--read-only` |

Command: `/usr/local/bin/node -e <FILLER_PROGRAM> /opt/ohpichamber-tools /tmp/ohpichamber-fill`. Stdin carries one JSON header line (`{ key, files: [{ name, bytes }] }`) followed by raw file bytes (plain filenames only). The program writes `package.json` to `/opt/ohpichamber-tools`, other files to `/tmp/ohpichamber-fill`, runs `npm install --ignore-scripts --no-audit --no-fund --cache /tmp/ohpichamber-fill/npm-cache`, verifies `node_modules/.bin/ohpichamber` and `node_modules/ohpichamber/package.json` exist, runs `/bin/sync`, writes `.filled.new`, `fsync`s file and directory, renames to `.filled`, and `fsync`s the directory again. Unresolved dependencies fail without writing `.filled`. Fill timeout is 30 minutes with a 16 MB output cap.

### Fill rollback

A failed fill removes one-shots for the key and removes the volume (including by name after a 2-second settle sweep on interrupted steps, setting `details.uncertain: true`), rejecting with `tools_fill_failed` or the step error and `details.rollbackFailures`.

If another host process prunes a key's volume between `ensure()` and `docker create`, Docker auto-creates an unlabeled volume at `--mount` time, failing verification on `tools_labels`. The failure paths of `create` and tools upgrade check whether the handed-over volume now exists with zero labels and remove it by name after removing the failed container.

Known limit: if the process dies between `docker create` and rollback, or the failed container cannot be removed, an unlabeled volume remains and blocks subsequent calls for that key with `tools_volume_not_ours` until removed manually.

## The server inside a space

Space container command (`layout.ts`):

```sh
while [ ! -s /home/space/.ohpichamber-space/token ]; do /bin/sleep 0.2; done; OHPICHAMBER_UI_PASSWORD="$(/bin/cat /home/space/.ohpichamber-space/token)"; export OHPICHAMBER_UI_PASSWORD; exec ohpichamber serve --foreground --api-only --host 127.0.0.1 --port 27600
```

`--foreground` keeps the server as child of `--init` for clean signal shutdown; binding to `127.0.0.1:27600` avoids exposing any listener on the space network and avoids common dev-server ports.

| Environment variable | Purpose |
|---|---|
| `HOME=/home/space` | Writable home volume |
| `PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/opt/ohpichamber-tools/node_modules/.bin` | Places base image binaries before tools binaries so transitive bins cannot shadow `node` or `sh` |
| `HTTPS_PROXY`, `https_proxy`, `HTTP_PROXY`, `http_proxy` | All `http://gatekeeper:3128` (lowercase required by `curl` for HTTP proxy; uppercase required by Node) |
| `NO_PROXY`, `no_proxy` | `gatekeeper,localhost,127.0.0.1` so window traffic and loopback bypass the corridor |
| `NODE_USE_ENV_PROXY=1` | Enables `HTTP_PROXY`/`HTTPS_PROXY` in Node `fetch` |
| `OHPICHAMBER_RELAY_HOST=off` | Prevents passive relay hosting inside a space (`server/index.js`) |
| `OHPICHAMBER_SPACE_IDLE_STOP_FILE=/home/space/.ohpichamber-space/idle-stop.json` | Enables `startIdleStop` inside space servers only |

### Token

`create` generates 32 random bytes (`createSpaceToken`) and writes them over `exec` stdin via a temp file + `mv` into `/home/space/.ohpichamber-space/token` (directory `0700`, file `0600`). The token never appears in host arguments, container environment, labels, or `docker inspect`.

The host keeps no persisted copy: `readToken` reads it over `exec` on first request and caches it in memory, re-reading only if the inside server rejects a login/session. Token rotation happens only during `POST /<id>/restart`. Because the agent runs as `1000:1000`, it can read the token file and process environment; the token protects the server from external callers, not from the agent inside.

### The exec channel

`createSpaceServerChannel({ exec, wait, now })` in `space-server.ts` works against any place via `exec`:
- `request(spaceId, { method, path, headers, body })` pipes a curl config to `/usr/bin/curl --disable ... --config -` on stdin so headers/cookies never appear in `argv`, resolving `{ status, headers, body }`.
- `waitUntilReady(spaceId)` polls `GET /health` for HTTP 200 `{ status: 'ok' }` with a 3-second curl timeout, 500 ms interval, and 120-second start deadline (`space_server_not_ready`). Rejects immediately if `docker exec` fails (`code` 1, 125, 126, or 127 when `stderr` does not begin with `curl:`).

Untrusted-data guards in `exec-http.ts`, `space-server.ts`, and `gatekeeper-channel.ts`:
- `--disable` first to ignore `/home/space/.curlrc`; `data-raw` for bodies so leading `@` is not read as a file.
- Response headers parse into a null-prototype object, capped at 64 KiB and 200 lines (`space_server_answer_unreadable`), pushing values without per-line array copying.
- Runner timeout/kill becomes `space_server_unreachable` (not an interrupted Docker create step); oversized output becomes `space_server_answer_unreadable` (never `command_output_too_large`).
- `readToken` has a 10-second timeout and accepts 32–128 base64url characters only (`space_token_unreadable` for empty, oversized, or FIFO files).
- Host scripts inside containers invoke base image tools by absolute paths from `layout.ts` (`/bin/sh`, `/bin/cat`, `/bin/chown`, `/usr/bin/curl`, `/usr/local/bin/node`, `/bin/bash`, `/usr/bin/git`, `/usr/bin/timeout`), setting `IMAGE_ONLY_PATH` first; only the server startup line resolves `ohpichamber` from `TOOLS_BIN_PATH`, and the filler resolves `npm` on the image `PATH`.
- Error messages include at most 2,000 characters from inside; all failures throw `SpaceError`.

## The gatekeeper

Each space has a dedicated gatekeeper container as its sole bridge between the inner and outer networks:

```
inner network (internal, no gateway)      outer network (ordinary bridge)
   space  ──────────►  gatekeeper  ──────────►  the internet
                       corridor 3128
                       window   8080
                       control  127.0.0.1:9099
```

Because the gatekeeper is created first on the inner network, Docker assigns it `.1` on the subnet. Docker's embedded DNS resolves the `gatekeeper` alias from inside the space while leaving public names unresolvable (`EAI_AGAIN`). The control listener binds `127.0.0.1:9099` and is reachable only via `exec`, not from the space. Because the gatekeeper itself can reach the Docker host on the outer bridge, the corridor enforces private-address blocking on every resolved target.

### The gatekeeper container

`buildGatekeeperCreateArgs` and `findGatekeeperHardeningViolations` apply the same baseline hardening as a space (`--init`, `--user 1000:1000`, `--read-only`, `--security-opt no-new-privileges`, `--cap-drop ALL`, `--pids-limit 512`, `--shm-size 64m`, `--ipc private --cgroupns private`, log cap, `HOME=/tmp` only, no forbidden env vars or bind/socket/port options), with three verified differences:
- Attached to exactly two networks: the space's inner network (with alias `gatekeeper`) and the space's outer network (`--driver bridge --ipv6=false`, non-internal). Because Docker rejects `--network-alias` with multiple `--network` flags, `create` creates the container on the inner network and runs `docker network connect` for the outer network before `verify` and `start`.
- Zero mounts (no persistent volumes).
- `--memory 256m --memory-swap 256m` and `--tmpfs /tmp:rw,noexec,nosuid,size=16m`.

### The program

`gatekeeper-program.cjs` is loaded from disk by `gatekeeper-channel.ts` and delivered over `exec` stdin (through a temp file rename) alongside `/tmp/ohpichamber-gatekeeper/bind`, which holds the gatekeeper's inspected inner-network IP address. The container waits for the script and executes:

```sh
while [ ! -s /tmp/ohpichamber-gatekeeper/gatekeeper.cjs ]; do /bin/sleep 0.2; done; exec /usr/local/bin/node /tmp/ohpichamber-gatekeeper/gatekeeper.cjs /tmp/ohpichamber-gatekeeper/bind 3128 8080 9099 300000 128 64 8
```

If the bind file is missing, empty, invalid, or a wildcard address (`0.0.0.0`, `::`), the program exits with code 2. Arguments pass bind path/host, corridor port (`3128`), window port (`8080`), control port (`9099`), window idle deadline (`300000` ms), corridor connection cap (`128`), window connection cap (`64`), and control connection cap (`8`).

Crash and parser guards:
- Every socket attaches an `error` handler; HTTP servers destroy offending sockets on `clientError`.
- Request header blocks are capped at 16 KiB with a 10-second header timeout.
- Once all three listeners bind, `uncaughtException` writes only error name, code, and top frame to stderr (never message text that could echo untrusted headers/bodies) and keeps running.

### Corridor

HTTP `CONNECT` proxy on `<inner-ip>:3128` (plain HTTP proxy requests return 403 `deny:not-connect`):
- **Names only**: target must be a hostname whose last label is neither numeric nor hex (`deny:not-a-name`), blocking integer/hex/octal/short IP forms (`1746020849`, `0x01010101`, `1.1.257`, `0177.0.0.1`) and literal IPs. In `open` mode, a tool needing DNS can query a public DoH resolver over `CONNECT` first.
- **Modes**: `allowlist` (exact hostname match, case-insensitive, trailing dot stripped; no wildcards or subdomain matching) or `open` (all valid names pass name check).
- **Port 443 only** in both modes (`deny:port`), preventing non-HTTPS outbound abuse from the user's IP.
- **`auth.openai.com` always refused** (`deny:always-refused`) in both corridor and window: in `allowlist` mode it is unreachable; in `open` mode an agent could still proxy through a third-party HTTPS relay, while the guarantee that holds in both modes is that the user's long-lived refresh token never enters the space.
- **Resolved-address blocklist & rebinding defense**: resolves the hostname once and refuses (`deny:blocked-address`) if any returned IP is loopback, private, link-local, CGNAT, multicast, reserved, or cloud metadata (`0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10`, `127.0.0.0/8`, `169.254.0.0/16`, `172.16.0.0/12`, `192.0.0.0/24`, `192.168.0.0/16`, `198.18.0.0/15`, `224.0.0.0/4`, `240.0.0.0/4`, `::`, `::1`, `fc00::/7`, `fe80::/10`, `ff00::/8`, plus IPv4 embedded in `::ffff:0:0/96`, `64:ff9b::/96`, and `2002::/16`). Connects directly to the checked IP without re-resolving, preferring IPv4 first because the outer network disables IPv6.
- **Opaque error responses**: refusals return `x-gatekeeper-reason: refused` (403 target refusal, 400 malformed, 503 tunnel cap); allowed but unreachable hosts return 502 `x-gatekeeper-reason: unreachable` (`failed:<error code>`). Detailed `deny:*` causes stay in the journal so an agent cannot enumerate internal DNS or probe mode.
- **Connection & tunnel caps**: max `128` accepted corridor sockets (`64` window, `8` control, `64` outgoing window agent sockets) and `64` concurrent established tunnels, with 300-second bidirectional idle timeout (`MAX_TUNNELS`). Cap drops and unparseable requests (`deny:too-many-connections`, `deny:unreadable-request`) are journalled at most once per listener and kind per minute (so floods cannot evict the ring buffer, at the cost of collapsing repeated floods in the same minute).
- **Full-duplex teardown & draining**: outgoing sockets use `allowHalfOpen: true` so half-closes propagate without dropping buffered upload/download bytes; `error`/`close` propagation uses `destroySoon()` so abrupt peer death frees tunnel slots immediately. Refused sockets drain up to 16 concurrent clients before closing on `end` (evicting the oldest past 16) so clients read the 403 body before TCP RST. Clients disconnecting during DNS resolution free their slot on `end` as well as `close`. Upstream errors after tunnel establishment log `failed:<code>` and destroy sockets without injecting HTTP 502 into the stream.

### Window

Reverse proxy on `<inner-ip>:8080` for services whose secrets stay outside the space:
- Routes `/model/<grant id>/<rest>` to the grant's upstream with `<rest>` appended to the upstream base path, stripping `authorization`, `x-api-key`, `proxy-authorization`, and the grant header first, then injecting the grant's header/secret (if any). Unknown grant ids return 403 (`deny:no-grant`).
- Refuses path traversal (`deny:path-walks-out`) by URL-decoding `<rest>` to a fixed point and rejecting any segment equal to `..` across `/`, `\`, `;`, `?`, and `#` separators (or invalid percent-encoding), while preserving single-encoded scoped package paths like `/@scope%2fname`.
- Applies a 300-second upstream silence deadline (504 + `failed:timeout`).
- Supports HTTP and HTTPS upstreams and intentionally permits private-network upstreams (for private registries/endpoints chosen by the user), refusing only the gatekeeper's own addresses on its three ports (`deny:own-listener`). The window resolves the upstream host itself and connects to the checked address via a fixed lookup, so a rebound DNS answer cannot redirect it. The host must never construct a grant from space-supplied input.

### Control

Loopback HTTP listener on `127.0.0.1:9099`:

| Request | Behavior |
|---|---|
| `GET /health` | Returns 200 once corridor, window, and control listeners are bound |
| `POST /network` | Replaces `{ mode, domains }` in memory |
| `POST /grants` | Adds/replaces `{ id, upstream, header, secret }` or credential-less `{ id, upstream }`; rejects half-specified header/secret |
| `GET /policy` | Returns `{ mode, domains, grants }` (grant ids only, never secrets) |
| `GET /journal` | Returns `{ records, dropped, since }` |

Invalid bodies return 400; unknown paths return 404. `createGatekeeperChannel` uses `exec-http.ts` (`--disable`, `--noproxy '*'`, curl config on stdin, 60-second wall-clock readiness deadline) and bounds journal reads to 1 MiB, 1,000 records, 256-char hosts, and 64-char decisions (rejecting malformed or oversized responses rather than returning an empty journal).

### Journal

In-memory ring buffer of 500 records (`time`, `listener`, `host`, `port`, `decision`), truncating `host` to 256 characters and `decision` to 64 characters and counting evicted entries in `dropped`. Never records paths, queries, bodies, headers, or secrets.

Corridor decisions: `allow`, `failed:<code>`, `deny:not-a-name`, `deny:not-on-allowlist`, `deny:port`, `deny:always-refused`, `deny:blocked-address`, `deny:unresolved:<reason>`, `deny:too-many-tunnels`, `deny:too-many-connections`, `deny:malformed`, `deny:unreadable-request`, `deny:not-connect`.
Window decisions: `allow`, `failed:<code>`, `deny:no-grant`, `deny:path-walks-out`, `deny:own-listener`, `deny:always-refused`, `deny:unresolved:<reason>`, `deny:too-many-connections`, `deny:unreadable-request`.

### Lifecycle

- `create` creates networks, volumes, ownership, then the gatekeeper (create, connect outer network, verify, start, write bind + program, wait for corridor) before creating the space container.
- A fresh gatekeeper starts in `allowlist` mode with an empty allowlist.
- `stop` stops space then gatekeeper; `start` starts gatekeeper, waits for corridor, then starts space. If a concurrent `stop` waits on `start`, it stops the space first so the space never stays up without a gatekeeper.
- When a space is already running, `start` repairs a stopped gatekeeper without touching the space container.
- Because the gatekeeper program and policy live in tmpfs, every stop/restart clears them; `journey` re-pushes network rules and restorable grants on `start` and marks unrestorable typed keys in `needsAccess`. No container has a Docker restart policy.
- Tools upgrades remake only the space container; the gatekeeper stays untouched.
- `remove` deletes both containers, both networks, and both space volumes by label (containers first).
- Missing gatekeeper container makes `start` reject with `gatekeeper_missing` and `verify` fail (triggering removal on `create`); it is not recreated automatically.

### Known limits

- Corridor and window bind only to the gatekeeper's inner-network IP so local host processes on Linux cannot reach the bridge listeners directly; outer-network neighbors are also refused.
- Half-closed tunnels hold a slot until closed or until the 300-second idle timeout.
- Corridor restricts traffic to port 443, valid multi-label domain names without underscores (single-label names like `localhost` are refused), and in `open` mode cannot block `auth.openai.com` if proxied through an external intermediary.
- Tunnel, socket, and 300-second idle numbers are fixed bounds, not calibrated against live agent workloads.
- If a gatekeeper container is deleted externally (`damage: 'gatekeeper_gone'`), the space must be deleted and recreated.
- An idle-stopped space leaves its gatekeeper running until the host's next space list or switch-off stops it.
- The journal is memory-only and is lost on gatekeeper stop/restart.
- Typed model keys are never persisted and must be re-entered after any gatekeeper restart.

## Dispatcher

### The switch

`isolatedSpacesEnabled` in `settings.json` defaults to `false`. `server/index.js` reads it at startup and builds `SpacesHost` only when `requireSpacesReleased` passes and the setting is `true` (logging and ignoring a saved `true` while the release gate is closed). Middleware, WebSocket `upgrade`, body-parser skip (`skipsBodyParsing`), and directory-gate (`refuseDirectory`) slots stay mounted and pass through when no host is active, so while off the feature spawns nothing, writes nothing, and lets `/api/spaces/` fall through.

`GET` and `PUT /api/ohpichamber/spaces/switch` in `routes.ts` manage the switch live (the only spaces route active while off), serialized one turn at a time:
- While `isReleased()` is `false`, `GET` returns `{ enabled: false, spaces: [] }` and `PUT { enabled: true }` rejects with `isolated_spaces_unreleased` (409) before persisting or building a host.
- `GET` returns `{ enabled, spaces }` (with `spaces: null` and `failure` if the place is unreachable).
- `PUT { enabled: false }` rejects if a creation is `preparing` (`space_preparing`), blocks new creates/starts (`isolated_spaces_off`), stops running spaces one by one (reporting `stopped`, `stillRunning`, or `unknown` if listing failed), persists `false` (restoring state if persist fails), and closes the host.
- `PUT { enabled: true }` persists `true`, builds the host, and starts its journey hooks.

### What is forwarded

Requests whose path starts with `/api/spaces/<id>/` match `<id>` against known space ids cached from `listSpaces()` for 2 seconds (re-fetching on miss at most every 500 ms). The dispatcher strips `/api/spaces/<id>`, strips client credentials (`cookie`, `authorization`, `proxy-authorization`, `oc_url_token`, `oc_client_token`), `host`, `origin`, `referer`, hop-by-hop headers, and `x-forwarded-*` / `forwarded` / `sec-websocket-*` headers, injects the space's session cookie, `Host: 127.0.0.1:27600`, and `accept-encoding: identity`, and streams the body via `skipBodyParsing` (returning 500 `space_request_body_consumed` if middleware already consumed it). SSE responses stream through `lib/host/sse-stream.ts` with `Cache-Control: no-cache`, `X-Accel-Buffering: no`, and upstream cancellation on client close. Route rules match paths case-insensitively.

### The session inside

The dispatcher logs in once per space via `POST /auth/session` using the token read over `exec`, caches the cookie, and renews at 90% of `Max-Age` (12 hours default), single-flighted per space. On 401 (or login failure), it forgets the session, re-reads the token once, re-authenticates, and retries bodyless requests once; requests with a body return 503 `space_session_expired`. Login failures return 502 `space_login_failed` without leaking token material.

### The transport

`place.connect(spaceId)` returns a `CommandStream` (`openCommandStream` in `run-command.ts`) running `SPACE_CONNECT_COMMAND` (`CONNECT_BRIDGE_PROGRAM` in `layout.ts`), which bridges stdio to `127.0.0.1:27600` inside the space and flushes stdout before exiting. `CommandStream` fails with `command_stream_failed` on non-zero or premature exit. One keep-alive `http.Agent` per space pools up to 8 streams with a 4-second free-socket timeout (below Node's 5-second server keep-alive timeout). Bodyless requests retry once on a dead pooled stream; requests with a body return 502.

### The two guards

1. A prefixed request (`/api/spaces/<id>/...`) whose `directory`, `location[directory]`, or URI-decoded `x-opencode-directory` (OpenCode-named header still used on the wire) normalizes outside `/spaces/<id>` returns 400 `directory_outside_space`.
2. An unprefixed `/api/` request naming a directory under `/spaces/` returns 400 `space_directory_needs_prefix`; `validateDirectoryPath` also checks `refuseDirectory(candidate)` to reject `/spaces/` body paths on host routes.

The dispatcher does not parse request bodies, so the prefixed guard checks query/header directories only.

### Route rules

- `HOST_ONLY_ROUTES` (403 `host_only_route`, whole-segment match): `/api/provider`, `/api/providers`, `/api/integration`, `/api/credential`, `/api/auth`, `/api/config/settings`, `/api/config/themes`, `/api/themes`, `/api/github`, `/api/linear`, `/api/voice`, `/api/tts`, `/api/dictation`, `/api/guests`, `/api/projects`, `/api/client-auth`, `/api/system`, `/api/push`, `/api/notifications`, `/api/ohpichamber/tunnel`.
- `REFUSED_ACROSS_BOUNDARY_ROUTES` (403 `refused_across_boundary`): `/api/git/worktrees`, `/api/git/project-worktrees`, `/api/git/worktree-type`, `/api/git/integrate`, `/api/fs/preview`, `/api/fs/serve`, `/api/preview/proxy`, and `/api/session/<id>/move`.
- Unknown space ids return 404 `space_not_found`; stopped/moving spaces return 503 with the place error code; token/login failures return 502; transport errors return 502 `space_unreachable`.

### What comes back

Responses keep only an allowlist of content and caching headers (`content-*`, `accept-ranges`, `cache-control`, `expires`, `pragma`, `etag`, `last-modified`, `vary`, `date`, `x-accel-buffering`, `x-next-cursor`), stripping `Set-Cookie`, `Clear-Site-Data`, `www-authenticate`, and hop-by-hop headers. 3xx redirects return 502 `space_redirected`. All responses carry `X-Content-Type-Options: nosniff`. Renderable document types (`text/html`, `application/xhtml+xml`, `image/svg+xml`, `text/xml`, `application/xml`, `application/pdf`, or missing `content-type`) are rewritten to `text/plain`; `/api/fs/raw` keeps safe raster/icon/audio/video types and rewrites anything else to `application/octet-stream` with `Content-Disposition: attachment`.

### Sockets

`websocket.ts` handles `upgrade` requests under `/api/spaces/<id>/` for four inner paths: `/api/terminal/ws`, `/api/dev-tunnel`, `/api/event/ws`, and `/api/global/event/ws`. Refused route families return 403; any other socket path returns 404 `space_socket_unknown`. Directory query parameters are checked first (`directory_outside_space`).

Authentication and origin checks mirror each unprefixed host socket (sessions/URL tokens + trusted origin for terminal/events; client token without origin also accepted for `/api/dev-tunnel`). Client credentials are stripped, the space cookie and `Origin: http://127.0.0.1:27600` are set, and the handshake runs over a fresh unpooled `connect` stream (16 KiB header cap, 30-second handshake timeout, 401 session-renewal retry once). On 101, only `upgrade`, `connection`, `sec-websocket-accept`, `-protocol`, and `-extensions` return to the client before bidirectional `pipe`. Non-101 statuses forward (or 502 `space_socket_refused`). Stream close/error sends close frame `1012 space_closed` or `1011 space_unreachable`; client `end`/`close` tears down the `exec` stream immediately. Concurrency is capped at 72 open/handshaking sockets per space (`503 space_socket_limit`).

Prefixed socket paths are registered in `ALLOWED_WS_PATHS` (`relay/tunnel-host.js`), `isUrlAuthWebSocketPath` (`ui-auth/ui-auth.js`), and the Electron realtime proxy allowlist (excluding `/api/dev-tunnel`, matching host parity); `/api/spaces/<id>/fs/raw` is registered in `isUrlAuthReadableHttpPath`.

### Sessions and events

Per-space session list merging and space event stream forwarding are absent until the OMP space runtime is built; only `ohpichamber:space-progress` and `ohpichamber:space-setup` events are injected into the host's global hub.

### Known limits

- Requests with a body hitting an expired space session fail once with 503 `space_session_expired`.
- The 2-second space-id cache means a deleted space remains routable to `connect` for up to 2 seconds.
- Host token caching re-reads on login/request 401; there is no scheduled rotation.
- Each pooled keep-alive socket and each open WebSocket holds one `docker exec` host process and one `node` bridge inside the space.
- If `createSpacesHost` fails at startup (e.g. unwritable `dataDir`), the server starts without spaces and logs the error.
- Ungraceful server kills (`SIGKILL`) leave active `docker exec` bridges to exit on pipe closure.
- Mobile relay WebSocket forwarding for space terminals is covered by allowlist unit tests, not live device runs.
- Spaces map to host projects by exact path hash; moving or re-registering a project under a different path leaves the space under "spaces without a project" in Settings.
- Empty-cwd terminal badges track host terminals only; space terminals are queried per directory.

## The journey

### Routes

All routes live under `/api/ohpichamber/spaces` on `core-routes.js`'s JSON allowlist. When the switch is off, every route except `/switch` and `/archives` returns 404 `isolated_spaces_off` (`/archives` stays reachable while off).

| Route | Behavior |
|---|---|
| `GET /switch`, `PUT /switch` | Switch read/toggle (see "The switch") |
| `GET /places` | Runs `check()` on all places and returns capabilities or unavailability |
| `GET /` | Lists spaces from place + records + in-flight/failed creations, with `projectFolder: { path, found }` and `access` |
| `POST /` | `{ projectDirectory, name, start, network, setupCommands }`; validates inputs, returns 202, runs creation in background |
| `POST /<id>/start`, `POST /<id>/stop` | Starts (restoring network and grants, returning `networkRestored`, `grantsRestored`, `needsAccess`) or stops |
| `POST /<id>/restart` | Rotates token and restarts a running space container, restoring network and grants |
| `DELETE /<id>` | Archives chats, removes space resources, removes service refs and record (or dismisses failed creation); 409 `chats_not_saved` unless `?unsavedChats=delete` |
| `GET /places/<place>/disk` | `{ imageBytes, imagePulling, imageFailure, toolsBytes, spacesBytes, freeBytes, freesImage }` |
| `POST /places/<place>/clean-up` | Removes old tools, one-shots, and unused/retired images; 409 `space_preparing` or `image_pulling` |
| `POST /places/<place>/image` | Starts/joins single-flight `docker pull` and returns 202 with disk state |
| `GET /archives` | `{ archives: [{ spaceId, name, workspaceId, archivedAt }] }` (omits private host/archive directories) |
| `POST /<id>/setup` | `{ commands }`; triggers project setup commands on a running space |
| `GET /<id>/setup` | `{ setup, output }` |
| `GET /idle-stop`, `PUT /idle-stop` | Reads/updates `{ enabled, hours }` and pushes to running spaces |
| `POST /<id>/grants` | Creates/replaces a `model` (`typed` or `env`) or `domain` window grant; returns `{ grant }` without secret values |
| `POST /<id>/network/domains` | Adds `{ domain }` live to a running space's allowlist and persists it |
| `GET /<id>/journal` | Returns gatekeeper `{ records, dropped, since }`; 409 `space_not_running` when stopped |
| `GET /<id>/apply` | Runs `bringCodeOut` + `describeApplyState` on a running space without writing to the user's repo |
| `POST /<id>/apply` | Runs `bringCodeOut` + `applyAsBranch` or `applyAsChanges` (optionally deleting the space afterwards) on a running space |

Errors serialize as `{ code, message, details }` with no stack trace: 400 validation errors, 404 missing space/place, 409 user-resolvable/state conflicts (`space_preparing`, `space_not_running`, `branch_exists`, apply refusals, `place_cannot_restrict_network`, `gatekeeper_missing`, `chats_not_saved`, `isolated_spaces_unreleased`, etc.), 502 place/space failures (`space_remove_incomplete`), and 500 `space_journey_failed` for unexpected non-`SpaceError` errors.

### Create

`POST /` validates `projectDirectory` (`project_not_registered`), `name` (`invalid_space_name`), `start` (`invalid_snapshot_mode`), `network` (`invalid_network`), and `setupCommands` (`invalid_setup_commands`), then returns 202 immediately and runs in the background, emitting `ohpichamber:space-progress` (`{ spaceId, step, failure, timestamp }`) on the global hub through `checking_place`, `creating`, `setting_network`, `bringing_code`, and `ready`. An allowlist request on a place with `hostIsolation: false` fails with `place_cannot_restrict_network`.

Failures after `creating` clean up containers, refs, and the record, leaving the entry in memory with `state: 'failed'` and `failure: { code, message, details, cleanup }` until dismissed via `DELETE /<id>` (which retries any leftover cleanup). While `preparing`, start/stop/remove/apply reject with `space_preparing`; failed entries reject them with `space_creation_failed`. History transfers in the background after `ready` (retried on `start` if `pending` or `failed`). Per-space operations (`start`, `stop`, `restart`, `remove`, `journal`, `apply`) serialize on an in-process per-space lock (`space_busy`).

### The record

`<dataDir>/spaces/records/<id>.json` (mode `0600`, atomic write via temp file + rename) stores `{ version: 1, network: { mode, domains }, repository, spacePath, base, history, grants, setup }`. It never stores secrets: `model` grants store `source: { kind: 'typed' }` or `{ kind: 'env', name }`, and the strict schema rejects any unexpected secret fields. Unreadable records are never overwritten or defaulted: `start` leaves the gatekeeper allowlist closed (`networkRestored: false`) and `list` exposes `network: null`.

### Repair

- **Restart container** (`POST /<id>/restart`): running spaces only. Writes a fresh token over `exec` (best-effort; logs and continues on failure), stops, starts, and restores network and grants.
- **Delete** (`DELETE /<id>`): removes space and archives chats.
- **Damage states**: `list` sets `damage: 'gatekeeper_gone'` when `verify` reports `gatekeeper_missing` (user must delete and recreate), or `'repairable'` otherwise (including when `verify` fails, so restart remains offered). A running space whose server fails to respond to session reads is marked "not answering" in UI.

### Apply dialog

Built on `GET` and `POST /<id>/apply`: defaults to branch mode named after the space, with "Delete the space afterwards" enabled unless a space session is actively working. Refusals that close uncommitted apply (`changes_do_not_apply`, `changes_route_closed`, `changes_blocked_by_link`, `changes_undecided`, `changes_partly_applied`) switch the dialog to branch mode; other refusals keep the current selection. Displays preview counts, `nestedRepositories`, `unmerged` paths (as plain text), and `newPathsUndecided` warnings. Stopped spaces with `damage: 'gatekeeper_gone'` omit apply. Delete offers "Apply first"; discard deletes directly after confirmation.

### Chat archive

Deleted-space chats are exported from the space's OMP Agent Service into the Host archive catalog under an opaque `archive_<spaceId>` workspace identity, never trusting source paths or workspace IDs:
- **Transfer**: fetches a parent-first manifest (max 1,000 roots via `ARCHIVE_MAX_CHATS`), exports each root as an uncompressed ustar bundle via `/api/ohpichamber/space/archive/sessions/<id>` (256 MiB / 5 min per session, 30 min total save timeout), preflighting member names, sizes, links, duplicates, destinations, and SHA-256 hashes. Compression and direct extraction are disabled. Non-native non-image attachments are rejected explicitly.
- **Atomicity**: writes to Host-owned archive storage before service import. By default, incomplete exports/imports roll back newly imported service references and retain the space (`409 chats_not_saved`); `?unsavedChats=delete` retains successful imports, reports failures, and deletes the space. Rollback/deletion never deletes shared global blobs.
- **Cold ownership**: imported sessions remain readable and deletable without starting a worker; mutations (reopen, run, branch, fork, relocate) return canonical `SESSION_READ_ONLY` (409). OMP remains the sole transcript writer.

### Spaces page

Project menu opens the project's spaces list ("New isolated space", rows with status/network/grant/menu; excludes Archive entries). Unregistered projects (`projectFolder.found === false`) list under "Spaces without a project" in Settings with apply disabled; deleting them logs any unreachable git refs and succeeds. Closing a project (`lib/spaces/space-close.ts`) stops idle running spaces for that folder and skips busy ones.

### Places page

Settings "Isolated spaces" page displays the switch, idle stop, places (Docker version, running/stopped counts, disk usage, missing-container orphans, "Download image", "Clean up…"), and spaces without a project. Unreachable places retain last-known UI state instead of polling or showing zero.

- **Disk measurement** (`places/docker-disk.ts`): parses `docker system df --verbose --format '{{json .}}'` for owner-labeled tools/space volumes and `docker image inspect` for `SPACE_BASE_IMAGE` and `RETIRED_SPACE_BASE_IMAGES`. `freeBytes` sums unmounted non-current tools volumes, the current image if unused by any container, and unreferenced retired images (shared layers count toward neither image while both remain).
- **Cleanup**: deletes owner-owned one-shot containers, non-current tools volumes, `SPACE_BASE_IMAGE`, and retired images without `--force`, recording `in_use` for any resource Docker refuses to remove. Never deletes the current tools volume, space volumes, or orphaned space containers.
- **Image guards**: `SPACE_BASE_IMAGE` is removed by digest without force (unlabeled public image); `RETIRED_SPACE_BASE_IMAGES` skips any image whose `RepoTags` contains tags other than its own digest reference. Because gatekeepers stay on the image they were created with until the space is deleted, a retired image remains `in_use` until the last space using it is removed.
- **Colima trim**: after a cleanup that removed at least one item on `colima` or `colima-<profile>`, runs `colima ssh --profile <profile> -- sudo -n fstrim --all` (2-minute timeout); failures are logged and never fail cleanup.
- **Cleanup refusals & pre-pull**: cleanup rejects with `space_preparing` or `image_pulling`. `POST /places/<place>/image` starts or joins a single-flight `docker pull`; the page polls `/disk` every 3 seconds while `imagePulling` is `true` and surfaces `imageFailure` on error.

### Idle stop

`idle-stop.ts` governs both host persistence and in-space monitoring:
- **Inside**: `startIdleStop` checks every minute when `OHPICHAMBER_SPACE_IDLE_STOP_FILE` is set. Activity is tracked from session status (`busy`/`retry`), treating sessions waiting on pending permissions or forms as idle. When idle time reaches `hours`, the server exits with `SPACE_IDLE_EXIT_CODE` (`75`), stopping the container while preserving volumes.
- **Host setting**: `isolatedSpacesIdleStop` (`{ enabled, hours }`, integer `1`–`168`, default `{ enabled: true, hours: 4 }`) is written serialized over `exec` to `/home/space/.ohpichamber-space/idle-stop.json` on create, start, restart, and setting updates. The server reads it only if it is a regular file <= 1 KiB that parses validly.
- **Host detection & gatekeeper**: `list` reports `stoppedIdle` for exited containers with exit code 75, and `journey` stops any running gatekeeper left beside an exited space (as does switch-off), serializing behind active space actions.
- **Not a boundary**: an agent can edit the file, hold a session busy, or exit with 75; this saves memory rather than restricting behavior.
- **UI**: a dropped stream on a running space triggers a space-list refresh so idle-stopped spaces show as stopped; composer submits on stopped spaces hold locally and prompt Start instead of hitting the 503 dispatcher error.

### Setup commands

`space-setup.ts` runs project worktree setup commands inside spaces:
- Accepts up to `100` commands of `4,000` characters (`invalid_setup_commands`, blank lines stripped), reusing the host's `.ohpichamber/project.json` trust prompt on the client.
- Runs queued in the background right after `ready` on creation (client holds the initial prompt only when the project's "wait for setup commands" option is enabled) and on demand via `POST /<id>/setup` (`space_setup_running` if busy).
- Executes each command via `timeout -k 10 3600 /bin/sh -c 'cd -- "$1" || exit 1; exec /bin/bash -c "$2" 2>&1'` with `$ROOT_PROJECT_PATH` and `$ROOT_WORKTREE_PATH` substituted to the space project path, stopping at the first non-zero exit. Host waits 61 minutes with `killTree`; exit code 124 marks `timedOut` only when 3600 seconds elapsed.
- Emits `ohpichamber:space-setup` per step and persists `running`, `done`, or `failed` (with `index`, `command`, `exitCode`, `timedOut`, `startedAt`, `finishedAt`, and tail output). An active record with no in-memory run is reported as `interrupted`.
- Output sanitization reads up to a 256 KiB tail (`keepTail`), resolves `\r` overwrites per line, strips ANSI/OSC/control/bidi characters, and stores at most 200 lines / 32 KiB.
- Commands run under the space's gatekeeper rules; the failure dialog lists domains blocked in the gatekeeper journal during `[startedAt, finishedAt]` with an Allow button.

### Grants

Two grant types plus live allowlist additions:
- **Model grants** (`kind: 'model'`): id equals `provider`; repeating a provider replaces its key. Supports `anthropic` (`x-api-key`), `google` (`x-goog-api-key`), and `openai`, `openrouter`, `groq`, `mistral`, `deepseek`, `xai` (`authorization` Bearer); others reject with `provider_not_supported`. Upstreams come from `packages/ui/src/lib/spaces/model-access.ts` (SDK defaults, not host catalog entries). Secrets arrive either inline (`typed`, never persisted) or as a host env var name (`env`, read at grant time and on start/restore; missing var returns `secret_source_missing`).
- **Domain window grants** (`kind: 'domain'`): assigned `open-<12 hex>` and window URL `http://gatekeeper:8080/model/<id>` with no header or secret.
- **Allowlist domain additions** (`POST /<id>/network/domains`): adds an exact domain (max 200 names -> `too_many_domains`; `network_is_open` if open mode) live to the gatekeeper first, then persists to the record.
- Grants apply to running spaces with readable records only (`space_not_running`, `space_record_unreadable`), send to the gatekeeper before saving to the record, and remain refused while `ISOLATED_SPACES_RELEASED` is `false`.
- On `start` and host startup (`restoreLostGrants`), `journey` re-pushes `env` model grants and `domain` grants, reporting restored ids (`grantsRestored`) and missing `typed` or unset `env` grants (`needsAccess`); unreadable legacy grants in a record are skipped with a warning. `GET /` queries `GET /policy` on running spaces with grants to compute `access` (`'granted'`, `'needs_access'`, `'unknown'`, or `null` while an action lock is held).

Journey known limits:
- Creation, setup-run tracking, and per-space locks live in process memory only: a host crash leaves in-progress creates at their current Docker/record state (`spacePath: null` is listed as `failed` with `space_code_never_arrived`), interrupted setup runs as `interrupted`, and separate host processes are uncoordinated.
- Failed history transfers retry only on `start`.
- Chat archive excludes turns still running at delete time and chats created after manifest fetch; mobile has no Archive page.

### Preview

Space dev servers are discovered via `/api/spaces/<id>/dev-servers` (`/proc/net/tcp` excluding the server port) and tunnelled over `/api/spaces/<id>/dev-tunnel` through the desktop app only (disabled with greyed rows in web/mobile):
- Desktop opens previews on `ohpichamber-preview.localhost:<port>` keyed by space id + directory + tab, isolated in an in-memory partition `ohpichamber-space-preview:<id>` with preload and Node integration disabled.
- `packages/electron`'s `space-preview.mjs` forces the space partition through a blackhole proxy that drops all connections except active tunnel ports, explicitly stripping Chromium's implicit bypass via `<-loopback>` (a PAC script is insufficient because Chromium bypasses loopback/`*.localhost` under PAC). Views attach only after proxy rules apply, closed tunnels remove their ports immediately, and shell favicon fetching is skipped for space partitions.
- "Open in browser" and `/api/system/probe-url` stay disabled for space previews; loopback navigation inside a space preview tunnels back into the same space.

Known limits: proxy rules are verified by live Electron runs; port hiding in the UI list is shared by port number across host and spaces; any local process on the user's machine can connect directly to the local tunnel port without the Electron partition's proxy rules.

## Code in

Project code enters a space as Git objects pushed over `ext::` using `execArgv` (`docker exec` for Docker). No network, ports, archives, or host mounts are used.

`createCodeIn({ git, place, temporaryDirectory, removeDirectory })` in `code-in.ts` exposes six functions:

| Function | Behavior |
|---|---|
| `takeSnapshot({ repository, spaceId, mode })` | Creates staged and working-tree snapshot commits on the host and writes `refs/ohpichamber/spaces/<id>/start`. `mode` is `'uncommitted'` or `'clean'`. |
| `listTravellingFiles(repository)` | Returns `{ files, notTravelling, totalBytes }` for untracked travelling files and excluded nested repositories (`notTravelling`). |
| `readTransferLimits(repository)` | Reports submodule paths and Git LFS usage for pre-create warnings. |
| `bringCodeIn({ repository, spaceId, mode, timeoutMs, innerMarginSeconds })` | Snapshots, pushes base and start commits, unfolds inside, and returns `{ spacePath, projectPath, base, staged, start, branch, objectFormat, identityCopied }`. |
| `sendHistory({ repository, spaceId, spacePath, base, timeoutMs, innerMarginSeconds })` | Pushes full commit history behind `base` into the space's side bare repository and unshallows it in the background. |
| `removeSpaceRefs({ repository, spaceId })` | Atomically deletes all refs under `refs/ohpichamber/spaces/<id>/`. |

Caller requirements:
- Pass `spacePath` and `base` from `bringCodeIn` into `sendHistory` in the background; calls with identical arguments share an in-progress run per process, while differing arguments reject with `history_in_progress`. Two separate host processes are uncoordinated.
- Treat `history_transfer_failed` as a warning; the space remains usable with shallow history.
- Call `removeSpaceRefs` on space deletion.
- Warn when `identityCopied` is incomplete (agent commits fail without both `user.name` and `user.email`).
- Pass Docker CLI env vars (`DOCKER_HOST`, `DOCKER_CONTEXT`, `DOCKER_CONFIG`, etc.) through `createHostGit` so `git` spawns `docker exec` with the right daemon target.

Error codes:
- `bringCodeIn`: `invalid_space_id`, `invalid_inner_margin`, `invalid_timeout`, `invalid_snapshot_mode`, `git_version_unreadable`, `git_too_old`, `project_folder_missing`, `not_a_git_work_tree`, `repository_has_no_commit`, `repository_has_unmerged_changes`, `space_ref_exists`, `invalid_branch_name`, `project_folder_does_not_travel`, `git_command_failed`, `space_path_in_use`, `code_unfold_failed`, and `code_transfer_failed` (`details.step` and `details.cause`).
- `sendHistory`: always `history_transfer_failed` (`details.step` and `details.cause`, including `invalid_space_path`, `not_a_commit`, `inside_command_failed`, `history_in_progress`).
- `takeSnapshot`, `listTravellingFiles`, `readTransferLimits`, `removeSpaceRefs`: validation/repository refusals, `git_command_failed`, runner codes, or `code_in_failed`.

### Host git

`createHostGit` in `host-git.ts` runs git via `run-command.ts` (`shell: false`), preserving user global config (so global ignores apply) while removing inherited override/trace/pathspec variables (`GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, `GIT_OBJECT_DIRECTORY`, `GIT_ALTERNATE_OBJECT_DIRECTORIES`, `GIT_NAMESPACE`, `GIT_COMMON_DIR`, shallow/graft/replace vars, `GIT_CONFIG_PARAMETERS`/`GIT_CONFIG_COUNT*`, default hash/ref format, `GIT_ALLOW_PROTOCOL`, author/committer vars, `GIT_LITERAL_PATHSPECS`, `GIT_GLOB_PATHSPECS`, `GIT_NOGLOB_PATHSPECS`, `GIT_ICASE_PATHSPECS`, `GIT_ATTR_SOURCE`, `GIT_TRACE*`; matched case-insensitively on Windows), and adding `GIT_OPTIONAL_LOCKS=0` and `GIT_TERMINAL_PROMPT=0`.

Every git call in code in/out also passes `-c core.hooksPath=<empty temp dir> -c core.fsmonitor=` so user hooks and fsmonitor daemons never run (`core.fsmonitor=` empty disables both command-path and boolean daemon modes). `init` passes `--template=`. Both code in and code out enforce a minimum host `git` version of `2.29.0` (`git_too_old` / `git_version_unreadable`), required for `fetch --no-write-fetch-head` and modern plumbing flags.

### The snapshot

After precondition checks (`not_a_git_work_tree`, `repository_has_no_commit`, `repository_has_unmerged_changes`, `space_ref_exists`), `takeSnapshot` copies the index and runs with `-c core.splitIndex=false`:

```sh
cp <git-path index> <temp>/index
GIT_INDEX_FILE=<temp>/index git write-tree
GIT_INDEX_FILE=<temp>/index git add --all --pathspec-from-file=- --pathspec-file-nul
GIT_INDEX_FILE=<temp>/index git write-tree
git commit-tree --no-gpg-sign <staged tree> -p HEAD
git commit-tree --no-gpg-sign <working tree> -p <staged>
git update-ref refs/ohpichamber/spaces/<id>/start <start> <zero id>
```

- Snapshot commits use `OhPiChamber <spaces@ohpichamber.invalid>` (`SNAPSHOT_IDENTITY` in `code-transfer.ts`) so missing user identity does not block creation. The start ref is created against the zero object id, so it never moves a ref that appeared concurrently, and it pins the snapshot chain through garbage collection as the base of the code-out patch.
- `core.splitIndex=false` prevents `git add` on a split-index copy from writing `sharedindex.*` files into the host `.git`.
- Untracked nested Git repositories are excluded via `:(exclude,literal)<path>` on stdin (avoiding shell/length limits and gitlink drift) and listed in `notTravelling`.
- For subfolder projects, the entire repository travels; `project_folder_does_not_travel` refuses if the subfolder is empty or ignored in the snapshot. `listTravellingFiles` reports disk sizes prior to `core.autocrlf`/clean-filter normalization.

### The transfer

1. Call `place.execArgv(spaceId)` up front to fail fast on stopped/missing spaces.
2. Run init script inside: fail with exit 3 (`space_path_in_use`) if `spacePath` exists; otherwise `git init --object-format=<fmt> --initial-branch=<branch>` and set `receive.shallowUpdate=true`.
3. Create a temporary bare sender (`--template=`) on the host with `objects/info/alternates` pointing to the repository's common object store and `shallow` pinning `base` (copies no objects).
4. Push `base` to `refs/ohpichamber/base`, then push `staged` and `start` to `refs/ohpichamber/start-index` and `refs/ohpichamber/start` (`git -c protocol.ext.allow=always -c push.pushOption= push --quiet --no-verify --no-signed --no-follow-tags --no-recurse-submodules <extUrl> <refspecs>`).
5. Unfold inside: copy single-line `user.name`/`user.email` if present, then `checkout -B <branch> refs/ohpichamber/start`, `reset --soft refs/ohpichamber/base`, and `read-tree refs/ohpichamber/start-index` (or `--detach` when host HEAD is detached).

`buildExtUrl` builds `ext::<argv>` with space escaped as `% ` and `%` as `%%`, rejecting empty args or control characters (`invalid_ext_argument`). `timeoutMs` (`1,000`–`86,400,000`, default 10 min for code-in pushes and 30 min for history) applies to host pushes; inside `timeout -s KILL` wraps receivers with `timeoutMs + innerMarginSeconds` (`1`–`3,600`, default `5` s). Inside init/unfold/shallow scripts have a fixed 5-minute limit. Temporary directories retry removal and attach `details.temporaryDirectoryLeft` without masking the primary error; failed transfers delete the host `start` ref (`details.refNotRemoved` if that fails).

### History

`sendHistory` short-circuits with `{ status: 'host_shallow' }` if the host repository is shallow, or `{ status: 'already_complete' }` if the space repository is already unshallowed (the answer comes from inside and only decides whether to send, so a lying space costs itself its history and nothing else). Otherwise it `rm -rf`s and reinitializes the side bare repository `/spaces/<id>/.ohpichamber-history.git` (dot-prefixed, which no project folder name can be), pushes full history behind `base` without a `shallow` file, and runs `timeout -s KILL <inner> git fetch --quiet --unshallow --no-tags <side> +refs/ohpichamber/base:refs/ohpichamber/base` inside. The fetch script removes the side repository whatever the fetch did; a failed step removes it again in the host `catch` before rethrowing. It changes no working tree, index, or HEAD inside, and commit ids stay the same. Concurrent in-process calls for one space share the run under way, because the side repository is one per space.

### A space that does not cooperate

Space receive errors are capped at 2,000 characters and never parsed; hangs and >1 MB output trigger `killTree` at the host timeout (inside receivers terminate at `timeoutMs + innerMarginSeconds`). Host code-in fetches nothing from the space.

### Killing a transfer

Pushes, code-out fetches, setup runs, and filter-invoking code-out git calls run with `killTree: true` in `run-command.ts`:
- POSIX spawns with `detached: true` and kills the negative process group (`-pid`).
- Windows invokes `SystemRoot\System32\taskkill.exe /T /F /PID <pid>` directly (`windowsHide: true`, no `detached`), because `git` does not share libuv's job object with child `docker exec` processes (`silent breakaway`).
- `killProcessTree` guards against non-integer or `pid <= 1` values and waits up to 5 seconds (`killWaitMs`) for kill and process exit before rejecting.
- Live `killTree` children are tracked until process `exit` (not pipe close, so pipe-holding escaped grandchildren cannot stall or alias pids) and cleaned up synchronously by a lazy `process.prependListener('exit', ...)` handler. `SIGKILL` skips this handler, leaving inside processes until their inner `timeout` expires.

### What code in does to the user's repository

Writes only new loose objects from `git add -A` (running clean filters such as Git LFS) into `.git/objects` and creates `refs/ohpichamber/spaces/<id>/start` (deleted by `removeSpaceRefs`). Nothing else in `.git` or the working tree is modified.

### Known limits

- Submodules travel as empty gitlinks (`readTransferLimits` lists them); untracked nested repositories do not travel.
- Missing `user.name` or `user.email` on the host leaves the space unable to commit without configuring identity (`identityCopied` warns callers).
- Git LFS files travel as pointers.
- Unborn-HEAD repositories are refused.
- Intent-to-add entries lose their index mark and arrive as untracked files; stashes, conflict states, and skip-worktree bits do not travel.
- Subfolder projects bring the whole repository; the space directory name sanitizes the repository root name to <=64 safe characters (defaulting to `project` if empty or `node_modules`).
- Unverified with partial clones, sparse checkouts, repositories over 1 GB, slow links, or newer git versions inside the container.

## Code out

Space work returns as Git objects fetched over `ext::` into a quarantine repository and promoted to `refs/ohpichamber/spaces/<id>/result` before applying as a branch or working-tree patch. All data from a space is untrusted.

`createCodeOut({ git, place, temporaryDirectory, removeDirectory, platform, readBackTimeoutMs, files })` in `code-out.ts` exposes:

| Function | Behavior |
|---|---|
| `bringCodeOut({ repository, spaceId, spacePath, timeoutMs, innerMarginSeconds, maxTransferBytes, maxChangedBytes, maxChangedEntries })` | Snapshots inside, fetches into quarantine, validates caps and objects, promotes to `refs/ohpichamber/spaces/<id>/result`, and returns `{ result, changedPaths, changedBytes, nestedRepositories, unmerged }` (lists capped at 100 paths). |
| `applyAsBranch({ repository, spaceId, branch })` | Creates `refs/heads/<branch>` at `result` without checking it out or touching working tree/applied refs. |
| `describeApplyState({ repository, spaceId })` | Reads `{ changesRoute, result, lastApplied, newPaths, newPathsOverLimit, newPathsUndecided, interruptedApply }` without modifying the repo. Takes turns with `applyAsChanges`. Reads nothing back when closed; never poll. |
| `applyAsChanges({ repository, spaceId, maxChangedBytes, maxChangedEntries })` | Applies delta since last apply (or since start when none or when all prior applies were thrown away) to the working tree. Closes the changes route permanently on refusal. Resolves `{ status: 'applied', appliedPaths, remembered, nestedRepositories, conflicted }` or `{ status: 'nothing_to_apply' }`. |

Caller requirements:
- Pass the `spacePath` returned by `bringCodeIn` (`requireSpaceProjectPath`).
- Call `bringCodeOut` before applying and whenever refreshing; concurrent `bringCodeOut` calls per space are uncoordinated.
- Distinguish `bringCodeOut`'s `changedPaths` (vs start) from `applyAsChanges`'s `appliedPaths` and `describeApplyState`'s `newPaths` (delta from active apply base).
- Offer only branch apply once `changesRoute === 'closed'` (`changes_route_closed`).
- Warn on `nestedRepositories`, `unmerged`, and `changes_do_not_apply`; call `removeSpaceRefs` on space deletion.

Error codes:
- `bringCodeOut`: validation/repo errors + `space_start_missing`, `result_ref_missing`, `result_not_a_commit`, `result_transfer_too_large`, `result_too_large`, `result_too_many_changes`, and `code_out_failed` (`details.step`, `details.cause`).
- `applyAsBranch`: `invalid_space_id`, `invalid_branch_name`, `result_missing`, `branch_exists` (including ref prefix collisions like `feature` vs `feature/x`), `git_command_failed`, runner/repo refusals, `code_out_failed`.
- `applyAsChanges`: `invalid_space_id`, `invalid_limit`, `space_start_missing`, `result_missing`, `changes_route_closed`, `changes_too_large`, `name_not_allowed_here`, `case_only_rename`, `changes_blocked_by_link`, `patch_not_possible`, `changes_do_not_apply`, `changes_partly_applied`, `changes_undecided`, `git_command_failed`, runner/repo refusals, `code_out_failed`.

### The snapshot inside

Runs inside with `IMAGE_ONLY_PATH`, `timeout -s KILL` (5 min + margin), stdout redirected to `/dev/null`, and fd 3 closed for all git/hook commands (`3>&-`). Copies the space index (`core.splitIndex=false`), runs `git add --all`, and creates a tree; if different from `HEAD^{tree}`, commits on top of `HEAD` as `OhPiChamber <spaces@ohpichamber.invalid>` with `ohpichamber: uncommitted changes from the space` and updates `refs/ohpichamber/result`. Only the final commands write `<commitId>\n` and up to 256 KiB of `git ls-files --unmerged -z` (captured before `add --all`) to fd 3. Even though a container process could write to its shell's `/proc/$PPID/fd/10` (`dash` fd 3 duplicate), the host only uses the commit id to select which object to fetch and treats reported paths as untrusted display strings. Working tree, index, and branch inside remain untouched. Unborn HEAD inside fails as `inside_command_failed`.

### The quarantine

Creates a temporary bare repository (`--template=`) with `objects/info/alternates` pointing at the user repository's objects and fetches `+refs/ohpichamber/result:refs/ohpichamber/result` with:

```sh
git -c protocol.ext.allow=always -c fetch.fsckObjects=true -c transfer.fsckObjects=true \
    -c fetch.prune=false -c fetch.writeCommitGraph=false -c fetch.unpackLimit=1 -c transfer.unpackLimit=1 \
    fetch --quiet --no-tags --no-recurse-submodules --no-write-fetch-head --no-auto-gc --refmap= --update-shallow \
    ext::<execArgv> /usr/bin/timeout -s KILL <seconds> /usr/bin/git upload-pack <spacePath> \
    +refs/ohpichamber/result:refs/ohpichamber/result
```

- `--update-shallow` permits fetching from spaces whose history transfer has not completed.
- `fetch.fsckObjects` and `transfer.fsckObjects` reject malformed objects and hostile tree names (`.git`, `.GIT`, `git~1`, `.git `, `.git.`, `..`, `a/../../x`, `.git/hooks/x`).
- `unpackLimit=1` keeps incoming objects in a growing pack for transfer size polling.
- `--no-tags`, `--refmap=`, and explicit refspec block extra refs/tags; after fetch, quarantine checks `refs/ohpichamber/result` exists (`result_ref_missing`) and is a commit (`result_not_a_commit`). Quarantines are always deleted on exit.

### Caps and the deadline

- **Deadline**: `timeoutMs` (10 min default) + `innerMarginSeconds` (5 s default) with `killTree`.
- **Transfer size**: `maxTransferBytes` (256 MiB default); polls quarantine directory size every 100 ms, aborts via `AbortSignal` when exceeded, and re-checks post-fetch (`result_transfer_too_large`).
- **Result size**: before promote, quarantine inspects `diff-tree -r -z --no-renames <start> <result>` and `rev-list --objects --no-object-names <result> --not <start>` via `git cat-file --batch-check` (no object inflation). New objects (`newBytes`) must fit within `maxChangedBytes` (128 MiB default), and no non-blob object (commit or tree) may exceed 4 MiB (`result_too_large`). `changedBytes` (sum of both sides of changed paths for patching) is reported by `bringCodeOut` and enforced at `applyAsChanges` (`changes_too_large`).
- **Entry, folder, and depth caps**: `maxChangedEntries` (100,000 default) bounds changed paths, new objects, and unique folders; `32 * maxChangedEntries` (3.2M default) bounds cumulative folder depth steps; listings over 64 MiB reject as too many changes. At bring-out only the path and object counts reject (`result_too_many_changes`); `changedBytes`, folder, and depth caps are measured unbounded there and reject only at `applyAsChanges` (`changes_too_large`), where they keep worst-case patch generation and apply memory/time within bounds. `git fetch` still inflates single objects in quarantine memory during indexing.

### The promote

Fetches `+refs/ohpichamber/result:refs/ohpichamber/spaces/<id>/result` from quarantine into the host repository without `ext`, `unpackLimit`, or `--update-shallow`. A forged `shallow` file inside a space causes git to refuse updating non-shallow host refs; `bringCodeOut` verifies the ref exists and matches the quarantine commit (`result_ref_missing`).

### Apply

- **`applyAsBranch`**: validates name with `git check-ref-format --branch` (requiring exact match to block `@{-1}`, leading `-`, and control chars) and creates the branch against the zero object id (`branch_exists` if taken).
- **`applyAsChanges`**: checks caps, path names, and symlinks/junctions, then builds and checks a binary patch in a temp file at the work-tree root:

```sh
git diff-tree -r -p --binary --full-index --no-renames --no-ext-diff --no-textconv --no-color --src-prefix=a/ --dst-prefix=b/ --output=<file> <start> <result>
git -c apply.whitespace=nowarn -c apply.ignoreWhitespace=no apply --binary --whitespace=nowarn --check <file>
git -c apply.whitespace=nowarn -c apply.ignoreWhitespace=no apply --binary --whitespace=nowarn <file>
```

Never passes `--3way`, `--index`, or `--unsafe-paths`. Plumbing ignores `diff.noprefix`, `diff.relative`, colors, and mnemonic prefixes.

- **Incremental applies & throw-away detection**: successful applies atomically update `refs/ohpichamber/spaces/<id>/applied`, `applied-from`, and `applied-head` (when HEAD has a commit). For each path of a prior apply, `whatBecameOf` classifies it as:
  - **kept**: working tree matches the applied blob;
  - **edited**: working tree matches neither side, or matches the pre-apply side while a commit reachable from `HEAD` and not `applied-head` (queried once via `git --literal-pathspecs log --format= --name-only -z --no-renames --no-show-signature <HEAD> ^<applied-head> --` with no path filter) touched it;
  - **thrown away**: working tree matches the pre-apply side and no commit since touched it.
- **`decideBase` order**:
  1. If `refs/ohpichamber/spaces/<id>/changes-closed` exists, reject immediately with `changes_route_closed`.
  2. If every path of every prior apply was thrown away (early-exiting check), patch from `start`.
  3. If every path of the last apply was thrown away, patch from `applied-from`.
  4. If some paths of the last apply were thrown away and others were kept/edited, reject with `changes_do_not_apply` (naming `thrownAway` and `stillThere` counts/paths and noting uncommitted files that would block branch merge/checkout) and close the route.
  5. Otherwise patch from `applied`.
- **Bounded read-back**: `readBackTimeoutMs` (5 min default) bounds the whole check. Files are opened with `O_NOFOLLOW | O_NONBLOCK`, verified as regular files (preventing symlink/FIFO hangs), streamed in 64 KiB chunks to compute git blob SHA-1/SHA-256 (retrying up to 4 times 100 ms apart on size change -> `changes_undecided` / `read_back_failed`), and matched against pre/post blobs by raw bytes first; only files matching neither side are hashed through user clean filters via `git hash-object --stdin-paths` using the working tree's `.gitattributes` and a non-existent index (never reading `.gitattributes`, `.lfsconfig`, or `.gitmodules` from the space's commit). Git commands during read-back and dry run use `killTree` on timeout/exit.
- **Filesystem name & case checks** (`nameNotAllowedHere`): before building a patch, validates created paths per platform (Windows invalid chars `< > : " / \ | ? *`, ASCII 1–31, trailing space/dot, device names `CON`/`PRN`/`AUX`/`NUL`/`COM1`–`COM9`/`LPT0`–`LPT9`/`CONIN$`/`CONOUT$`, 259-char path / 247-char dir limits unless `core.longpaths`; 255-byte component limit and 1024-byte full-path limit across all platforms) and checks collisions/case-only renames when `core.ignorecase` or `core.precomposeunicode` is enabled using full Unicode case folding (`lower -> upper -> lower`) + NFC composition (`name_not_allowed_here`, `case_only_rename`), leaving the route open.
- **Link checks** (`changes_blocked_by_link`): checks every parent directory of created/deleted paths via `lstat` (catching POSIX symlinks and Windows junctions) and deepest-existing-directory `realpath` (catching non-link redirections inside the work tree), allowing only tracked links (`120000`) explicitly deleted by the patch. Closes the route on refusal.
- **Intent & crash recovery**: before `git apply`, writes `applying`, `applying-from`, and `applying-head` in one ref transaction and runs `git apply` with `killTree` (timeout/abort) and `keepAtExit` (POSIX survival if the host exits, stderr redirected to an unlinked temp file read via 64 KiB `keepTail` so a broken pipe never kills a printing smudge filter). Subsequent calls inspect the working tree and dry-run forward/backward against `applying*` (falling back to `applied-from`/`start` if needed) to finalize completed applies, drop unstarted intents, or close the route as `changes_partly_applied`.
- **Concurrency & failure modes**: `applyAsChanges` and `describeApplyState` serialize per `(common git dir realpath, spaceId)` in process memory. Unbuildable patches fail with `patch_not_possible` (route open). Dry-run conflicts fail with `changes_do_not_apply` (reporting `ignoredInTheWay` or `filteredInTheWay` when applicable) and close the route (`changes-closed`). Mid-apply I/O errors fail with `changes_partly_applied` and close the route.

### What code out does to the user's repository

- `bringCodeOut` writes only new objects and `refs/ohpichamber/spaces/<id>/result` (no `FETCH_HEAD`, `shallow`, tags, commit-graph, gc, hooks, or fsmonitor).
- `applyAsBranch` creates only the branch ref and its reflog.
- Refused `applyAsChanges` writes only `refs/ohpichamber/spaces/<id>/changes-closed`.
- Applied `applyAsChanges` updates only working tree files and `applied`/`applied-from`/`applied-head` (removing `applying*`); index, `HEAD`, and other refs stay untouched.

### Known limits

- **Filters**: `applyAsChanges` runs user clean/smudge filters only for attributes already in the working tree (`.gitattributes` added by the patch itself does not trigger filters during apply); `applyAsBranch` runs none. Read-back runs clean filters only (never smudge).
- **Filter-transformed files on repeat rounds**: files managed by clean filters like Git LFS whose applied bytes differ from what the clean filter reads back cannot apply a second time as changes (`filteredInTheWay`, route closes; use branch).
- **Windows exec bit & line endings**: `applyAsChanges` loses executable mode when `core.filemode=false` (branch preserves it); `core.autocrlf` / `eol` attributes transform working-tree line endings on apply.
- **Nested repos & conflicts**: agent-created nested git repos arrive as empty gitlink directories (`nestedRepositories`); unresolved space merges write conflict markers as plain content (`unmerged` on bring-out, `conflicted` regex scan on apply).
- **Control characters in paths** are counted before being redacted to `?` in warnings.
- **Manual edits vs throw-aways**: partial manual reverts or colleague commits pulled onto thrown-away files count as kept/edited, blocking incremental re-apply (`changes_do_not_apply`); uncommitted pre-space edits in the start snapshot also prevent `git restore` from matching pre-apply bytes cleanly. Amending a commit to drop a file removes its commit history and counts as thrown away; commits dropped by a merge still count as user edits. Merging an applied branch and then applying as changes conflicts and closes the route.
- **Turkish dotless `ı` / `I`**: folded together by `nameNotAllowedHere` even on APFS volumes that keep them distinct (route stays open; branch holds it).
- **Read-back bounds**: every path of the last apply is read on repeat apply/`describeApplyState`; exceeding `readBackTimeoutMs` closes the route with `changes_undecided`. Invisible changes (gitlinks, exec-bit with `core.filemode=false`, byte-identical filter blobs) count as kept.
- **Partial writes & crashed temp dirs**: `git apply` is file-by-file (`changes_partly_applied` can leave partial changes). Killed hosts leave `ohpichamber-code-out-*` temp directories (`bringCodeOut` quarantines or small patch files); `git hash-object` and `git log` exit when their stdout pipe closes unless blocked in an infinite filter.
- **Memory before rejection**: `git fetch` inflates single objects in memory inside quarantine before size caps run; transfer caps stop inside senders only at their inner timeout.
- **Concurrency & unverified shapes**: `bringCodeOut` and cross-process applies are uncoordinated; unverified with partial clones, sparse checkouts, >1 GB repos, or slow links.

## New tools at the next start

`start` on a stopped space whose tools mount differs from the current tools key recreates the space container on the current tools volume (running spaces are never interrupted or auto-upgraded):
1. Rebuild spec from the old container's labels and inspected memory limit.
2. `docker rename` the old container to `ohpichamber-space-<id>-space-old`.
3. Create, verify, start, and await readiness of the new container on the current tools volume.
4. Remove the old container and prune unused tools volumes.

All persistent data stays in the work and home volumes, and the token stays intact. On failure in step 3, the new container is removed by the container id printed by `docker create` (never by name, preventing accidental deletion if the old container regained its name), and the old container is renamed back. If `docker create` failed after creating an unnamed-aside conflict, the old container stays as `-old` and `verify`/`exec`/`stop` reject with `space_move_unfinished`.

Only `start` repairs an unfinished move: if `-old` exists and the plain-named container is stopped, `start` removes the unfinished container by inspected id without `--force` and restores `-old` before proceeding. Calls of `start` for one space share one in-flight run inside a process, and `stop` waits on any in-process `start` for that space before stopping. `verify`, `exec`, and `stop` rename nothing; they reject with `space_move_unfinished` when only the aside container exists, telling the caller to start the space.

Known limits:
- Two host processes sharing an owner are uncoordinated during a concurrent move; removing by create id and without `--force` prevents either process from deleting a running container.
- A move interrupted after starting the new container but before deleting `-old` will roll back and re-move at the next `start` of the stopped space.
- Starting a stopped space requires preparing the current tools volume (no fallback to old tools when offline).
- If the agent deleted its token file inside a stopped space, `start` times out waiting for `/health` unless the container is recreated.

## Rollback

`create` checks all resource names are free, then creates resources. On any failure before completion, it removes everything carrying the new space id and owner (containers, then volumes, then networks), keeping shared tools volumes and the base image, and attaches `details.rollbackFailures` if anything remains. Name-taken failures skip rollback so existing spaces are untouched.

`manager.createSpace` runs `place.verify` after `place.create` and removes any unverified or un-inspectable space. `list` and `remove` tolerate resources disappearing between listing and inspection, and `remove` treats "removal of container ... is already in progress" as removed.

On interrupted steps (`command_timeout`, `command_killed`, `command_output_too_large`), `create` sweeps once, waits 2 seconds, and sweeps again, inspecting the space's expected resource names directly and removing any unlabeled leftovers created by a late daemon step (`details.uncertain: true`). Along with the two tools-volume paths in "Fill rollback" and disk cleanup image removal, these are the only places unlabeled resources can be deleted.

## Process rules

`run-command.ts` spawns executables directly (`shell: false`, `windowsHide: true`), always applying a timeout and output cap (`maxOutputBytes`, optionally `keepTail`). Dependencies are injected for testing.
- Plain timeouts kill the `docker` CLI only; `exec` commands inside containers continue running unless wrapped with `timeout` inside or passed `killTree: true`.
- `killTree: true` (code-in pushes, setup `exec`, code-out fetches/git calls) kills the process tree and registers an exit cleanup handler.
- `keepAtExit: true` (real `git apply` only) retains `killTree` for timeouts/aborts, skips the host-exit kill handler, drops stdout, and sends stderr to an unlinked temp file read back via `keepTail`.
- `signal` (`AbortSignal`) triggers tree kill and rejects with the signal's `SpaceError` reason or `command_aborted`.
- `stdin` accepts `string` or `Buffer` (raw bytes for packed tarballs); `cwd` is used only by `tools-pack.ts`; `env` is used only by `host-git.ts`; `colima ssh` cleanups share `runCommand`.
- `check()` maps `ENOENT` to `docker_cli_missing` (other spawn errors report `errno`) and verifies `docker info --format '{{json .SecurityOptions}}'` includes `seccomp,profile=(builtin|default)`.
- Known limit: on interactive Windows desktop sessions, `docker.exe` spawns `conhost.exe` even with `windowsHide`; whether a console window flashes in that environment is unverified.

## Base image

`SPACE_BASE_IMAGE` in `places/docker.ts` is `node:24-bookworm` pinned by its multi-arch OCI index digest:

```
node@sha256:3d27e5c11e5786e309ec3e03f93ae536eb36e6e5eb3714d5eb3300a36157add0
```

It must be a multi-arch index (`application/vnd.oci.image.index.v1+json` covering `linux/amd64` and `linux/arm64`), never an arch-specific manifest. When bumping:
1. Verify `docker manifest inspect <ref>` (or `docker buildx imagetools inspect`) returns an OCI image index with `linux/amd64` and `linux/arm64` and matches `docker images --digests node`.
2. Re-check the image's default environment variables in `hardening.ts`.
3. Move the replaced digest into `RETIRED_SPACE_BASE_IMAGES` in `places/docker.ts`.

## Tests

```sh
bun run --cwd packages/web test -- server/lib/spaces
OHPICHAMBER_TEST_DOCKER=1 bun run --cwd packages/web test -- server/lib/spaces
OHPICHAMBER_TEST_DOCKER_PACKED=1 bun run --cwd packages/web test -- server/lib/spaces/places/packed
```

- **Default unit suite**: runs all non-Docker tests using `memory-place.ts`, `fake-docker.ts`, real host git (`code-in.test.js`, `code-out.test.js` against `code-in-bait.ts` local folder stand-ins; transfer tests skipped on `win32` where fixed scripts require POSIX `sh`), Express/`createUiAuth` sockets (`dispatcher.test.js`, `command-stream.test.js`, `websocket.test.js`), `gatekeeper-program.test.js` (rule unit checks + low-cap spawned socket saturation tests using `allowHalfOpen`), `journey.test.js`, `routes.test.js`, `release.test.js` (proving `ISOLATED_SPACES_RELEASED = false` across every entry point), `run-command.test.js` (process-tree kill, `keepAtExit`, `AbortSignal`, Windows `taskkill /T`), `space-archive.test.js`, `space-setup.test.js`, `idle-stop.test.js`, `space-records.test.js`, `tools.test.js`, `tools-filler.test.js` (skipped on `win32`), `tools-pack.test.js`, `hardening.test.js`, `host-git.test.js`, `labels.test.js`, `layout.test.js`, `manager.test.js`, `host.test.js`, `space-server.test.js`, and `gatekeeper-channel.test.js`.
- **Live Docker suite** (`OHPICHAMBER_TEST_DOCKER=1`): runs `places/contract.docker.live.test.js`, `places/escape.docker.live.test.js`, `places/server.docker.live.test.js`, `places/code-in.docker.live.test.js`, `places/code-out.docker.live.test.js`, `places/dispatcher.docker.live.test.js`, `places/sessions.docker.live.test.js`, and `places/grants.docker.live.test.js`. Each live file creates an isolated random owner id, pays one tools fill (~1.6 GB first-run image pull), removes all spaces/helpers/tools volumes in `afterAll`, and asserts zero leftovers. Over `DOCKER_HOST=ssh://`, hanging tests scale host timeout and inner margin from measured `docker exec` round trips.
- **Packed build live test** (`OHPICHAMBER_TEST_DOCKER_PACKED=1`): runs `places/packed.docker.live.test.js`, compiling `sdk` and packing local `web` and `sdk` tarballs (requires workspace dependencies installed).

Escape-suite positive-control invariants (`places/escape-suite.ts`, `places/docker-live-support.js`):
- External network attempts first verify an unrestricted bridge container can reach `example.com:443` (failing as inconclusive offline).
- Host-listener checks run a `--network host` listener reporting all local IPv4 addresses, verify both a plain bridge container and a plain `--internal` network (without `gateway_mode_ipv4=isolated`) connect to it, then assert the space fails on every host IP, `host.docker.internal`, and `gateway.docker.internal`.
- Read-only tools mount checks run `ohpichamber --version` first, verify 10 write/delete/chmod/remount attempts fail specifically with `Read-only file system` (not `Permission denied`, which only proves root ownership), and confirm `/proc/mounts` lists `ro`.
- Credential searches verify a clean space holds no OAuth/private-key/token patterns across `/home/space`, `/tmp`, `/spaces/<id>`, and process environments, controlled by planted decoys.
- Gatekeeper tests confirm an allowed IANA domain connects before asserting port/blocklist/mode/`auth.openai.com` refusals, confirm the gatekeeper itself reaches the host and outer-network test containers, test `deny:blocked-address` using a real helper container on the outer network (avoiding flaky external wildcard DNS), verify `deny:too-many-tunnels` at 80 concurrent connections, verify outer-network neighbors cannot hit the gatekeeper's listeners, and verify window header injection via SHA-256 hashes without leaking the secret anywhere inside the space or metadata.
- Cross-space tests spin up a second space of the same owner and verify neither space can reach the other's server, gatekeeper, or `gatekeeper` DNS alias.
- Memory OOM test (1 GiB test container) allocates ~650 MiB and requires exit code 137 while keeping the server inside healthy.

Manual leftover check:

```sh
docker ps -a --filter label=ohpichamber.space
docker network ls --filter label=ohpichamber.space
docker volume ls --filter label=ohpichamber.space
```
