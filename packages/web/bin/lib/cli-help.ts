import { isString } from '../../server/lib/shared/object-guards.js';
import { DEFAULT_PORT } from './cli-option-defaults.js';

function levenshteinDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  const row = (index: number): number[] => {
    const value = dp[index];
    if (value === undefined) throw new Error('Missing edit-distance row');
    return value;
  };
  const cell = (i: number, j: number): number => {
    const value = row(i)[j];
    if (value === undefined) throw new Error('Missing edit-distance cell');
    return value;
  };
  for (let i = 0; i <= m; i++) row(i)[0] = i;
  for (let j = 0; j <= n; j++) row(0)[j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      row(i)[j] = a[i - 1] === b[j - 1]
        ? cell(i - 1, j - 1)
        : 1 + Math.min(cell(i - 1, j), cell(i, j - 1), cell(i - 1, j - 1));
    }
  }
  return cell(m, n);
}

export function findClosestMatch(input: string | null | undefined, candidates: string[], maxDistance = 3): string | null {
  if (!isString(input) || input.length === 0 || !Array.isArray(candidates)) {
    return null;
  }
  const normalized = input.toLowerCase();
  let bestCandidate: string | null = null;
  let bestDistance = maxDistance + 1;
  for (const candidate of candidates) {
    const distance = levenshteinDistance(normalized, candidate.toLowerCase());
    if (distance < bestDistance) {
      bestDistance = distance;
      bestCandidate = candidate;
    }
  }
  return bestDistance <= maxDistance ? bestCandidate : null;
}

export function showHelp(): void {
  console.log(`
 OhPiChamber - Host Gateway and web interface for the OMP Agent Service

USAGE:
  ohpichamber [COMMAND] [OPTIONS]

COMMANDS:
  serve          Start the web server (daemon default)
  stop           Stop running instance(s)
  restart        Stop and start the server
  status         Show server status
  schedule       Manage scheduled tasks
  session        Create, inspect, and read OhPiChamber sessions
  models         Show default and favorite models
  projects       Show configured projects and IDs
  control        Show OhPiChamber control-plane commands
  tunnel         Tunnel lifecycle commands
  startup        Manage launch at system startup
  logs           Tail OhPiChamber logs
  connect-url    Generate URL/QR for connecting another client

OPTIONS:
  -p, --port              Web server port (default: ${DEFAULT_PORT})
  --host                  Bind address (default: 127.0.0.1)
  --hostname              Alias for --host outside tunnel commands
  --lan                   Bind to 0.0.0.0 for LAN access
  --server <url>          Public/server URL for connect-url links
  --relay                 connect-url: also include the end-to-end-encrypted relay transport
  --ui-password [password] Protect browser UI with a password (generates one when omitted)
  --api-only              Start API routes only, without serving browser UI assets
  --foreground            Run server in foreground (use with systemd/process managers)
  --no-daemon             Alias for --foreground
  -h, --help              Show help
  -v, --version           Show version

ENVIRONMENT:
  OHPICHAMBER_HOST             Bind address (e.g. 0.0.0.0 for all interfaces)
  OHPICHAMBER_LAN_URL          LAN address pairing links offer (e.g. http://192.168.1.20:3000 in Docker)
  OHPICHAMBER_UI_PASSWORD      Alternative to --ui-password flag
  OHPICHAMBER_UI_SESSION_TTL_HOURS        Browser sign-in lifetime in hours (default: 12)
  OHPICHAMBER_UI_TRUSTED_SESSION_TTL_DAYS Sign-in lifetime on a trusted device in days (default: 7)
  OHPICHAMBER_API_ONLY         Set to true/1 to start API routes only
  OHPICHAMBER_DATA_DIR         Override OhPiChamber data directory
  OHPICHAMBER_AGENT_RUNTIME_ARCHIVE  Local path or URL of the Agent runtime archive, for installs without GitHub access

EXAMPLES:
  ohpichamber                    # Start in daemon mode on default port 3000 (or free port)
  ohpichamber --port 8080        # Start on port 8080 (daemon)
  ohpichamber --lan --port 3002  # Start on LAN at 0.0.0.0:3002
  ohpichamber serve --foreground # Start in foreground (for systemd Type=simple)
  ohpichamber connect-url --port 3000 --qr
  ohpichamber connect-url --server https://ohpichamber.example.com
  ohpichamber control           # Show control-plane commands for agents/scripts
  ohpichamber startup enable     # Start OhPiChamber at user login
  ohpichamber tunnel help        # Show tunnel lifecycle help
  ohpichamber logs               # Follow logs for latest running instance
`);
}

