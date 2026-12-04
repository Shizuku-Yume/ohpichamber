import { TRAY_LOCALE_DICTIONARIES } from './tray-locales.mjs';

/**
 * @param {string} command
 * @param {ReadonlySet<string>} remoteSafeCommands registry-derived set of commands remote pages may invoke.
 */
export const isRemoteSafeCommand = (command, remoteSafeCommands) => remoteSafeCommands.has(command);


const SPLASH_COLOR_PATTERN = /^(?:#[\da-f]{3,8}|(?:rgba?|hsla?|oklch|oklab)\([\d.,%\s/+-]*\))$/i;

export const isSplashColor = (value) => SPLASH_COLOR_PATTERN.test(String(value));

export const redactHostsConfigForRemote = (config) => ({
  ...config,
  hosts: config.hosts.map(({ clientToken: _clientToken, requestHeaders: _requestHeaders, ...host }) => host),
});

export const parseTrayLocale = (value) => (
  Object.keys(TRAY_LOCALE_DICTIONARIES).find((locale) => locale === value) ?? null
);
