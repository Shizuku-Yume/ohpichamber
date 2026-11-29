import type { SourceControlProviderDescriptor } from './providers/descriptor';

const unknownDescriptors = new Map<string, SourceControlProviderDescriptor>();

export const unknownProviderDescriptor = (id: string): SourceControlProviderDescriptor => {
  const cached = unknownDescriptors.get(id);
  if (cached) return cached;
  const descriptor: SourceControlProviderDescriptor = {
    id,
    label: id,
    order: Number.MAX_SAFE_INTEGER,
    terminology: {
      changeRequest: 'pullRequest', changeRequestPrefix: '#', issuePrefix: '#',
      sharedNumberSpace: true, abbreviation: 'PR', promptNoun: 'pull request', ci: 'checks',
    },
    icon: { sprite: 'git-branch' },
    repository: { nestedNamespaces: false },
    instances: {
      format: 'origin', defaultInstance: null, multiple: false, allowLoopbackHttp: false,
      allowPort: false, reserved: [], placeholder: '',
    },
    auth: { methods: [], cliTransport: false },
    settings: { fields: [] },
    urls: { changeRequest: [], issue: [], discussion: [], commit: [], user: [] },
    features: {
      referenceSearch: false, referenceDetail: false, listStatuses: false, referencesAcross: false,
      startThread: false, reviewDrafts: false, reviewDraftFileComments: false, reviews: false, authorCanReview: false, projectUploads: false, absoluteProjectUploads: false, issueCloseReason: false,
      issueEdit: false, issueAssignees: false, issueCloseReasonWrite: false, changeRequestEdit: false,
      baseChange: false, updateBranch: false, rebase: false,
      changeRequestTemplates: [], changeRequestPatch: false, reviewModel: 'verdict', revisions: false,
      submitRequirements: false, createByPush: false, branchHeads: true, discussions: false, advancedSearch: false, commentEdit: false,
    },
  };
  unknownDescriptors.set(id, descriptor);
  return descriptor;
};
