'use strict';

const { execFile } = require('node:child_process');
const path = require('node:path');
const { setTimeout } = require('node:timers/promises');
const { promisify } = require('node:util');
const { SafeError, createLogger } = require(path.join(__dirname, '..', 'logging', 'logging.js'));

const execute = promisify(execFile);
const POLL_MS = 10_000;

function readOptions(env) {
  let checks;
  try {
    checks = JSON.parse(env.REQUIRED_CHECKS_JSON ?? '[]');
  } catch {
    throw new SafeError('required-checks must be a JSON array of nonempty check names.');
  }
  if (!Array.isArray(checks) || checks.some((name) => typeof name !== 'string' || !name.trim() || name !== name.trim())) {
    throw new SafeError('required-checks must be a JSON array of nonempty check names.');
  }
  if (new Set(checks).size !== checks.length) {
    throw new SafeError('required-checks must not repeat a check name.');
  }
  const start = env.START_TIMEOUT ?? '300';
  const required = env.REQUIRED_CHECKS_TIMEOUT ?? '1800';
  if (!/^\d{1,5}$/.test(start) || !/^\d{1,5}$/.test(required)) {
    throw new SafeError('Check timeouts must be integers between 0 and 99999 seconds.');
  }
  const mergeMethod = env.MERGE_METHOD ?? 'merge';
  if (!['merge', 'squash', 'rebase'].includes(mergeMethod)) {
    throw new SafeError('merge-method must be merge, squash or rebase.');
  }
  const pullRequest = env.PULL_REQUEST ?? '';
  if (!/^[1-9]\d*$/.test(pullRequest)) {
    throw new SafeError('pull-request-number must be a positive integer.');
  }
  return {
    repo: env.GH_REPO ?? '',
    pullRequest,
    mergeMethod,
    checksToken: env.CHECKS_TOKEN ?? '',
    mergeToken: env.MERGE_TOKEN ?? '',
    startTimeout: Number(start),
    requiredTimeout: Number(required),
    requiredChecks: checks,
  };
}

function namedResults(runs, names, head) {
  const latest = new Map();
  for (const run of runs) {
    if (run.head_sha !== head || run.app?.slug !== 'github-actions') continue;
    const previous = latest.get(run.name);
    if (!previous || previous.id < run.id) latest.set(run.name, run);
  }
  return names.map((name) => {
    const run = latest.get(name);
    if (!run) return { name, result: 'missing' };
    return { name, result: run.status === 'completed' ? (run.conclusion ?? 'unknown') : 'pending' };
  });
}

async function mergeRelease(options, gh, clock) {
  const { repo, pullRequest, mergeMethod, requiredChecks } = options;
  const read = (args) => gh(args, options.checksToken);
  const merge = (args) => gh(args, options.mergeToken);
  const readHead = async () => (await read(['pr', 'view', pullRequest, '--json', 'headRefOid', '--jq', '.headRefOid'])).trim();
  const watch = () => read(['pr', 'checks', pullRequest, '--watch', '--fail-fast', '--interval', '30']);
  const head = await readHead();
  if (!/^[0-9a-f]{40}$/.test(head)) throw new SafeError('GitHub returned an invalid release pull request head.');

  if (!requiredChecks.length) {
    const deadline = clock.now() + options.startTimeout * 1000;
    while (!(await read(['pr', 'checks', pullRequest, '--json', 'name', '--jq', '.[].name']).catch(() => '')).trim()) {
      if (clock.now() >= deadline) throw new SafeError(`No check started for pull request ${pullRequest}.`);
      await clock.sleep(POLL_MS);
    }
    await watch();
    await merge(['pr', 'merge', pullRequest, `--${mergeMethod}`, '--admin', '--match-head-commit', head]);
    return head;
  }

  const deadline = clock.now() + options.requiredTimeout * 1000;
  async function waitForRequiredChecks() {
    while (true) {
      if (await readHead() !== head) throw new SafeError(`Release pull request ${pullRequest} head changed from ${head}.`);
      const pages = JSON.parse(await read([
        'api', '--paginate', '--slurp', `repos/${repo}/commits/${head}/check-runs?filter=all&per_page=100`,
      ]));
      const checks = namedResults(pages.flatMap((page) => page.check_runs), requiredChecks, head);
      const failed = checks.filter(({ result }) => !['success', 'missing', 'pending'].includes(result));
      if (failed.length) throw new Error(`Required release checks failed on ${head}. ${JSON.stringify(failed)}`);
      if (checks.every(({ result }) => result === 'success')) return;
      if (clock.now() >= deadline) {
        throw new Error(`Timed out waiting for required release checks on ${head}. ${JSON.stringify(checks)}`);
      }
      await clock.sleep(POLL_MS);
    }
  }

  await waitForRequiredChecks();
  await watch();
  await waitForRequiredChecks();
  const response = JSON.parse(await merge([
    'api', '--method', 'PUT', `repos/${repo}/pulls/${pullRequest}/merge`,
    '-f', `sha=${head}`, '-f', `merge_method=${mergeMethod}`,
  ]));
  if (response.merged !== true) throw new Error(response.message ?? 'GitHub did not merge the release pull request');
  return head;
}

async function runMerge({ core, context }, env = process.env) {
  const logger = createLogger({ core, context, action: 'merge-release', env });
  const gh = async (args, token) => {
    const result = await execute('gh', args, {
      env: { ...env, GH_TOKEN: token },
      maxBuffer: 16 * 1024 * 1024,
    });
    return result.stdout;
  };
  const change = /^[1-9]\d*$/.test(env.PULL_REQUEST ?? '') ? Number(env.PULL_REQUEST) : undefined;
  try {
    const options = readOptions(env);
    const head = await mergeRelease(options, gh, { now: () => performance.now(), sleep: setTimeout });
    logger.info({
      event: 'release.merged',
      body: 'release pull request merged',
      text: `Merged release pull request #${options.pullRequest} at ${head}.`,
      attributes: {
        'vcs.change.id': change,
        'vcs.ref.head.revision': head,
        'release.merge.method': options.mergeMethod,
        'release.required_checks.count': options.requiredChecks.length,
      },
    });
  } catch (error) {
    logger.error({
      event: 'release.merge.failed', body: 'release pull request merge failed', error,
      attributes: { 'vcs.change.id': change },
    });
    throw error;
  } finally {
    logger.flush();
  }
}

module.exports = { readOptions, mergeRelease, runMerge };
