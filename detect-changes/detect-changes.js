'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');

class Failure extends Error {}

const COMMIT = /^[0-9a-f]{40}$/;
const ZERO = /^0+$/;
const MODES = { pull_request: 'check', push: 'main' };

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

function hasCommit(sha) {
  try {
    execFileSync('git', ['cat-file', '-e', `${sha}^{commit}`], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

// The range of the change, or null when the event has no usable previous commit.
function changedRange(eventName, event) {
  if (eventName === 'pull_request') {
    const base = event.pull_request.base.sha;
    const head = event.pull_request.head.sha;
    for (const sha of [base, head]) {
      if (!COMMIT.test(sha) || !hasCommit(sha)) throw new Failure(`Commit ${sha} is missing. Check out with fetch-depth: 0.`);
    }
    return `${base}...${head}`;
  }
  if (eventName === 'push') {
    const { before, after } = event;
    if (!COMMIT.test(before || '') || ZERO.test(before) || !COMMIT.test(after || '')) return null;
    return hasCommit(before) && hasCommit(after) ? `${before}..${after}` : null;
  }
  return null;
}

// Path of the calling workflow, from owner/repository/<path>@<ref>.
function workflowPath(workflowRef) {
  const match = /^[^/]+\/[^/]+\/(.+?)@/.exec(workflowRef || '');
  return match ? match[1] : null;
}

function readUnits(file) {
  let kinds;
  try {
    kinds = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Failure(`${file} is not a readable JSON file: ${error.message}`);
  }
  if (kinds === null || typeof kinds !== 'object' || Array.isArray(kinds)) throw new Failure(`${file} is not a JSON object.`);
  for (const [kind, units] of Object.entries(kinds)) {
    if (!Array.isArray(units)) throw new Failure(`${file}: ${kind} is not a list.`);
    for (const unit of units) {
      if (!unit || typeof unit.name !== 'string' || unit.name === '') throw new Failure(`${file}: a unit of ${kind} has no name.`);
      const usable = Array.isArray(unit.paths) ? unit.paths.length > 0 : typeof unit.dir === 'string' && unit.dir !== '';
      if (!usable) throw new Failure(`${file}: ${kind} ${unit.name} has no dir and no paths.`);
    }
  }
  return kinds;
}

// A path that ends with / covers a directory. Any other path is one file.
const covers = (path, file) => (path.endsWith('/') ? file.startsWith(path) : file === path);
const unitPaths = (unit) => unit.paths || [`${unit.dir.replace(/\/+$/, '')}/`];

// files is null when the change is unknown: every unit is then selected, and none is marked changed.
function selectUnits(kinds, files, flowFiles) {
  const everything = files === null || files.some((file) => flowFiles.includes(file));
  return Object.fromEntries(Object.entries(kinds).map(([kind, units]) => [
    kind,
    units
      .map((unit) => ({ ...unit, changed: (files || []).some((file) => unitPaths(unit).some((path) => covers(path, file))) }))
      .filter((unit) => everything || unit.changed),
  ]));
}

function run() {
  const eventName = process.env.GITHUB_EVENT_NAME;
  const event = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const unitsFile = process.env.UNITS_FILE;
  const range = changedRange(eventName, event);
  // Without rename detection, a moved file counts at its old and at its new path.
  const files = range === null ? null : git('diff', '--no-renames', '--name-only', '-z', range).split('\0').filter(Boolean);
  const units = selectUnits(readUnits(unitsFile), files, [unitsFile, workflowPath(process.env.GITHUB_WORKFLOW_REF)]);
  const mode = MODES[eventName] || 'manual';
  fs.appendFileSync(process.env.GITHUB_OUTPUT, `mode=${mode}\nunits=${JSON.stringify(units)}\n`);
  console.log(`mode: ${mode}`);
  console.log(`changed files: ${files === null ? 'unknown, every unit is selected' : files.length}`);
  for (const [kind, selected] of Object.entries(units)) console.log(`${kind}: ${selected.map((unit) => unit.name).join(', ') || 'none'}`);
}

if (require.main === module) {
  try {
    run();
  } catch (error) {
    if (!(error instanceof Failure)) throw error;
    console.log(`::error::${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { changedRange, selectUnits, workflowPath };
