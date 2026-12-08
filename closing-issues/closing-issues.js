'use strict';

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

async function run({ github, context, core }) {
  if (context.eventName !== 'pull_request' && context.eventName !== 'pull_request_target') {
    throw new Error('closing-issues runs on pull_request events only.');
  }
  const { owner, repo: name } = context.repo;
  const repo = `${owner}/${name}`;
  const number = context.payload.pull_request.number;
  const { data: pull } = await github.rest.pulls.get({ owner, repo: name, pull_number: number });
  const defaultBranch = context.payload.repository?.default_branch
    ?? (await github.rest.repos.get({ owner, repo: name })).data.default_branch;

  if (pull.base.ref !== defaultBranch) {
    await core.summary.addRaw(`Pull request #${number} targets \`${pull.base.ref}\`, not the default branch \`${defaultBranch}\`. No check.`, true).write();
    return;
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

  core.summary.addHeading('Closing issues', 2);
  if (rows.length > 1) core.summary.addTable(rows);
  else core.summary.addRaw('No pull request merged into the head branch closes an issue.', true);
  await core.summary.write();

  if (missing.length) {
    const lines = missing.map((reference) => `Closes ${reference}`).join('\n');
    throw new Error(`The body of pull request #${number} must name every issue closed by the steps. Add:\n${lines}`);
  }
}

module.exports = { closingReferences, mergedInto, run };
