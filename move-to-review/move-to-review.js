'use strict';

const path = require('path');
const { closingReferences } = require(path.join(__dirname, '..', 'closing-issues', 'closing-issues.js'));

// REST has no route from an issue to its project items; GraphQL reads them in one call.
const ITEMS = `query($owner: String!, $name: String!, $number: Int!, $field: String!) {
  repository(owner: $owner, name: $name) {
    issue(number: $number) {
      state
      projectItems(first: 20) {
        nodes {
          id
          project {
            id
            title
            field(name: $field) {
              ... on ProjectV2SingleSelectField { id options { id name } }
            }
          }
          status: fieldValueByName(name: $field) {
            ... on ProjectV2ItemFieldSingleSelectValue { name }
          }
        }
      }
    }
  }
}`;

// The token reads the repositories of the closing issues only. A separate query keeps a parent that it cannot read
// from failing the move of the issue.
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

const cell = (text) => String(text).replace(/\|/g, '\\|');

function coordinates(reference) {
  const [slug, number] = reference.split('#');
  const [owner, name] = slug.split('/');
  return { owner, name, number: Number(number) };
}

async function parentOf(github, reference) {
  const data = await github.graphql(PARENT, coordinates(reference));
  const parent = data.repository?.issue?.parent;
  return parent ? `${parent.repository.nameWithOwner}#${parent.number}` : null;
}

async function projectItems(github, reference, field) {
  const data = await github.graphql(ITEMS, { ...coordinates(reference), field });
  const issue = data.repository?.issue;
  if (!issue) throw new Error(`Issue ${reference} was not found.`);
  return issue;
}

async function moveItem(github, item, fieldName, optionName) {
  const before = item.status?.name ?? 'none';
  if (!item.project.field) return [before, `no field ${fieldName}`];
  const option = item.project.field.options.find((candidate) => candidate.name === optionName);
  if (!option) return [before, `no option ${optionName}`];
  if (before === optionName) return [before, 'unchanged'];
  await github.graphql(SET_STATUS, {
    project: item.project.id, item: item.id, field: item.project.field.id, option: option.id,
  });
  return [before, `moved to ${optionName}`];
}

const NOT_STARTED = ['none', 'Backlog', 'Todo'];

// A milestone and its epic start with their first step. A parent that is further along, or blocked, keeps its status.
async function startParents(github, child, fieldName, optionName, seen) {
  const rows = [];
  let reference = await parentOf(github, child);
  while (reference && !seen.has(reference)) {
    seen.add(reference);
    const issue = await projectItems(github, reference, fieldName);
    if (issue.state === 'OPEN') {
      for (const item of issue.projectItems.nodes) {
        const before = item.status?.name ?? 'none';
        const result = NOT_STARTED.includes(before)
          ? (await moveItem(github, item, fieldName, optionName))[1]
          : 'unchanged';
        rows.push([cell(reference), cell(item.project.title), cell(before), cell(result)]);
      }
    }
    reference = await parentOf(github, reference);
  }
  return rows;
}

function pullRequest(context) {
  const pull = context.payload.pull_request;
  if (!pull) throw new Error('move-to-review runs on pull_request events only.');
  return pull;
}

function ownReferences(context) {
  const pull = pullRequest(context);
  if (pull.draft) return [];
  const owner = context.repo.owner.toLowerCase();
  return closingReferences(pull.body, `${context.repo.owner}/${context.repo.repo}`)
    .filter((reference) => reference.split('/')[0] === owner);
}

async function repositories({ context, core }) {
  const pull = pullRequest(context);
  const names = new Set(ownReferences(context).map((reference) => reference.split('#')[0].split('/')[1]));
  core.setOutput('repositories', [...names].sort().join(','));
  if (names.size) return;
  const reason = pull.draft ? 'is a draft' : 'closes no issue of the organization';
  await core.summary.addRaw(`Pull request #${pull.number} ${reason}. No change.`, true).write();
}

async function run({ github, context, core }) {
  const fieldName = process.env.STATUS_FIELD;
  const optionName = process.env.STATUS_OPTION;
  const parentOptionName = process.env.PARENT_STATUS_OPTION;
  const seen = new Set();
  const references = ownReferences(context);
  core.summary.addHeading('Closing issues moved to review', 2);

  const rows = [[
    { data: 'Issue', header: true }, { data: 'Project', header: true },
    { data: 'Status before', header: true }, { data: 'Result', header: true },
  ]];
  for (const reference of references) {
    let issue;
    try {
      issue = await projectItems(github, reference, fieldName);
    } catch (error) {
      core.warning(`${reference}: ${error.message}`);
      rows.push([cell(reference), '', '', 'not readable']);
      continue;
    }
    if (issue.state !== 'OPEN') {
      rows.push([cell(reference), '', '', 'closed, unchanged']);
      continue;
    }
    if (!issue.projectItems.nodes.length) rows.push([cell(reference), '', '', 'in no project']);
    for (const item of issue.projectItems.nodes) {
      const [before, result] = await moveItem(github, item, fieldName, optionName);
      rows.push([cell(reference), cell(item.project.title), cell(before), cell(result)]);
    }
    try {
      rows.push(...await startParents(github, reference, fieldName, parentOptionName, seen));
    } catch (error) {
      core.warning(`Parents of ${reference}: ${error.message}`);
    }
  }
  await core.summary.addTable(rows).write();
}

module.exports = { repositories, run };
