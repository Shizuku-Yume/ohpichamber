import fsp from 'node:fs/promises';
import path from 'node:path';

const askpassScriptContent = () => `#!/bin/bash
PROMPT="$1"
PROMPT_LOWER="$(printf '%s' "$PROMPT" | tr '[:upper:]' '[:lower:]')"

# A one-time code prompt may say "password" too ("One-time password:"), and
# the stored SSH password never answers it.
is_one_time_prompt() {
  case "$PROMPT_LOWER" in
    *one-time*|*"one time"*|otp*|*" otp"*|*"(otp"*) return 0 ;;
  esac
  return 1
}

if [[ -n "$OHPICHAMBER_SSH_ASKPASS_VALUE" ]]; then
  if [[ "$PROMPT_LOWER" == *"passphrase"* ]] || { [[ "$PROMPT_LOWER" == *"password"* ]] && ! is_one_time_prompt; }; then
    printf '%s\\n' "$OHPICHAMBER_SSH_ASKPASS_VALUE"
    exit 0
  fi
fi

DEFAULT_ANSWER=""
HIDDEN_INPUT="true"

if [[ "$PROMPT" == *"yes/no"* ]]; then
  DEFAULT_ANSWER="yes"
  HIDDEN_INPUT="false"
fi

if command -v osascript >/dev/null 2>&1; then
  /usr/bin/osascript <<'APPLESCRIPT' "$PROMPT" "$DEFAULT_ANSWER" "$HIDDEN_INPUT"
on run argv
  set promptText to item 1 of argv
  set defaultAnswer to item 2 of argv
  set hiddenInput to item 3 of argv

  try
    if hiddenInput is "true" then
      set response to display dialog promptText default answer defaultAnswer with hidden answer buttons {"Cancel", "OK"} default button "OK"
    else
      set response to display dialog promptText default answer defaultAnswer buttons {"Cancel", "OK"} default button "OK"
    end if
    return text returned of response
  on error
    error number -128
  end try
end run
APPLESCRIPT
  exit $?
fi

# DISPLAY=1 is the placeholder older OpenSSH needs to call askpass at all. It
# names no X server, so a dialog program must not see it: on Wayland an X11
# toolkit would try to open it and fail instead of using the real session.
if [[ "$DISPLAY" == "1" ]]; then
  unset DISPLAY
fi

has_graphical_session() {
  [[ -n "$WAYLAND_DISPLAY" || -n "$DISPLAY" ]]
}

# OpenSSH looks a bare SSH_ASKPASS name up on PATH, so this does too.
USER_ASKPASS=""
if [[ -n "$OHPICHAMBER_SSH_ASKPASS_FALLBACK" ]]; then
  USER_ASKPASS="$(type -P -- "$OHPICHAMBER_SSH_ASKPASS_FALLBACK" 2>/dev/null)"
fi
if [[ -n "$USER_ASKPASS" ]]; then
  exec "$USER_ASKPASS" "$PROMPT"
fi

if has_graphical_session && command -v zenity >/dev/null 2>&1; then
  if [[ "$HIDDEN_INPUT" == "true" ]]; then
    zenity --entry --title="OhPiChamber SSH" --text="$PROMPT" --hide-text
  else
    zenity --entry --title="OhPiChamber SSH" --text="$PROMPT" --entry-text="$DEFAULT_ANSWER"
  fi
  exit $?
fi

if has_graphical_session && command -v kdialog >/dev/null 2>&1; then
  if [[ "$HIDDEN_INPUT" == "true" ]]; then
    kdialog --title "OhPiChamber SSH" --password "$PROMPT"
  else
    kdialog --title "OhPiChamber SSH" --inputbox "$PROMPT" "$DEFAULT_ANSWER"
  fi
  exit $?
fi

printf '%s\\n' "$DEFAULT_ANSWER"
`;

const writeAskpassScript = async (scriptPath) => {
  await fsp.writeFile(scriptPath, askpassScriptContent(), { mode: 0o700 });
  await fsp.chmod(scriptPath, 0o700);
};

const windowsAskpassScriptContent = () => `$value = [Environment]::GetEnvironmentVariable('OHPICHAMBER_SSH_ASKPASS_VALUE')
if ($null -ne $value) {
  [Console]::Out.WriteLine($value)
}
`;

const windowsAskpassWrapperContent = () => `@echo off\r
"%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%~dp0askpass.ps1"\r
`;

export async function writeAskpassFiles(platform, sessionDir) {
  if (platform === 'win32') {
    const scriptPath = path.join(sessionDir, 'askpass.ps1');
    const wrapperPath = path.join(sessionDir, 'askpass.cmd');
    try {
      await fsp.writeFile(scriptPath, windowsAskpassScriptContent());
      await fsp.writeFile(wrapperPath, windowsAskpassWrapperContent());
    } catch (error) {
      await Promise.allSettled([
        fsp.rm(scriptPath, { force: true }),
        fsp.rm(wrapperPath, { force: true }),
      ]);
      throw error;
    }
    return { askpassPath: wrapperPath, cleanupPaths: [wrapperPath, scriptPath] };
  }

  const askpassPath = path.join(sessionDir, 'askpass.sh');
  await writeAskpassScript(askpassPath);
  return { askpassPath, cleanupPaths: [askpassPath] };
}

export function authEnvironment(sshAuth, parsed) {
  const auth = sshAuth.get(parsed);
  if (!auth) return process.env;
  const userAskpass = (process.env.SSH_ASKPASS || '').trim();
  /** @type {Record<string, string | undefined>} */
  const env = {
    ...process.env,
    SSH_ASKPASS_REQUIRE: 'force',
    SSH_ASKPASS: auth.askpassPath,
    DISPLAY: process.env.DISPLAY || '1',
    ...(auth.sshPassword ? { OHPICHAMBER_SSH_ASKPASS_VALUE: auth.sshPassword.trim() } : {}),
  };
  if (userAskpass && userAskpass !== auth.askpassPath) env.OHPICHAMBER_SSH_ASKPASS_FALLBACK = userAskpass;
  return env;
}
