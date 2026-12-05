/**
 * @typedef {object} DesktopCommandSpec
 * @property {import('zod').ZodType} schema zod schema for the command's args object.
 * @property {boolean} remoteSafe whether a page served by another host may invoke the command.
 */

const summarizeIssues = (error) => error.issues
  .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
  .join('; ');

/**
 * Builds the desktop IPC dispatch table from the command specs (schemas and
 * remote-safe flags) and the handler implementations. The key sets must match
 * exactly; a mismatch is a programmer error and fails at construction.
 *
 * @param {Record<string, DesktopCommandSpec>} specs
 * @param {Record<string, (browserWindow: unknown, args: unknown) => unknown>} handlers
 */
export const createIpcRegistry = (specs, handlers) => {
  const specCommands = Object.keys(specs);
  const handlerCommands = Object.keys(handlers);
  const specCommandSet = new Set(specCommands);
  const handlerCommandSet = new Set(handlerCommands);
  const missingHandlers = specCommands.filter((command) => !handlerCommandSet.has(command));
  const extraHandlers = handlerCommands.filter((command) => !specCommandSet.has(command));
  if (missingHandlers.length > 0 || extraHandlers.length > 0) {
    const parts = [];
    if (missingHandlers.length > 0) parts.push(`missing handlers: ${missingHandlers.join(', ')}`);
    if (extraHandlers.length > 0) parts.push(`handlers without spec: ${extraHandlers.join(', ')}`);
    throw new Error(`Desktop IPC registry mismatch (${parts.join('; ')})`);
  }

  const remoteSafeCommands = new Set(
    specCommands.filter((command) => specs[command].remoteSafe === true),
  );

  const has = (command) => specCommandSet.has(command);

  const dispatch = async (command, browserWindow, rawArgs) => {
    const spec = specs[command];
    if (!spec) {
      throw new Error(`Unknown desktop command: ${command}`);
    }
    const parsed = spec.schema.safeParse(rawArgs ?? {});
    if (!parsed.success) {
      throw new Error(`Invalid arguments for ${command}: ${summarizeIssues(parsed.error)}`);
    }
    return handlers[command](browserWindow, parsed.data);
  };

  return { has, remoteSafeCommands, dispatch };
};
