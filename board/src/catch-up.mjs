// The daily run. It redoes what a lost event would have done, for the open issues and pull requests.
import { addToProject } from './add-to-project.mjs';
import { connect } from './github.mjs';
import { moveToReview } from './move-to-review.mjs';
import { ORG, REPOSITORIES } from './table.mjs';

// The built-in "Pull request linked to issue" workflow sets a status a few seconds after the pull request opens.
const GRACE_MS = 2 * 60 * 1000;

const OPEN = `query($owner: String!, $name: String!, $issues: String, $pullRequests: String) {
  repository(owner: $owner, name: $name) {
    issues(states: OPEN, first: 100, after: $issues) {
      pageInfo { hasNextPage endCursor }
      nodes { node_id: id number projectItems(first: 20) { nodes { project { number } } } }
    }
    pullRequests(states: OPEN, first: 100, after: $pullRequests) {
      pageInfo { hasNextPage endCursor }
      nodes { number body isDraft isCrossRepository createdAt }
    }
  }
}`;

async function openWork(graphql, name) {
  const work = { issues: [], pullRequests: [] };
  const after = {};
  let more = true;
  while (more) {
    const { repository } = await graphql(OPEN, { owner: ORG, name, ...after });
    more = false;
    for (const key of Object.keys(work)) {
      const { nodes, pageInfo } = repository[key];
      work[key].push(...nodes);
      after[key] = pageInfo.endCursor ?? after[key];
      more ||= pageInfo.hasNextPage;
    }
  }
  return work;
}

const isOnBoard = (issue, number) => issue.projectItems.nodes.some((item) => item.project.number === number);

// One failure does not stop the other issues and pull requests.
async function attempt(label, failed, task) {
  try {
    await task();
  } catch (error) {
    console.error(`${label}: catch-up failed: ${error.message}`);
    failed.push(label);
  }
}

async function catchUpRepository(env, graphql, name, connections, failed) {
  const { issues, pullRequests } = await openWork(graphql, name);
  const { add } = REPOSITORIES[name];
  if (add) {
    for (const issue of issues.filter((candidate) => !isOnBoard(candidate, add))) {
      await attempt(`${name}#${issue.number}`, failed, () => addToProject(graphql, name, issue));
    }
  }
  for (const pull of pullRequests.filter((candidate) => !candidate.isDraft && !candidate.isCrossRepository)) {
    const setBefore = Date.parse(pull.createdAt) + GRACE_MS;
    await attempt(`${name}#${pull.number}`, failed, () => moveToReview(env, name, pull.body, { setBefore, connections }));
  }
}

export async function catchUp(env) {
  const graphql = await connect(env, Object.keys(REPOSITORIES), { pull_requests: 'read' });
  const connections = new Map();
  const failed = [];
  for (const name of Object.keys(REPOSITORIES)) {
    await attempt(name, failed, () => catchUpRepository(env, graphql, name, connections, failed));
  }
  if (failed.length) throw new Error(`Catch-up failed for ${failed.join(', ')}.`);
}
