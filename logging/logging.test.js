'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');
const { SafeError, createLogger, errorAttributes, stacktrace } = require(path.join(__dirname, 'logging.js'));

const TOKEN = `ghp_${'a1B2c3D4e5'.repeat(4)}`;
const FIXED_DATE = new Date('2026-12-15T04:20:00.123Z');

function fakeCore() {
  const calls = [];
  const record = (method) => (...args) => calls.push({ method, args });
  return {
    calls,
    info: record('info'),
    warning: record('warning'),
    error: record('error'),
    debug: record('debug'),
    startGroup: record('startGroup'),
    endGroup: record('endGroup'),
  };
}

const context = { repo: { owner: 'arcorbis', repo: 'budget' }, workflow: 'Release', runId: 4242, job: 'merge' };

function setUp(env = { ACTION_REF: 'merge-back-v1.5.0' }, now = () => FIXED_DATE) {
  const core = fakeCore();
  const logger = createLogger({ core, context, action: 'merge-back', env, now });
  return { core, logger };
}

function jsonLines(core) {
  const start = core.calls.findIndex((call) => call.method === 'startGroup');
  const end = core.calls.findIndex((call) => call.method === 'endGroup');
  if (start < 0) return [];
  return core.calls.slice(start + 1, end).map((call) => JSON.parse(call.args[0]));
}

function output(core) {
  return core.calls.map((call) => call.args.map((argument) => JSON.stringify(argument)).join(' ')).join('\n');
}

function errorWithStack(error, stack) {
  Object.defineProperty(error, 'stack', { value: stack });
  return error;
}

class RequestError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

test('a line holds the fields of the data model', () => {
  const { core, logger } = setUp();
  logger.info({
    event: 'merge_back.merged', body: 'release branch merged back', text: 'Merged main into develop.',
    attributes: { 'vcs.ref.head.name': 'main', 'merge_back.attempt.count': 1 },
  });
  logger.flush();
  const [line] = jsonLines(core);
  const { 'service.instance.id': instance, ...resource } = line.resource;
  assert.match(instance, /^[0-9a-f]{32}$/);
  assert.deepEqual(resource, {
    'service.namespace': 'arcorbis-actions',
    'service.name': 'merge-back',
    'service.version': 'merge-back-v1.5.0',
    'deployment.environment.name': 'ci',
    'process.pid': process.pid,
  });
  assert.deepEqual({ ...line, resource: undefined }, {
    timestamp: '2026-12-15T04:20:00.123000000Z',
    severity_text: 'INFO',
    severity_number: 9,
    body: 'release branch merged back',
    event_name: 'merge_back.merged',
    resource: undefined,
    attributes: {
      'vcs.repository.name': 'budget',
      'cicd.pipeline.name': 'Release',
      'cicd.pipeline.run.id': 4242,
      'cicd.pipeline.task.name': 'merge',
      'vcs.ref.head.name': 'main',
      'merge_back.attempt.count': 1,
    },
  });
});

test('each level has its severity number', () => {
  const { core, logger } = setUp();
  for (const level of ['debug', 'info', 'warn', 'error']) logger[level]({ event: 'a.b', body: 'b' });
  logger.flush();
  assert.deepEqual(
    jsonLines(core).map((line) => [line.severity_text, line.severity_number]),
    [['DEBUG', 5], ['INFO', 9], ['WARN', 13], ['ERROR', 17]],
  );
});

test('the timestamp is UTC with nine fractional digits', () => {
  const { core, logger } = setUp({}, () => new Date());
  logger.info({ event: 'a.b', body: 'b' });
  logger.flush();
  assert.match(jsonLines(core)[0].timestamp, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{9}Z$/);
});

test('an empty value is left out', () => {
  const core = fakeCore();
  const logger = createLogger({ core, action: 'release', env: { GITHUB_REPOSITORY: '', GITHUB_RUN_ID: '' } });
  logger.info({ event: 'a.b', body: 'b', attributes: { 'x.empty': '', 'x.null': null, 'x.undefined': undefined, 'x.zero': 0, 'x.false': false } });
  logger.flush();
  const [line] = jsonLines(core);
  assert.deepEqual(line.attributes, { 'x.zero': 0, 'x.false': false });
  assert.equal('service.version' in line.resource, false);
});