export function showControlHelp(): void {
  console.log(`
 OhPiChamber Control Commands

USAGE:
  ohpichamber <COMMAND> [OPTIONS]

COMMANDS:
  status                         Show running OhPiChamber runtimes
  session                        Create, inspect, and read sessions
  models                         Show default and favorite models
  projects                       Show configured projects and IDs
  schedule                       Manage scheduled tasks
  tunnel                         Inspect tunnel status/readiness
  logs                           Tail logs for CLI-managed runtimes

DETAILED HELP:
  ohpichamber session --help     Show session creation, status, and message options
  ohpichamber models --help      Show model defaults and favorites help
  ohpichamber projects --help    Show project list help
  ohpichamber schedule --help    Show scheduled task actions and schedule options
  ohpichamber tunnel help        Show tunnel lifecycle/status commands
  ohpichamber status --help      Show runtime status options

COMMON OPTIONS:
  --json                         Output machine-readable JSON
  -q, --quiet                    Print minimal output
  -p, --port <port>              Target a specific OhPiChamber runtime
  --ui-password <password>       Authenticate to a password-protected runtime

EXAMPLES:
  ohpichamber status
  ohpichamber models
  ohpichamber projects
  ohpichamber session --help
  ohpichamber schedule --help
`);
}

export function showStartupHelp(): void {
  console.log(`
 OhPiChamber Startup Commands

USAGE:
  ohpichamber startup <SUBCOMMAND> [OPTIONS]

SUBCOMMANDS:
  status      Show startup integration status
  enable      Install and start native user startup integration
  disable     Stop and remove native user startup integration

OPTIONS:
  -p, --port              Web server port used by startup service
  --host                  Bind address used by startup service
  --ui-password           Protect browser UI with single password
  --api-only              Start API routes only, without serving browser UI assets
  --no-env-snapshot       Do not save current environment for startup service
  --json                  Output machine-readable JSON
  -q, --quiet             Suppress non-essential output

EXAMPLES:
  ohpichamber startup enable
  ohpichamber startup enable --port 3000
  ohpichamber startup enable --port 3000 --api-only --host 0.0.0.0
  ohpichamber startup status --json
`);
}

export function showConnectUrlHelp(): void {
  console.log(`
 OhPiChamber Connect URL

USAGE:
  ohpichamber connect-url [OPTIONS]

DESCRIPTION:
  Generate an ohpichamber:// connection link for adding this server to another
  OhPiChamber app. If no server is running on the selected port, it starts one.

OPTIONS:
  -p, --port <port>       Server port to use or start (default: ${DEFAULT_PORT})
  --host <address>        Bind address when starting the server
  --hostname <address>    Alias for --host
  --lan                   Bind to 0.0.0.0 for LAN access when starting
  --server <url>          Public URL saved into the connection link
  --server-url <url>      Alias for --server
  --relay                 Also include the end-to-end-encrypted relay transport
                          so the link works away from the local network. The
                          device prefers the direct connection when reachable;
                          the instance brings the relay up on its own. Set
                          privateRelay.relayUrl in settings.json to use a
                          self-hosted relay.
  --name <label>          Label saved with the remote client token
  --ui-password <value>   Protect browser access when UI routes are enabled
  --api-only              Start in headless/API-only mode when starting
  --qr                    Print a QR code for the connection link
  --json                  Output machine-readable JSON
  -q, --quiet             Print only the connection link
  -h, --help              Show this help

EXAMPLES:
  ohpichamber connect-url --port 3000 --qr
  ohpichamber connect-url --port 3000 --api-only --lan --server http://workstation.local:3000 --qr
  ohpichamber connect-url --server https://ohpichamber.example.com --name Workstation
  ohpichamber connect-url --relay --name "My laptop"
`);
}

