'use strict';

const path = require('node:path');
const { SafeError, createLogger } = require(path.join(__dirname, '..', 'logging', 'logging.js'));

// release-please opens its pull request from this branch and deletes it itself.
const RELEASE_BRANCH_PREFIX = 'release-please--';

function keptBranches(value) {
  let branches;
  try {
    branches = JSON.parse(value ?? '');
  } catch {
    throw new SafeError('kept-branches is not a JSON array');
  }
  if (!Array.isArray(branches) || branches.some((branch) => typeof branch !== 'string' || branch.length === 0)) {
    throw new SafeError('kept-branches is not a JSON array of branch names');
  }
  return new Set(branches);
}

async function decide({ github, owner, repo, pull, kept }) {
  const branch = pull.head.ref;
  if (!pull.merged) {
    return { branch, deleted: false, reason: 'the pull request was closed without merging', code: 'not_merged' };
  }
  if (pull.head.repo?.full_name !== `${owner}/${repo}`) {
    return { branch, deleted: false, reason: 'it belongs to another repository', code: 'other_repository' };
  }
  if (kept.has(branch) || branch.startsWith(RELEASE_BRANCH_PREFIX)) {
    return { branch, deleted: false, reason: 'it outlives every merge', code: 'kept' };
  }
  // Deleting a branch closes every open pull request based on it.
  const { data: children } = await github.rest.pulls.list({ owner, repo, state: 'open', base: branch, per_page: 1 });
  if (children.length > 0) {
    return { branch, deleted: false, reason: 'an open pull request builds on it', code: 'stacked' };
  }
  await github.rest.git.deleteRef({ owner, repo, ref: `heads/${branch}` });
  return { branch, deleted: true, reason: 'merged' };
}

async function run({ github, context, core }, env = process.env) {
  const logger = createLogger({ core, context, action: 'delete-merged-branch', env });
  const pull = context.payload.pull_request;
  try {
    const kept = keptBranches(env.KEPT_BRANCHES);
    const { owner, repo } = context.repo;
    if (!pull) {
      throw new SafeError('The event carries no pull request');
    }
    const outcome = await decide({ github, owner, repo, pull, kept });
    const line = outcome.deleted ? `Deleted ${outcome.branch}.` : `Kept ${outcome.branch}: ${outcome.reason}.`;
    const attributes = { 'vcs.change.id': pull.number, 'vcs.ref.head.name': outcome.branch };
    if (outcome.deleted) {
      logger.info({ event: 'branch.deleted', body: 'merged branch deleted', text: line, attributes });
    } else {
      logger.info({
        event: 'branch.kept', body: 'merged branch kept', text: line,
        attributes: { ...attributes, 'branch.kept.reason': outcome.code },
      });
    }
    await core.summary.addRaw(line).addEOL().write();
    return outcome;
  } catch (error) {
    logger.error({
      event: 'branch.delete.failed', body: 'merged branch deletion failed', error,
      attributes: { 'vcs.change.id': pull?.number, 'vcs.ref.head.name': pull?.head?.ref },
    });
    throw error;
  } finally {
    logger.flush();
  }
}

module.exports = { decide, keptBranches, run };
