// The rules of move-to-review/move-to-review.js, without the Actions runtime.
import closing from '../../closing-issues/closing-issues.js';
import { connect } from './github.mjs';
import { ORG } from './table.mjs';

const STATUS_FIELD = 'Status';
const IN_REVIEW = 'In review';
const STARTED = 'In progress';
const NOT_STARTED = ['none', 'Backlog', 'Todo'];

const ITEMS = `query($owner: String!, $name: String!, $number: Int!, $field: String!) {
  repository(owner: $owner, name: $name) {
    issue(number: $number) {
      state
      projectItems(first: 20) {
        nodes {
          id
          project {
            id
            number
            field(name: $field) {
              ... on ProjectV2SingleSelectField { id options { id name } }
            }
          }
          status: fieldValueByName(name: $field) {
            ... on ProjectV2ItemFieldSingleSelectValue { name updatedAt }
          }
        }
      }
    }
  }
}`;

// A separate query keeps a parent that the token cannot read from failing the move of the issue.
const PARENT = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    issue(number: $number) { parent { number repository { nameWithOwner } } }
  }
}`;

const SET_STATUS = `mutation($project: ID!, $item: ID!, $field: ID!, $option: String!) {
  updateProjectV2ItemFieldValue(input: { projectId: $project, itemId: $item, fieldId: $field, value: { singleSelectOptionId: $option } }) {
    projectV2Item { id }
  }
}`;

function coordinates(reference) {
  const [slug, number] = reference.split('#');
  const [owner, name] = slug.split('/');
  return { owner, name, number: Number(number) };
}

async function issueWithItems(graphql, reference) {
  const data = await graphql(ITEMS, { ...coordinates(reference), field: STATUS_FIELD });
  const issue = data.repository?.issue;
  if (!issue) throw new Error('not found');
  return issue;
}

async function parentOf(graphql, reference) {
  const data = await graphql(PARENT, coordinates(reference));
  const parent = data.repository?.issue?.parent;
  return parent ? `${parent.repository.nameWithOwner}#${parent.number}` : null;
}

// setBefore, for the daily run only: a status set after that time is a later decision, and it stays.
async function moveItem(graphql, reference, item, optionName, setBefore) {
  const option = item.project.field?.options.find((candidate) => candidate.name === optionName);
  if (!option) {
    console.warn(`${reference}: project ${item.project.number} has no ${STATUS_FIELD} option ${optionName}`);
    return;
  }
  if (item.status?.name === optionName) return;
  if (setBefore && Date.parse(item.status?.updatedAt) > setBefore) return;
  await graphql(SET_STATUS, {
    project: item.project.id, item: item.id, field: item.project.field.id, option: option.id,
  });
  console.log(`${reference}: project ${item.project.number}, moved to ${optionName}`);
}

// A milestone and its epic start with their first step. A parent that is further along keeps its status.
async function startParents(graphql, child, seen, setBefore) {
  let reference = await parentOf(graphql, child);
  while (reference && !seen.has(reference)) {
    seen.add(reference);
    const issue = await issueWithItems(graphql, reference);
    const waiting = issue.projectItems.nodes.filter((item) => NOT_STARTED.includes(item.status?.name ?? 'none'));
    if (issue.state === 'OPEN') {
      for (const item of waiting) await moveItem(graphql, reference, item, STARTED, setBefore);
    }
    reference = await parentOf(graphql, reference);
  }
}

async function moveIssue(graphql, reference, seen, setBefore) {
  let issue;
  try {
    issue = await issueWithItems(graphql, reference);
  } catch (error) {
    console.warn(`${reference}: not readable: ${error.message}`);
    return;
  }
  if (issue.state !== 'OPEN') return;
  for (const item of issue.projectItems.nodes) await moveItem(graphql, reference, item, IN_REVIEW, setBefore);
  try {
    await startParents(graphql, reference, seen, setBefore);
  } catch (error) {
    console.warn(`${reference}: parents: ${error.message}`);
  }
}

function ownReferences(body, repository) {
  return closing.closingReferences(body, `${ORG}/${repository}`)
    .filter((reference) => reference.split('/')[0] === ORG);
}

const repositoryOf = (reference) => coordinates(reference).name;

export async function moveToReview(env, repository, body, { setBefore, connections = new Map() } = {}) {
  const references = ownReferences(body, repository);
  if (!references.length) return;
  const names = [...new Set(references.map(repositoryOf))].sort();
  const key = names.join(',');
  if (!connections.has(key)) connections.set(key, await connect(env, names));
  const graphql = connections.get(key);
  const seen = new Set();
  for (const reference of references) await moveIssue(graphql, reference, seen, setBefore);
}
