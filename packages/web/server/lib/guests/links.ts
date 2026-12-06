import { isWildcardLinkOrigin, type LinksContribution } from 'ohpichamber-sdk';

type LinkIdentifierKind = NonNullable<LinksContribution['urls']>['identifier'];

const IDENTIFIER_GROUPS = {
  'key-number': '[A-Za-z][A-Za-z0-9_]{0,31}-\\d{1,16}',
  number: '\\d{1,16}',
  'short-code': '[A-Za-z0-9][A-Za-z0-9_-]{0,63}',
} satisfies Record<LinkIdentifierKind, string>;

const SEGMENT = '[^/]{1,256}';
const TEMPLATE_MAX = 256;
const LITERAL = /^[A-Za-z0-9._~-]+$/;
const QUERY_TEMPLATE = /^([A-Za-z0-9_.-]{1,64})=\{id\}$/;

const escapeLiteral = (segment: string) => segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const identifierPatternOf = (kind: LinkIdentifierKind) => `^${IDENTIFIER_GROUPS[kind]}$`;

const compileLinkUrlTemplate = (template: string, kind: LinkIdentifierKind) => {
  const fail = (reason: string): never => { throw new Error(reason); };
  if (!template.startsWith('/') || template.length > TEMPLATE_MAX) fail('link template must be a path');
  const group = IDENTIFIER_GROUPS[kind];
  const queryAt = template.indexOf('?');
  const pathPart = queryAt === -1 ? template : template.slice(0, queryAt);
  const queryPart = queryAt === -1 ? null : template.slice(queryAt + 1);
  const segments = pathPart === '/' ? [] : pathPart.slice(1).split('/');
  let ids = 0;
  let multi = 0;
  let source = '';
  for (const segment of segments) {
    if (segment === '{id}') {
      ids += 1;
      source += `/(${group})`;
    } else if (segment === '{segment}') {
      source += `/${SEGMENT}`;
    } else if (segment === '{segments+}') {
      multi += 1;
      source += `/${SEGMENT}(?:/${SEGMENT}){0,19}`;
    } else if (segment === '' || segment === '.' || segment === '..' || /[{}]/.test(segment) || !LITERAL.test(segment)) {
      fail(`link template has an invalid segment: ${segment}`);
    } else {
      source += `/${escapeLiteral(segment)}`;
    }
  }
  if (multi > 1) fail('link template uses {segments+} more than once');
  if (queryPart === null) {
    if (ids !== 1) fail('link template names {id} once');
    return { path: `^${source}(?:/|$)` };
  }
  const query = QUERY_TEMPLATE.exec(queryPart);
  if (!query || query[1] === undefined || ids !== 0) return fail('a query template is "?name={id}" with no {id} in the path');
  return { path: segments.length === 0 ? '^/$' : `^${source}(?:/|$)`, query: { name: query[1] } };
};

export const toPublicLinks = (links: LinksContribution) => {
  const declaredUrls = links.urls;
  const urls = declaredUrls
    ? {
      origin: declaredUrls.origin,
      identifierPattern: identifierPatternOf(declaredUrls.identifier),
      patterns: declaredUrls.item.map((template) => compileLinkUrlTemplate(template, declaredUrls.identifier)),
      itemTemplate: isWildcardLinkOrigin(declaredUrls.origin) ? null : declaredUrls.item.find((template) => !template.includes('{segment')) ?? null,
    }
    : null;
  return { action: links.action, keys: [...(links.identifier?.keys ?? [])], urls };
};