test('the lines are written in one folded group by flush', () => {
  const { core, logger } = setUp();
  logger.info({ event: 'a.b', body: 'b', text: 'First.' });
  logger.warn({ event: 'a.c', body: 'c', text: 'Second.' });
  assert.deepEqual(core.calls.map((call) => call.method), ['info', 'warning']);
  logger.flush();
  logger.flush();
  const methods = core.calls.map((call) => call.method);
  assert.deepEqual(methods, ['info', 'warning', 'startGroup', 'info', 'info', 'endGroup']);
  assert.deepEqual(core.calls[2].args, ['Log lines']);
  assert.equal(jsonLines(core).length, 2);
});

test('flush writes nothing when no event was recorded', () => {
  const { core, logger } = setUp();
  logger.flush();
  assert.deepEqual(core.calls, []);
});

test('the human text goes to the core method of its level', () => {
  const { core, logger } = setUp();
  logger.debug({ event: 'a.debug', body: 'b', text: 'Debug text.' });
  logger.info({ event: 'a.info', body: 'b', text: 'Info text.' });
  logger.warn({ event: 'a.warn', body: 'b', text: 'Warn text.', title: 'Semgrep' });
  logger.error({ event: 'a.error', body: 'b', text: 'Error text.' });
  logger.error({ event: 'a.silent', body: 'b' });
  assert.deepEqual(core.calls, [
    { method: 'debug', args: ['Debug text.'] },
    { method: 'info', args: ['Info text.'] },
    { method: 'warning', args: ['Warn text.', { title: 'Semgrep' }] },
    { method: 'error', args: ['Error text.', undefined] },
  ]);
});

