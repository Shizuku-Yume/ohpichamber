import { z } from 'zod';

const optionalText = z.union([z.string(), z.undefined()]).catch(undefined);

const gitErrorTextSchema = z.object({
  stderr: optionalText,
  stdout: optionalText,
  message: optionalText,
}).loose();

const permissiveGitErrorFields = gitErrorTextSchema.catch(() => ({}));

export const parseGitErrorText = (cause: unknown): string | null => {
  const { stderr, stdout, message } = permissiveGitErrorFields.parse(cause);
  const fallback = !message && cause != null ? String(cause) : '';
  const chunks = [stderr ?? '', stdout ?? '', message ?? '', fallback]
    .map((chunk) => chunk.trim())
    .filter(Boolean);
  const text = chunks
    .filter((chunk, index) => !chunks.some((other, otherIndex) => otherIndex !== index && other.length > chunk.length && other.includes(chunk)))
    .join('\n')
    .trim();
  return text.length > 0 ? text : null;
};
