import { dlopen, read as readNative } from 'bun:ffi';
import { readFileSync } from 'node:fs';

let native;

function failure(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

function bindings() {
  if (process.platform !== 'linux') throw failure('PIDFD_UNAVAILABLE');
  if (native) return native.symbols;
  try {
    native = dlopen('libc.so.6', {
      pidfd_open: { args: ['i32', 'u32'], returns: 'i32' },
      pidfd_send_signal: { args: ['i32', 'i32', 'ptr', 'u32'], returns: 'i32' },
      close: { args: ['i32'], returns: 'i32' },
      __errno_location: { args: [], returns: 'ptr' },
    });
    return native.symbols;
  } catch { throw failure('PIDFD_UNAVAILABLE'); }
}

export function terminateIdentity(identity, signal) {
  if (!Number.isSafeInteger(identity.pid) || identity.pid < 1 || !/^[0-9]+$/.test(identity.startTicks)) throw failure('PIDFD_IDENTITY_INVALID');
  const signalNumber = signal === 'SIGKILL' ? 9 : signal === 'SIGTERM' ? 15 : null;
  if (signalNumber === null) throw failure('PIDFD_SIGNAL_INVALID');
  const symbols = bindings();
  const fd = symbols.pidfd_open(identity.pid, 0);
  if (fd < 0) {
    if (readNative.i32(symbols.__errno_location(), 0) === 3) return false;
    throw failure('PIDFD_UNAVAILABLE');
  }
  // Acquire the immutable kernel process handle first. If the PID was reused
  // before open, the birth check rejects that handle; reuse after this check
  // cannot redirect pidfd_send_signal to a different process.
  let outcome;
  let outcomeIsError = false;
  try {
    let stat;
    try {
      stat = readFileSync(`/proc/${identity.pid}/stat`, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ESRCH') outcome = false;
      else throw failure('PIDFD_IDENTITY_UNAVAILABLE');
    }
    if (outcome === undefined) {
      const fields = stat.slice(stat.lastIndexOf(')') + 2).trim().split(/\s+/);
      if (fields[19] !== identity.startTicks) outcome = false;
      else if (symbols.pidfd_send_signal(fd, signalNumber, null, 0) === 0) outcome = true;
      else {
        const errno = readNative.i32(symbols.__errno_location(), 0);
        if (errno === 3) outcome = false;
        else if (errno === 38) throw failure('PIDFD_UNAVAILABLE');
        else throw failure('PIDFD_SIGNAL_FAILED');
      }
    }
  } catch (error) {
    outcome = error;
    outcomeIsError = true;
  }
  if (symbols.close(fd) !== 0) throw failure('PIDFD_CLOSE_FAILED');
  if (outcomeIsError) throw outcome;
  return outcome;
}
