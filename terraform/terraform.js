'use strict';

const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

class Failure extends Error {}

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SECRET = /^projects\/[^/]+\/secrets\/[^/#]+$/;

const lines = (text) => (text || '').split('\n').map((line) => line.trim()).filter(Boolean);

// The secrets input: one environment variable per line, from a whole secret or from a key of a JSON secret.
function secretRequests(text) {
  return lines(text).map((line) => {
    const match = /^([^=]+)=([^#]+)(?:#(.+))?$/.exec(line);
    if (!match) throw new Failure(`secrets: ${line} is not NAME=SECRET or NAME=SECRET#key.`);
    const [, name, secret, key] = match;
    if (!ENV_NAME.test(name)) throw new Failure(`secrets: ${name} is not an environment variable name.`);
    if (!SECRET.test(secret)) throw new Failure(`secrets: ${secret} is not the full resource name of a secret.`);
    return { name, secret, key };
  });
}

// Output names of get-secretmanager-secrets, one per distinct secret, in order of first use.
function secretOutputs(requests) {
  const outputs = new Map();
  for (const request of requests) {
    if (!outputs.has(request.secret)) outputs.set(request.secret, `secret${outputs.size}`);
  }
  return outputs;
}

// The environment of Terraform, with each requested secret value.
function terraformEnv(requests, values) {
  const environment = { ...process.env };
  delete environment.TF_SECRET_VALUES;
  const outputs = secretOutputs(requests);
  const parsed = new Map();
  for (const request of requests) {
    const raw = values[outputs.get(request.secret)];
    if (typeof raw !== 'string' || raw === '') throw new Failure(`The secret of ${request.name} was not read.`);
    let value = raw;
    if (request.key !== undefined) {
      if (!parsed.has(request.secret)) {
        try {
          parsed.set(request.secret, JSON.parse(raw));
        } catch {
          throw new Failure(`The secret of ${request.name} is not a JSON object.`);
        }
      }
      value = parsed.get(request.secret)[request.key];
      if (typeof value !== 'string' || value === '') throw new Failure(`The secret of ${request.name} has no ${request.key}.`);
    }
    process.stdout.write(`::add-mask::${value}\n`);
    environment[request.name] = value;
  }
  return environment;
}

let terraformEnvironment = process.env;

function run(args, logFile) {
  const result = spawnSync('terraform', args, {
    encoding: 'utf8',
    maxBuffer: 1024 * 1024 * 1024,
    env: terraformEnvironment,
  });
  if (result.error) throw new Failure('Could not run terraform.');
  if (logFile) fs.writeFileSync(logFile, `${result.stdout}${result.stderr}`, { mode: 0o600 });
  return result;
}

function output(name, value) {
  fs.appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
}

// One directory per root under RUNNER_TEMP holds the saved plan between the plan and apply steps.
function workDir(root) {
  const name = createHash('sha256').update(path.resolve(root)).digest('hex').slice(0, 16);
  const directory = path.join(process.env.RUNNER_TEMP, `terraform-${name}`);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  return directory;
}

function changesOf(planJson) {
  return (planJson.resource_changes || [])
    .map((resource) => {
      const actions = (resource.change.actions || []).filter((action) => action !== 'no-op');
      if (resource.change.importing) actions.unshift('import');
      return { address: resource.address, actions };
    })
    .filter((change) => change.actions.length > 0);
}

function fingerprint(changes) {
  const entries = changes.map((change) => `${change.address} ${change.actions.join(',')}`).sort();
  return createHash('sha256').update(entries.join('\n')).digest('hex');
}

function summary(root, changes, print) {
  const count = (action) => changes.filter((change) => change.actions.includes(action)).length;
  let text =
    `### Terraform plan of \`${root}\`\n\n` +
    '| Import | Create | Update | Delete |\n' +
    '| ---: | ---: | ---: | ---: |\n' +
    `| ${count('import')} | ${count('create')} | ${count('update')} | ${count('delete')} |\n`;
  if (changes.length > 0) {
    text += '\n';
    for (const change of changes) text += `- \`${change.actions.join(',')}\` \`${change.address}\`\n`;
  }
  return `${text}\nFingerprint: \`${print}\`\n`;
}

function plan(root, directory) {
  const planFile = path.join(directory, 'root.tfplan');
  const planJson = path.join(directory, 'plan.json');
  const initArgs = [`-chdir=${root}`, 'init', '-input=false', '-lockfile=readonly'];
  const backend = process.env.TF_BACKEND_CONFIG || '';
  if (backend.trim() !== '') {
    const file = path.join(directory, 'backend.tfbackend');
    fs.writeFileSync(file, `${backend}\n`, { mode: 0o600 });
    initArgs.push(`-backend-config=${file}`);
  }
  if (run(initArgs, path.join(directory, 'init.log')).status !== 0) {
    throw new Failure('Terraform init failed. Check the backend configuration and the credentials.');
  }
  const lock = process.env.TF_LOCK === 'false' ? '-lock=false' : '-lock-timeout=5m';
  const planned = run(
    [`-chdir=${root}`, 'plan', '-input=false', '-no-color', '-detailed-exitcode', lock, `-out=${planFile}`],
    path.join(directory, 'plan.log'),
  );
  if (planned.status !== 0 && planned.status !== 2) {
    throw new Failure('Terraform plan failed. Reproduce it in a trusted session to read the diagnostics.');
  }
  const shown = run([`-chdir=${root}`, 'show', '-json', planFile]);
  if (shown.status !== 0) throw new Failure('Terraform show failed.');
  fs.writeFileSync(planJson, shown.stdout, { mode: 0o600 });
  const changes = changesOf(JSON.parse(shown.stdout));
  const print = fingerprint(changes);
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary(root, changes, print));
  output('changes', String(changes.length > 0));
  output('fingerprint', print);
  output('plan-json', planJson);
}

function apply(root, directory) {
  const planFile = path.join(directory, 'root.tfplan');
  if (!fs.existsSync(planFile)) throw new Failure(`No saved plan of ${root}: run plan first in the same job.`);
  const applied = run([`-chdir=${root}`, 'apply', '-input=false', '-no-color', '-lock-timeout=5m', planFile]);
  process.stdout.write(applied.stdout);
  if (applied.status !== 0) throw new Failure('Terraform apply failed. Review the current state before a new run.');
  fs.rmSync(directory, { recursive: true, force: true });
}

function checkInputs() {
  const command = process.env.COMMAND;
  if (command !== 'plan' && command !== 'apply') throw new Failure(`command must be plan or apply, not ${command}.`);
  if (command === 'plan' && !process.env.TERRAFORM_VERSION) throw new Failure('plan needs terraform-version.');
  const list = [...secretOutputs(secretRequests(process.env.TF_SECRETS))]
    .map(([secret, name]) => `${name}:${secret}/versions/latest`);
  fs.appendFileSync(process.env.GITHUB_OUTPUT, `secrets<<SECRETS\n${list.join('\n')}\nSECRETS\n`);
}

function main(command) {
  if (command === 'inputs') {
    checkInputs();
    return;
  }
  terraformEnvironment = terraformEnv(secretRequests(process.env.TF_SECRETS), JSON.parse(process.env.TF_SECRET_VALUES || '{}'));
  const root = process.env.TF_ROOT || '';
  if (root === '' || !fs.existsSync(root)) throw new Failure(`${root || 'working-directory'} is not a directory.`);
  const directory = workDir(root);
  if (command === 'plan') plan(root, directory);
  else if (command === 'apply') apply(root, directory);
  else throw new Failure('The command is plan or apply.');
}

if (require.main === module) {
  try {
    main(process.argv[2]);
  } catch (error) {
    const message = error instanceof Failure ? error.message : 'The Terraform step failed unexpectedly.';
    process.stderr.write(`::error::${message}\n`);
    process.exitCode = 1;
  }
}

module.exports = { changesOf, fingerprint, secretOutputs, secretRequests, summary, terraformEnv };