test('a token, a credential and a home path never reach a line', () => {
  const { core, logger } = setUp();
  const error = errorWithStack(
    new Error(`request failed with ${TOKEN}`),
    `Error: request failed with ${TOKEN}\n    at request (/home/runner/work/budget/budget/script.js:3:9)`,
  );
  logger.error({
    event: 'a.failed', body: 'failed', error,
    attributes: {
      'x.token': TOKEN,
      'x.header': `Bearer ${TOKEN.slice(4)}`,
      'x.url': 'https://x-access-token:abc@192.0.2.1/arcorbis/budget.git',
      'x.mail': 'someone@example.com',
      'x.path': '/home/runner/work/budget',
      'x.kept': 'feat/log-lines',
    },
  });
  logger.flush();
  const text = output(core);
  assert.doesNotMatch(text, /ghp_|a1B2c3D4e5/);
  assert.doesNotMatch(text, /\/home\//);
  assert.doesNotMatch(text, /x-access-token|example\.com|Bearer/);
  const [line] = jsonLines(core);
  assert.equal(line.attributes['x.kept'], 'feat/log-lines');
  assert.match(line.attributes['exception.stacktrace'], /at request \(script\.js:3:9\)/);
});

test('an Octokit error keeps its status and loses its message', () => {
  const error = new RequestError(`Not Found - https://api.github.com/repos/a/b?token=${TOKEN}`, 404);
  const attributes = errorAttributes(error);
  assert.equal(attributes['error.type'], 'RequestError');
  assert.equal(attributes['exception.type'], 'RequestError');
  assert.equal(attributes['http.response.status_code'], 404);
  assert.equal('exception.message' in attributes, false);
  assert.match(attributes['exception.stacktrace'], /^RequestError\n {4}at /);
  assert.doesNotMatch(attributes['exception.stacktrace'], /Not Found|ghp_/);
});

test('a message spread over lines never enters the trace', () => {
  const error = new Error(`first line\n    at fake (${TOKEN})`);
  assert.doesNotMatch(stacktrace(error), /ghp_|fake/);
});

test('a safe error keeps its message', () => {
  const attributes = errorAttributes(new SafeError('merge-method must be merge, squash or rebase.'));
  assert.equal(attributes['exception.message'], 'merge-method must be merge, squash or rebase.');
  assert.match(attributes['exception.stacktrace'], /^SafeError: merge-method must be merge, squash or rebase\.\n/);
});

test('the trace follows the cause chain without the messages of unlisted types', () => {
  const inner = new TypeError(`inner detail ${TOKEN}`);
  const middle = new RequestError('middle detail', 502);
  middle.cause = inner;
  const outer = new SafeError('Release pull request 7 head changed.', { cause: middle });
  const trace = stacktrace(outer);
  const headers = trace.split('\n').filter((line) => !line.startsWith('    '));
  assert.deepEqual(headers, [
    'SafeError: Release pull request 7 head changed.',
    'Caused by: RequestError',
    'Caused by: TypeError',
  ]);
  assert.doesNotMatch(trace, /detail|ghp_/);
  assert.equal(trace.split('\n').filter((line) => line.startsWith('    at ')).length > 3, true);
});

test('a cause cycle ends the chain', () => {
  const first = new Error('first');
  const second = new Error('second', { cause: first });
  first.cause = second;
  assert.equal(stacktrace(first).split('\n').filter((line) => line.startsWith('Caused by')).length, 1);
});

test('paths are made relative to the actions checkout or reduced', () => {
  const root = path.resolve(__dirname, '..');
  const error = errorWithStack(new Error('x'), [
    'Error: x',
    `    at run (${path.join(root, 'merge-back', 'merge-back.js')}:10:5)`,
    '    at eval (eval at callAsyncFunction (/home/runner/work/_actions/actions/github-script/v9.0.0/dist/index.js:1:2), <anonymous>:3:1)',
    '    at file:///Users/someone/project/tool.mjs:4:2',
    '    at /root/cache/thing.js:5:6',
    '    at process.processTicksAndRejections (node:internal/process/task_queues:105:5)',
  ].join('\n'));
  assert.deepEqual(stacktrace(error).split('\n'), [
    'Error',
    '    at run (merge-back/merge-back.js:10:5)',
    '    at eval (eval at callAsyncFunction (actions/github-script/v9.0.0/dist/index.js:1:2), <anonymous>:3:1)',
    '    at tool.mjs:4:2',
    '    at thing.js:5:6',
    '    at process.processTicksAndRejections (node:internal/process/task_queues:105:5)',
  ]);
});

test('a trace over 256 KiB loses its middle frames', () => {
  const frames = Array.from({ length: 20_000 }, (_, index) => `    at frame${index} (node:internal/frame:${index}:1)`);
  const error = errorWithStack(new Error('x'), ['Error: x', ...frames].join('\n'));
  const trace = stacktrace(error);
  assert.ok(Buffer.byteLength(trace) <= 256 * 1024);
  assert.ok(Buffer.byteLength(trace) > 128 * 1024);
  const lines = trace.split('\n');
  assert.equal(lines[1], '    at frame0 (node:internal/frame:0:1)');
  assert.equal(lines.at(-1), '    at frame19999 (node:internal/frame:19999:1)');
  const omitted = lines.find((line) => line.includes('omitted'));
  const kept = lines.filter((line) => line.startsWith('    at ')).length;
  assert.equal(omitted, `    [… ${20_000 - kept} frames omitted …]`);
});

test('a trace under the limit is kept whole', () => {
  const frames = Array.from({ length: 50 }, (_, index) => `    at frame${index} (node:internal/frame:${index}:1)`);
  const error = errorWithStack(new Error('x'), ['Error: x', ...frames].join('\n'));
  assert.equal(stacktrace(error), ['Error', ...frames].join('\n'));
});

test('a warning carries the code location of its caller', () => {
  const { core, logger } = setUp();
  logger.info({ event: 'a.info', body: 'b' });
  logger.warn({ event: 'a.warn', body: 'b' });
  logger.flush();
  const [info, warn] = jsonLines(core);
  assert.equal('code.file.path' in info.attributes, false);
  assert.equal(warn.attributes['code.file.path'], 'logging/logging.test.js');
  assert.equal(Number.isInteger(warn.attributes['code.line.number']), true);
  assert.equal(typeof warn.attributes['code.function.name'], 'string');
});

test('an invalid attribute key or value is refused', () => {
  const { logger } = setUp();
  assert.throws(() => logger.info({ event: 'a.b', body: 'b', attributes: { 'Not A Key': 1 } }), TypeError);
  assert.throws(() => logger.info({ event: 'a.b', body: 'b', attributes: { 'a.object': { nested: 1 } } }), TypeError);
  assert.throws(() => logger.info({ event: 'a.b', body: '' }), TypeError);
});
