import type { ErrorRequestHandler } from '../shared/http-contracts.js';
import { errorFieldsOf } from '../shared/error-fields.js';
import { problem } from '../shared/http-problem.js';
import { redactGitText } from '../git/redaction.js';

export const createTerminalErrorHandler = (log?: (message: string) => void): ErrorRequestHandler => {
  const write = log ?? ((message: string) => { console.error(message); });
  return (cause, req, res, _next) => {
    const fields = errorFieldsOf(cause);
    write(`Unhandled route error on ${req.method} ${req.originalUrl}: ${redactGitText(fields.message ?? 'unknown error')}`);
    if (res.headersSent) {
      res.destroy(cause instanceof Error ? cause : undefined);
      return;
    }
    problem(res, 500, 'INTERNAL_ERROR', 'The host encountered an unexpected error while handling the request.');
  };
};
