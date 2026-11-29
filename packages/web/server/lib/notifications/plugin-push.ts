import { createHash, randomBytes, randomUUID } from 'node:crypto';

export interface PluginNotice {
  title: string;
  body?: string | undefined;
  tag?: string | undefined;
  sessionId?: string | undefined;
}

export interface PluginPushSession {
  found: boolean;
  name: string;
}

export interface PluginPushTag {
  tag: string;
  apnsTag: string;
}

export const pluginPushTag = (tag: string | undefined): PluginPushTag => {
  const digest = tag
    ? createHash('sha256').update(tag).digest('hex').slice(0, 16)
    : randomBytes(8).toString('hex');
  const pushTag = `plugin-${digest}`;
  return { tag: pushTag, apnsTag: `${pushTag}@${randomUUID()}` };
};

export interface PluginPushData {
  url: string;
  sessionId?: string | undefined;
  sessionName: string;
  type: 'plugin';
}

interface PluginPushDependencies {
  fanoutPush: (input: {
    title: string;
    body: string;
    phoneBody: string;
    tag: string;
    apnsTag?: string;
    data: PluginPushData;
  }) => Promise<void>;
  isPushSuppressed: () => Promise<boolean>;
  readSessionSummary: (sessionId: string) => Promise<PluginPushSession>;
  phoneBodyOf: (prefix: string, text: string | undefined) => string;
  deepLink: (sessionId: string) => string;
}

export const createPluginPush = ({
  fanoutPush, isPushSuppressed, readSessionSummary, phoneBodyOf, deepLink,
}: PluginPushDependencies) => async ({ title, body = '', tag, sessionId: requestedSessionId }: PluginNotice): Promise<void> => {
  if (await isPushSuppressed()) return;
  const pushTag = pluginPushTag(tag);
  const session = requestedSessionId ? await readSessionSummary(requestedSessionId) : null;
  const verifiedSessionId = session?.found === true ? requestedSessionId : undefined;
  const phoneBody = phoneBodyOf(title, body) || title;
  await fanoutPush({
    title,
    body,
    phoneBody,
    tag: pushTag.tag,
    apnsTag: pushTag.apnsTag,
    data: {
      url: verifiedSessionId ? deepLink(verifiedSessionId) : '/',
      sessionId: verifiedSessionId,
      sessionName: session?.found === true ? session.name : '',
      type: 'plugin',
    },
  });
};
