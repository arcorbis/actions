export const ORG = 'arcorbis';

// add: the number of the organization project that receives the new issues of the repository.
// null: no add. The built-in "Auto-add to project" workflow of the project does it.
// A repository outside this table is ignored.
export const REPOSITORIES = {
  '.github': { add: 3 },
  'action-runner-scaler': { add: 2 },
  actions: { add: 3 },
  'arcorbis-repos': { add: 3 },
  budget: { add: null },
  'claude-plugins': { add: 3 },
  'cloudflare-infra': { add: 2 },
  'doppler-infra': { add: 2 },
  'gcp-infra': { add: 2 },
  'homelab-infra': { add: null },
  'renovate-config': { add: 3 },
  'system-tests': { add: 3 },
};
