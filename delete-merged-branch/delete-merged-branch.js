'use strict';

// release-please opens its pull request from this branch and deletes it itself.
const RELEASE_BRANCH_PREFIX = 'release-please--';

function keptBranches(value) {
  let branches;
  try {
    branches = JSON.parse(value ?? '');
  } catch {
    throw new Error('kept-branches is not a JSON array');
  }
  if (!Array.isArray(branches) || branches.some((branch) => typeof branch !== 'string' || branch.length === 0)) {
    throw new Error('kept-branches is not a JSON array of branch names');
  }
  return new Set(branches);
}

async function decide({ github, owner, repo, pull, kept }) {
  const branch = pull.head.ref;
  if (!pull.merged) {
    return { branch, deleted: false, reason: 'the pull request was closed without merging' };
  }
  if (pull.head.repo?.full_name !== `${owner}/${repo}`) {
    return { branch, deleted: false, reason: 'it belongs to another repository' };
  }
  if (kept.has(branch) || branch.startsWith(RELEASE_BRANCH_PREFIX)) {
    return { branch, deleted: false, reason: 'it outlives every merge' };
  }
  // Deleting a branch closes every open pull request based on it.
  const { data: children } = await github.rest.pulls.list({ owner, repo, state: 'open', base: branch, per_page: 1 });
  if (children.length > 0) {
    return { branch, deleted: false, reason: 'an open pull request builds on it' };
  }
  await github.rest.git.deleteRef({ owner, repo, ref: `heads/${branch}` });
  return { branch, deleted: true, reason: 'merged' };
}

async function run({ github, context, core }, env = process.env) {
  const kept = keptBranches(env.KEPT_BRANCHES);
  const { owner, repo } = context.repo;
  const pull = context.payload.pull_request;
  if (!pull) {
    throw new Error('The event carries no pull request');
  }
  const outcome = await decide({ github, owner, repo, pull, kept });
  const line = outcome.deleted ? `Deleted ${outcome.branch}.` : `Kept ${outcome.branch}: ${outcome.reason}.`;
  core.info(line);
  await core.summary.addRaw(line).addEOL().write();
  return outcome;
}

module.exports = { decide, keptBranches, run };
