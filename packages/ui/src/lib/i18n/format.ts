export type I18nParams = Record<string, string | number | boolean | null | undefined>;

export function formatTemplate(template: string, params?: I18nParams): string {
  if (!params) {
    return template;
  }

  return template.replace(/\{([^{}]+)\}/g, (match, rawKey) => {
    const value = params[rawKey.trim()];
    if (value === null || value === undefined) return match;
    return String(value);
  });
}
