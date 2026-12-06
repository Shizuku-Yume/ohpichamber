import type { SourceControlIdentity } from './types';

type IssueReference = {
  number: number;
  identity?: SourceControlIdentity;
  project?: { owner: string; name: string };
};

export const parseIssueReference = (value: string): IssueReference | null => {
  const trimmed = value.trim();
  if (!trimmed) return null;

  const referenceMatch = trimmed.match(/^#?(\d+)$/u);
  if (referenceMatch) {
    const number = Number(referenceMatch[1]);
    return Number.isFinite(number) && number > 0 ? { number } : null;
  }

  try {
    const url = new URL(trimmed);
    if (url.hostname.toLowerCase() !== 'github.com') return null;
    const segments = url.pathname.split('/').filter(Boolean);
    const issuesIndex = segments.findIndex((segment) => segment === 'issues');
    if (issuesIndex !== 2 || issuesIndex + 1 >= segments.length) return null;

    const number = Number(segments[issuesIndex + 1]);
    if (!Number.isFinite(number) || number <= 0) return null;

    return {
      number,
      identity: { provider: 'github', instance: 'github.com' },
      project: { owner: segments[0], name: segments[1] },
    };
  } catch {
    return null;
  }
};
