import log from 'electron-log/main.js';
import fs from 'node:fs';
import path from 'node:path';
import { installStartupMarkSink, isDev, startupStartedAt } from './early-startup.mjs';
import { createLoadFailureWarningFilter } from './load-failure-warnings.mjs';

const STARTUP_PERF_ENABLED_VALUES = new Set(['1', 'true']);
const ELECTRON_STARTUP_PERF_PHASES = new Set([
  'electron.entry',
  'electron.app.ready',
  'electron.window.created',
  'electron.main.loaded',
  'electron.server.start',
  'electron.server.ready',
  'electron.navigation.start',
  'electron.navigation.ready',
  'electron.renderer.dom-ready',
  'electron.renderer.loaded',
  'electron.window.ready-to-show',
]);
const ELECTRON_STARTUP_DOCUMENT_CLASSES = new Set(['splash', 'application']);
const logElectronStartupEvent = ({ phase, at, totalDurationMs, durationMs, documentClass }) => {
  const enabled = STARTUP_PERF_ENABLED_VALUES.has(String(process.env.OHPICHAMBER_STARTUP_PERF ?? '').toLowerCase());
  if (!enabled || !ELECTRON_STARTUP_PERF_PHASES.has(phase)) return;
  const event = { phase, at, totalDurationMs };
  if (Number.isFinite(durationMs) && durationMs >= 0) event.durationMs = durationMs;
  if (ELECTRON_STARTUP_DOCUMENT_CLASSES.has(documentClass)) event.documentClass = documentClass;
  log.info('[startup-performance]', event);
};
export const recordElectronStartupPerformance = (phase, details = {}) => {
  logElectronStartupEvent({
    phase,
    at: Date.now(),
    totalDurationMs: Math.max(0, performance.now() - startupStartedAt),
    durationMs: details.durationMs,
    documentClass: details.documentClass,
  });
};

export const classifyStartupDocument = (url) => String(url || '').startsWith('data:') ? 'splash' : 'application';

const LOG_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export const initializeDesktopLog = () => {
  log.initialize();
  log.transports.file.maxSize = 5 * 1024 * 1024;
  log.transports.file.level = 'info';
  log.transports.console.level = isDev ? 'debug' : 'warn';

  // The in-process Host uses console, so route it through the desktop log too.
  Object.assign(console, log.functions);

  // Node prints process warnings through console.error, so Electron's per-attempt
  // "Failed to load URL" warnings would flood main.log while the browser panel
  // waits for a dev server. Wrap Node's printer so repeats go to debug instead.
  const printProcessWarning = process.listeners('warning').find((listener) => listener.name === 'onWarning');
  if (printProcessWarning) {
    const shouldReportWarning = createLoadFailureWarningFilter();
    process.off('warning', printProcessWarning);
    process.on('warning', (warning) => {
      if (shouldReportWarning(warning)) printProcessWarning(warning);
      else log.debug(`electron: ${warning.message}`);
    });
  }

  // The entry module and the early window recorded their marks before the
  // logger existed; they precede everything this module records.
  installStartupMarkSink(logElectronStartupEvent);
  recordElectronStartupPerformance('electron.main.loaded');

  try {
    const logPath = log.transports.file.getFile().path;
    const logDir = path.dirname(logPath);
    const cutoff = Date.now() - LOG_MAX_AGE_MS;
    for (const entry of fs.readdirSync(logDir)) {
      const candidate = path.join(logDir, entry);
      try {
        const info = fs.statSync(candidate);
        if (info.isFile() && info.mtimeMs < cutoff) {
          fs.unlinkSync(candidate);
        }
      } catch {
        void 0;
      }
    }
  } catch {
    void 0;
  }
};
