'use strict';

const path = require('path');
const { closingReferences } = require(path.join(__dirname, '..', 'closing-issues', 'closing-issues.js'));
const { SafeError, createLogger } = require(path.join(__dirname, '..', 'logging', 'logging.js'));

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

const SET_STATUS = `mutation($project: ID!, $item: ID!, $field: ID!, $option: String!) {
  updateProjectV2ItemFieldValue(input: { projectId: $project, itemId: $item, fieldId: $field, value: { singleSelectOptionId: $option } }) {
    projectV2Item { id }
  }
}`;

const cell = (text) => String(text).replace(/\|/g, '\\|');

async function projectItems(github, reference, field) {
  const [slug, number] = reference.split('#');
  const [owner, name] = slug.split('/');
  const data = await github.graphql(ITEMS, { owner, name, number: Number(number), field });
  const issue = data.repository?.issue;
  if (!issue) throw new SafeError(`Issue ${reference} was not found.`);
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
  return [before, `moved to ${optionName}`, true];
}

function pullRequest(context) {
  const pull = context.payload.pull_request;
  if (!pull) throw new SafeError('move-to-review runs on pull_request events only.');
  return pull;
}

function ownReferences(context) {
  const pull = pullRequest(context);
  if (pull.draft) return [];
  const owner = context.repo.owner.toLowerCase();
  return closingReferences(pull.body, `${context.repo.owner}/${context.repo.repo}`)
    .filter((reference) => reference.split('/')[0] === owner);
}

function issueAttributes(reference) {
  const [slug, number] = reference.split('#');
  return { 'issue.repository.name': slug.split('/')[1], 'issue.number': Number(number) };
}

async function logged({ context, core, env }, operation) {
  const logger = createLogger({ core, context, action: 'move-to-review', env });
  try {
    return await operation(logger);
  } catch (error) {
    logger.error({
      event: 'move_to_review.failed', body: 'closing issues move failed', error,
      attributes: { 'vcs.change.id': context.payload.pull_request?.number },
    });
    throw error;
  } finally {
    logger.flush();
  }
}

function repositories({ context, core }, env = process.env) {
  return logged({ context, core, env }, async (logger) => {
    const pull = pullRequest(context);
    const names = new Set(ownReferences(context).map((reference) => reference.split('#')[0].split('/')[1]));
    core.setOutput('repositories', [...names].sort().join(','));
    if (names.size) return;
    const reason = pull.draft ? 'is a draft' : 'closes no issue of the organization';
    const text = `Pull request #${pull.number} ${reason}. No change.`;
    logger.info({
      event: 'move_to_review.skipped', body: 'closing issues move skipped', text,
      attributes: { 'vcs.change.id': pull.number, 'move_to_review.skipped.reason': pull.draft ? 'draft' : 'no_issue' },
    });
    await core.summary.addRaw(text, true).write();
  });
}

function run({ github, context, core }, env = process.env) {
  return logged({ context, core, env }, async (logger) => {
    const fieldName = env.STATUS_FIELD;
    const optionName = env.STATUS_OPTION;
    const change = pullRequest(context).number;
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
        logger.warn({
          event: 'issue.move.failed', body: 'closing issue not readable', text: `${reference}: ${error.message}`, error,
          attributes: { 'vcs.change.id': change, ...issueAttributes(reference) },
        });
        rows.push([cell(reference), '', '', 'not readable']);
        continue;
      }
      if (issue.state !== 'OPEN') {
        rows.push([cell(reference), '', '', 'closed, unchanged']);
        continue;
      }
      if (!issue.projectItems.nodes.length) {
        rows.push([cell(reference), '', '', 'in no project']);
        continue;
      }
      for (const item of issue.projectItems.nodes) {
        const [before, result, moved] = await moveItem(github, item, fieldName, optionName);
        rows.push([cell(reference), cell(item.project.title), cell(before), cell(result)]);
        if (!moved) continue;
        logger.info({
          event: 'issue.moved', body: 'closing issue moved', text: `${reference}: ${before} to ${optionName} in ${item.project.title}.`,
          attributes: {
            'vcs.change.id': change, ...issueAttributes(reference),
            'issue.project.title': item.project.title, 'issue.previous_status': before, 'issue.status': optionName,
          },
        });
      }
    }
    await core.summary.addTable(rows).write();
  });
}

module.exports = { repositories, run };
