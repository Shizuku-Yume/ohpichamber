export function isValidCommitHash(hash: unknown): hash is string {
  return typeof hash === 'string' && /^[0-9a-fA-F]{7,40}$/.test(hash);
}

export const normalizeUpstreamTarget = (remote: string, branch: string) => {
  const remoteName = String(remote || '').trim();
  const branchName = String(branch || '').trim();
  if (!remoteName || !branchName) {
    return null;
  }
  return {
    remote: remoteName,
    branch: branchName,
    full: `${remoteName}/${branchName}`,
  };
};
