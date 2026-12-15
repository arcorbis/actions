'use strict';

const path = require('node:path');
const { SafeError, createLogger } = require(path.join(__dirname, '..', 'logging', 'logging.js'));

const KEYWORD = /(?<![\w-])(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)[ \t]*:?[ \t]+(?:([\w.-]+\/[\w.-]+))?#(\d+)(?!\w)/gi;

function stripFences(body) {
  const kept = [];
  let fence = null;
  for (const line of String(body ?? '').split(/\r?\n/)) {
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (mark && mark[1][0] === fence[0] && mark[1].length >= fence.length && /^\s*$/.test(line.slice(mark[0].length))) fence = null;
    } else if (mark) {
      fence = mark[1];
    } else {
      kept.push(line);
    }
  }
  return kept.join('\n');
}

function closingReferences(body, repo) {
  const found = new Set();
  for (const match of stripFences(body).matchAll(KEYWORD)) {
    found.add(`${(match[1] ?? repo).toLowerCase()}#${match[2]}`);
  }
  return [...found].sort();
}

async function mergedInto(github, repo, branch, defaultBranch) {
  const [owner, name] = repo.split('/');
  const visited = new Set([branch, defaultBranch].filter(Boolean));
  const queue = [branch];
  const found = [];
  while (queue.length) {
    const base = queue.shift();
    const pulls = await github.paginate(github.rest.pulls.list, {
      owner, repo: name, state: 'closed', base, per_page: 100,
    });
    for (const pull of pulls) {
      if (!pull.merged_at) continue;
      found.push(pull);
      const head = pull.head.ref;
      if (pull.head.repo?.full_name?.toLowerCase() === repo.toLowerCase() && !visited.has(head)) {
        visited.add(head);
        queue.push(head);
      }
    }
  }
  return found;
}

async function issueState(github, reference) {
  const [slug, number] = reference.split('#');
  const [owner, name] = slug.split('/');
  try {
    const { data } = await github.rest.issues.get({ owner, repo: name, issue_number: Number(number) });
    return data.state;
  } catch {
    return 'unknown';
  }
}

const cell = (text) => String(text).replace(/\|/g, '\\|');

async function check({ github, context, core, logger }) {
  if (context.eventName !== 'pull_request' && context.eventName !== 'pull_request_target') {
    throw new SafeError('closing-issues runs on pull_request events only.');
  }
  const { owner, repo: name } = context.repo;
  const repo = `${owner}/${name}`;
  const number = context.payload.pull_request.number;
  const { data: pull } = await github.rest.pulls.get({ owner, repo: name, pull_number: number });
  const defaultBranch = context.payload.repository?.default_branch
    ?? (await github.rest.repos.get({ owner, repo: name })).data.default_branch;
  const attributes = {
    'vcs.change.id': number, 'vcs.ref.head.name': pull.head.ref, 'vcs.ref.base.name': pull.base.ref,
  };

  if (pull.base.ref !== defaultBranch) {
    const text = `Pull request #${number} targets \`${pull.base.ref}\`, not the default branch \`${defaultBranch}\`. No check.`;
    logger.info({
      event: 'closing_issues.checked', body: 'closing issues checked', text,
      attributes: { ...attributes, 'closing_issues.result': 'other_base' },
    });
    await core.summary.addRaw(text, true).write();
    return { number, missing: [] };
  }

  const declared = new Set(closingReferences(pull.body, repo));
  const closers = new Map();
  for (const merged of await mergedInto(github, repo, pull.head.ref, defaultBranch)) {
    for (const reference of closingReferences(merged.body, repo)) {
      if (!closers.has(reference)) closers.set(reference, []);
      closers.get(reference).push(merged.number);
    }
  }

  const rows = [[{ data: 'Issue', header: true }, { data: 'Closed by', header: true }, { data: 'Named in this pull request', header: true }]];
  const missing = [];
  for (const reference of [...closers.keys()].sort()) {
    const state = await issueState(github, reference);
    const named = declared.has(reference);
    const closedBy = closers.get(reference).map((n) => `#${n}`).join(', ');
    let status = named ? 'yes' : 'no';
    if (!named && state === 'closed') status = 'no, already closed';
    else if (!named) missing.push(reference);
    rows.push([cell(reference), cell(closedBy), status]);
  }

  logger.info({
    event: 'closing_issues.checked',
    body: 'closing issues checked',
    text: missing.length
      ? `Pull request #${number} misses ${missing.length} of ${closers.size} issues that its steps close.`
      : `Pull request #${number} names every open issue that its steps close.`,
    attributes: {
      ...attributes,
      'closing_issues.result': missing.length ? 'missing' : 'complete',
      'closing_issues.count': closers.size,
      'closing_issues.missing.count': missing.length,
    },
  });
  core.summary.addHeading('Closing issues', 2);
  if (rows.length > 1) core.summary.addTable(rows);
  else core.summary.addRaw('No pull request merged into the head branch closes an issue.', true);
  await core.summary.write();
  return { number, missing };
}

async function run({ github, context, core }, env = process.env) {
  const logger = createLogger({ core, context, action: 'closing-issues', env });
  let outcome;
  try {
    outcome = await check({ github, context, core, logger });
  } catch (error) {
    logger.error({
      event: 'closing_issues.check.failed', body: 'closing issue check failed', error,
      attributes: { 'vcs.change.id': context.payload.pull_request?.number },
    });
    throw error;
  } finally {
    logger.flush();
  }
  const { number, missing } = outcome;
  if (missing.length) {
    const lines = missing.map((reference) => `Closes ${reference}`).join('\n');
    throw new Error(`The body of pull request #${number} must name every issue closed by the steps. Add:\n${lines}`);
  }
}

module.exports = { closingReferences, mergedInto, run };