export function showTunnelHelp(): void {
  console.log(`
 Tunnel Lifecycle Commands

USAGE:
  ohpichamber tunnel <SUBCOMMAND> [OPTIONS]

SUBCOMMANDS:
  help        Show this tunnel help
  providers   Show available tunnel providers and capabilities
  ready       Check tunnel readiness for a provider
  doctor      Run deep tunnel diagnostics
  status      Show tunnel status
  start       Start a tunnel
  stop        Stop active tunnel (keep server running)
  profile     Manage saved managed-remote profiles

COMMON OPTIONS:
  -p, --port              Target OhPiChamber instance port
  --host                  Bind address when auto-starting an instance
  --lan                   Bind to 0.0.0.0 when auto-starting an instance
  --ui-password [password] Protect browser UI when auto-starting an instance (generates one when omitted)
  --api-only              Start API routes only when auto-starting an instance
  --json                  Output machine-readable JSON
  --all                   Apply to all running instances (doctor default, stop)

START OPTIONS:
  --provider <id>         Tunnel provider id (default: cloudflare)
  --mode <id>             Tunnel mode (default: the provider's first mode)
  --https-port <port>     Tailscale: HTTPS port of the tailnet address (443, 8443, 10000)
  --profile <name>        Start tunnel from saved profile name
  --config [path]         Managed-local config path (optional)
  --token <token>         Managed-remote token (visible in process list)
  --token-file <path>     Read token from file (recommended)
  --token-stdin           Read token from stdin
  --hostname <hostname>   Managed-remote hostname
  --connect-ttl <value>   Connect-link TTL (e.g. 30m, 24h, 1d)
  --session-ttl <value>   Session TTL (e.g. 8h, 24h, 1d)
  --qr                    Print QR code for resulting tunnel URL
  --no-qr                 Disable QR output
  --dry-run               Validate inputs without applying changes

OUTPUT OPTIONS:
  --show-secrets          Show full tokens in output (default: redacted)
  --plain                 Disable colors and decorations
  -q, --quiet             Suppress non-essential output
  --json                  Output machine-readable JSON

BEHAVIOR NOTES:
  - One active tunnel per OhPiChamber instance.
  - Starting a different mode/provider replaces the current tunnel and revokes old connect links/sessions.
  - Connect links are one-time; generating a new link revokes the previous unused link.

PROFILE USAGE:
  ohpichamber tunnel profile list [--provider <id>] [--json]
  ohpichamber tunnel profile show --name <name> [--provider <id>] [--json]
  ohpichamber tunnel profile add --provider <id> --mode managed-remote --name <name> --hostname <host> --token <token> [--force] [--json]
  ohpichamber tunnel profile add --provider <id> --mode managed-remote --name <name> --hostname <host> --token-file <path> [--force] [--json]
  ohpichamber tunnel profile remove --name <name> [--provider <id>] [--json]

SHELL COMPLETION:
  ohpichamber tunnel completion bash   Generate Bash completion script
  ohpichamber tunnel completion zsh    Generate Zsh completion script
  ohpichamber tunnel completion fish   Generate Fish completion script

EXAMPLES:
  ohpichamber tunnel providers
  ohpichamber tunnel ready --provider cloudflare
  ohpichamber tunnel doctor --provider cloudflare
  ohpichamber tunnel status
  ohpichamber tunnel start --qr
  ohpichamber tunnel start --profile prod-main
  ohpichamber tunnel start --provider cloudflare --mode managed-remote --token-file ~/.secrets/cf-token --hostname app.example.com
  ohpichamber tunnel start --provider cloudflare --mode managed-local --config ~/.cloudflared/config.yml
  ohpichamber tunnel start --dry-run --provider cloudflare --mode managed-remote --token-file ~/.secrets/cf-token --hostname app.example.com
  echo "$TOKEN" | ohpichamber tunnel profile add --provider cloudflare --mode managed-remote --name prod-main --hostname app.example.com --token-stdin
  ohpichamber tunnel profile list --provider cloudflare
  ohpichamber tunnel profile list --json --show-secrets
  ohpichamber tunnel stop --port 3000
`);
}
