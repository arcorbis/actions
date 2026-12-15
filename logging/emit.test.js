'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { test } = require('node:test');
const { escapeData, main, parseArguments } = require(path.join(__dirname, 'emit.js'));

const EMIT = path.join(__dirname, 'emit.js');
const TOKEN = `ghp_${'a1B2c3D4e5'.repeat(4)}`;
const ENV = {
  GITHUB_REPOSITORY: 'arcorbis/budget',
  GITHUB_WORKFLOW: 'Release',
  GITHUB_RUN_ID: '4242',
  GITHUB_JOB: 'merge-back',
  ACTION_REF: 'merge-back-v1.5.0',
};
const BASE = ['--action', 'merge-back', '--event', 'merge_back.merged', '--body', 'release branch merged back'];

function capture(argv, env = ENV) {
  const lines = [];
  const errors = [];
  const code = main(argv, env, (line) => lines.push(line), (line) => errors.push(line));
  return { code, lines, errors };
}

function jsonLine(lines) {
  assert.equal(lines.at(-3), '::group::Log lines');
  assert.equal(lines.at(-1), '::endgroup::');
  return JSON.parse(lines.at(-2));
}

test('an integer flag gives a number and a pair gives a string', () => {
  const parsed = parseArguments([...BASE, '--level', 'INFO', '--int', 'merge_back.attempt.count=2', 'vcs.ref.head.name=feat/a=b']);
  assert.deepEqual(parsed.attributes, { 'merge_back.attempt.count': 2, 'vcs.ref.head.name': 'feat/a=b' });
});

test('an argument that does not fit is refused with the usage', () => {
  for (const argv of [
    [...BASE, '--level', 'INFO', '--int', 'merge_back.attempt.count=two'],
    [...BASE, '--level', 'NOTICE'],
    [...BASE, '--level', 'INFO', '--verbose'],
    [...BASE, '--level', 'INFO', '=value'],
    [...BASE, '--level', 'INFO', 'novalue'],
    ['--level', 'INFO', '--event', 'a.b', '--body', 'b'],
    [...BASE, '--level'],
  ]) {
    const { code, lines, errors } = capture(argv);
    assert.equal(code, 2, argv.join(' '));
    assert.deepEqual(lines, []);
    assert.match(errors.join('\n'), /Usage: emit\.js/);
  }
});

test('an info event writes a plain line, then the JSON line in a folded group', () => {
  const { code, lines } = capture([
    ...BASE, '--level', 'INFO', '--text', 'Merged main into develop.',
    '--int', 'merge_back.attempt.count=1', 'vcs.ref.head.name=main', 'vcs.ref.base.name=develop', '--int', 'x.empty=',
  ]);
  assert.equal(code, 0);
  assert.equal(lines.length, 4);
  assert.equal(lines[0], 'Merged main into develop.');
  const line = jsonLine(lines);
  assert.equal(line.severity_text, 'INFO');
  assert.equal(line.severity_number, 9);
  assert.equal(line.event_name, 'merge_back.merged');
  assert.equal(line.body, 'release branch merged back');
  assert.match(line.timestamp, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{9}Z$/);
  assert.equal(line.resource['service.name'], 'merge-back');
  assert.equal(line.resource['service.version'], 'merge-back-v1.5.0');
  assert.deepEqual(line.attributes, {
    'vcs.repository.name': 'budget',
    'cicd.pipeline.name': 'Release',
    'cicd.pipeline.run.id': 4242,
    'cicd.pipeline.task.name': 'merge-back',
    'merge_back.attempt.count': 1,
    'vcs.ref.head.name': 'main',
    'vcs.ref.base.name': 'develop',
  });
});

test('a warning and an error become workflow commands with escaped data', () => {
  const warning = capture([...BASE, '--level', 'WARN', '--title', 'Semgrep: scan, rules', '--text', 'No token.']);
  assert.equal(warning.lines[0], '::warning title=Semgrep%3A scan%2C rules::No token.');
  assert.equal(jsonLine(warning.lines).severity_number, 13);
  const error = capture([...BASE, '--level', 'ERROR', '--text', 'Conflicting files:\na.txt\r\n100%.txt']);
  assert.equal(error.lines[0], '::error::Conflicting files:%0Aa.txt%0D%0A100%25.txt');
  assert.equal(jsonLine(error.lines).severity_number, 17);
  const debug = capture([...BASE, '--level', 'DEBUG', '--text', 'Detail.']);
  assert.equal(debug.lines[0], '::debug::Detail.');
  assert.equal(escapeData('%\r\n'), '%25%0D%0A');
});

test('an event without text writes only the folded group', () => {
  const { lines } = capture([...BASE, '--level', 'ERROR']);
  assert.equal(lines.length, 3);
});

test('a planted token and a home path never reach the line', () => {
  const { lines } = capture([...BASE, '--level', 'INFO', `x.token=${TOKEN}`, 'x.path=/home/runner/work/budget']);
  assert.doesNotMatch(lines.join('\n'), /ghp_|\/home\//);
});

test('the command line runs as a step would run it', () => {
  const ok = spawnSync(process.execPath, [EMIT, ...BASE, '--level', 'INFO', '--text', 'Merged.'], { env: ENV, encoding: 'utf8' });
  assert.equal(ok.status, 0);
  const lines = ok.stdout.trimEnd().split('\n');
  assert.equal(lines[0], 'Merged.');
  assert.equal(jsonLine(lines).attributes['cicd.pipeline.run.id'], 4242);
  const refused = spawnSync(process.execPath, [EMIT, '--level', 'INFO'], { env: ENV, encoding: 'utf8' });
  assert.equal(refused.status, 2);
  assert.equal(refused.stdout, '');
  assert.match(refused.stderr, /--action is required/);
});
