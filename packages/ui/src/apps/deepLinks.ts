
import { isLinkIdentifier } from '@/lib/router/messageFocus';
import { parsePairingConnectionPayload, parsePairingConnectionPayloadString, type PairingConnectionPayload } from '@/lib/connectionPayload';

const DEEP_LINK_SCHEME = 'ohpichamber';

export type SessionsFilter = 'all' | 'attention' | 'recent';
export type ViewTarget = 'files' | 'mcp' | 'instances';

export type DeepLinkIntent =
  | { type: 'pairing'; payload: PairingConnectionPayload | null }
  | { type: 'tracker-item'; url: string; serverId?: string }
  | { type: 'session'; sessionId: string; directory?: string; messageId?: string; serverId?: string }
  | { type: 'new-session'; directory?: string; projectId?: string; agent?: string; model?: string }
  | { type: 'sessions'; filter?: SessionsFilter }
  | { type: 'status' }
  | { type: 'pages'; receivedId?: string; serverId?: string }
  | { type: 'settings'; section?: string; providerId?: string }
  | { type: 'changes'; path?: string; staged?: boolean }
  | { type: 'view'; target: ViewTarget };

export const isReceivedPageId = (id: string): boolean => /^rp_[0-9a-f]{32}$/.test(id);

export const isNotificationPullRequest = (url: string): boolean =>
  /^https:\/\/github\.com\/[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}\/pull\/[1-9]\d{0,14}$/i.test(url)
  && new URL(url).href === url;

const trimSlashes = (value: string): string => value.replace(/^\/+|\/+$/g, '');

const segmentsOf = (url: URL): string[] => {
  const pathSegments = trimSlashes(url.pathname).split('/').filter(Boolean);
  if (url.host) {
    return [url.host, ...pathSegments];
  }
  return pathSegments;
};

export function parseDeepLink(raw: string | null | undefined): DeepLinkIntent | null {
  if (typeof raw !== 'string' || raw.length === 0) {
    return null;
  }

  if (/^ohpichamber:\/\/connect[/?]/i.test(raw.trim())) {
    const payload = parsePairingConnectionPayload(raw) ?? parsePairingConnectionPayloadString(raw);
    return { type: 'pairing', payload };
  }

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }

  if (url.protocol !== `${DEEP_LINK_SCHEME}:`) {
    return null;
  }

  const segments = segmentsOf(url);
  const route = (segments[0] ?? '').toLowerCase();
  const rest = segments.slice(1);
  const query = url.searchParams;

  switch (route) {
    case 'tracker-item': {
      const item = query.get('url')?.trim() ?? '';
      return isNotificationPullRequest(item) ? { type: 'tracker-item', url: item } : null;
    }

    case 'session': {
      const sessionId = rest[0] || query.get('id') || '';
      if (!sessionId) {
        return null;
      }
      const messageId = query.get('message')?.trim() ?? '';
      return {
        type: 'session',
        sessionId,
        directory: query.get('dir') ?? undefined,
        ...(isLinkIdentifier(messageId) ? { messageId } : {}),
      };
    }

    case 'new':
    case 'new-session':
      return {
        type: 'new-session',
        directory: query.get('dir') ?? undefined,
        projectId: query.get('project') ?? undefined,
        agent: query.get('agent') ?? undefined,
        model: query.get('model') ?? undefined,
      };

    case 'sessions': {
      const filter = query.get('filter');
      return {
        type: 'sessions',
        filter: filter === 'attention' || filter === 'recent' || filter === 'all' ? filter : undefined,
      };
    }

    case 'status':
      return { type: 'status' };

    case 'pages': {
      if (url.username || url.password || url.port) return null;
      const ids = [...rest, ...query.getAll('receivedId'), ...query.getAll('id')];
      if (ids.length === 0) return { type: 'pages' };
      return ids.length === 1 && isReceivedPageId(ids[0]) ? { type: 'pages', receivedId: ids[0] } : null;
    }

    case 'settings': {
      const section = rest[0] || query.get('section') || undefined;
      const provider = query.get('provider')?.trim();
      const intent: DeepLinkIntent = { type: 'settings', section };
      if (section === 'usage' && provider && /^[a-z0-9][a-z0-9-]{0,79}$/.test(provider)) {
        intent.providerId = provider;
      }
      return intent;
    }

    case 'changes':
      return {
        type: 'changes',
        path: rest.join('/') || query.get('path') || undefined,
        staged: query.get('staged') === 'true',
      };

    case 'view': {
      const target = (rest[0] || '').toLowerCase();
      if (target === 'changes') {
        return { type: 'changes' };
      }
      if (target === 'files' || target === 'mcp' || target === 'instances') {
        return { type: 'view', target };
      }
      return null;
    }

    default:
      return null;
  }
}
