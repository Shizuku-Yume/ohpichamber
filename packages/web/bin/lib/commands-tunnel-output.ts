import { findClosestMatch } from './cli-args.js';
import { EXIT_CODE, TunnelCliError } from './cli-errors.js';
import { isCancel as clackIsCancel } from '../cli-output.js';

interface TunnelQrOptions {
  json?: boolean;
  quiet?: boolean;
  explicitQr?: boolean;
  qr?: boolean;
}

export type TunnelModeRequirements = {
  key?: string;
  label?: string;
  requires?: readonly string[];
};

export function isPromptCancelled<Value>(value: Value | symbol): value is symbol {
  return clackIsCancel(value);
}

function isQrFailure(value: unknown): value is { message?: unknown } {
  return value !== null && value !== undefined;
}

export async function displayTunnelQrCode(url: string) {
  try {
    const qrcode = await import('qrcode-terminal');
    console.log('\n📱 Scan this QR code to access the tunnel:\n');
    qrcode.default.generate(url, { small: true });
    console.log('');
  } catch (error) {
    console.warn(`Warning: Could not generate QR code: ${isQrFailure(error) ? error.message : undefined}`);
  }
}

function isTruthyEnv(value: string | undefined) {
  if (value === undefined) return false;
  const normalized = value.trim().toLowerCase();
  if (!normalized) return false;
  return normalized !== '0' && normalized !== 'false' && normalized !== 'no';
}

export function shouldDisplayTunnelQr(options: TunnelQrOptions | null | undefined) {
  if (options?.json) return false;
  if (options?.quiet) return false;
  if (options?.explicitQr === true) return options.qr === true;
  if (!process.stdout?.isTTY) return false;
  return !isTruthyEnv(process.env.CI);
}

export function formatModeRequirements(mode: TunnelModeRequirements | null | undefined) {
  const requires = Array.isArray(mode?.requires) ? mode.requires.filter(Boolean) : [];
  if ((mode?.key || '') === 'managed-local') {
    return 'config-path (or default cloudflared config)';
  }
  if (requires.length === 0) {
    return 'none';
  }
  return requires.join(', ');
}

export function unknownTunnelCommand(
  command: 'tunnel' | 'tunnel profile',
  subcommand: string | null | undefined,
  known: string[],
) {
  const suggestion = findClosestMatch(subcommand, known);
  const hint = suggestion ? ` Did you mean '${suggestion}'?` : '';
  return new TunnelCliError(
    `Unknown ${command} subcommand '${subcommand}'.${hint} Use 'ohpichamber tunnel help'.`,
    EXIT_CODE.USAGE_ERROR
  );
}

export function tunnelStartError(port: number, status: number, detail?: string, reason?: string) {
  if (reason === 'ui_password_required') {
    return new Error(
      `OhPiChamber on port ${port} runs without a UI password, which a public tunnel requires. `
      + `Stop it with \`ohpichamber stop -p ${port}\`, then run tunnel start again: `
      + 'the instance it starts gets a UI password.'
    );
  }
  const baseError = detail || `Tunnel start failed (${status})`;
  const isCloudflareTimeout = /context deadline exceeded|Client\.Timeout exceeded while awaiting headers|failed to request quick Tunnel/i.test(baseError);
  const userError = isCloudflareTimeout
    ? `Cloudflare quick tunnel request timed out. ${baseError}`
    : baseError;
  return new Error(`${userError} Run \`ohpichamber logs -p ${port}\` for details.`);
}
