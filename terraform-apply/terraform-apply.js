'use strict';

const { spawnSync } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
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

// Checks the inputs and lists the secrets to read, in the input form of get-secretmanager-secrets.
function check() {
  if (!process.env.TERRAFORM_VERSION) throw new Failure('terraform-version is required.');
  if (process.env.GCP_PROJECT && !process.env.WORKLOAD_IDENTITY_PROVIDER) {
    throw new Failure('gcp-project needs workload-identity-provider.');
  }
  rootOf();
  const list = [...secretOutputs(secretRequests(process.env.TF_SECRETS))]
    .map(([secret, name]) => `${name}:${secret}/versions/latest`);
  fs.appendFileSync(process.env.GITHUB_OUTPUT, `secrets<<SECRETS\n${list.join('\n')}\nSECRETS\n`);
}

function rootOf() {
  const root = process.env.TF_ROOT || '';
  if (root === '' || !fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Failure(`${root || 'working-directory'} is not a directory.`);
  }
  return root;
}

function run(args, environment, logFile) {
  const result = spawnSync('terraform', args, { encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024, env: environment });
  if (result.error) throw new Failure('Could not run terraform.');
  if (logFile) fs.writeFileSync(logFile, `${result.stdout}${result.stderr}`, { mode: 0o600 });
  return result;
}

// Prints the native output of a Terraform command in a collapsed group of the job log.
// Terraform redacts sensitive values, and the runner masks the values of secrets.
// stop-commands keeps a line of the output from acting as a workflow command.
function printLog(title, result) {
  const token = randomUUID();
  process.stdout.write(`::group::${title}\n::stop-commands::${token}\n`);
  process.stdout.write(`${result.stdout || ''}${result.stderr || ''}\n`);
  process.stdout.write(`::${token}::\n::endgroup::\n`);
}

// Prints the first line of each Terraform error as a workflow error. Values of secrets are already masked.
function reportErrors(result) {
  const seen = new Set();
  for (const line of `${result.stdout || ''}\n${result.stderr || ''}`.split('\n')) {
    const match = /^[│\s]*Error: (.+)$/.exec(line);
    if (!match || seen.has(match[1].trim()) || seen.size >= 20) continue;
    seen.add(match[1].trim());
    const text = match[1].trim().replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
    process.stdout.write(`::error::${text}\n`);
  }
}

function output(name, value) {
  fs.appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
}

function secretEnv() {
  return terraformEnv(secretRequests(process.env.TF_SECRETS), JSON.parse(process.env.TF_SECRET_VALUES || '{}'));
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

function init(root, directory, environment) {
  const args = [`-chdir=${root}`, 'init', '-input=false', '-lockfile=readonly'];
  const backend = process.env.TF_BACKEND_CONFIG || '';
  if (backend.trim() !== '') {
    const file = path.join(directory, 'backend.tfbackend');
    fs.writeFileSync(file, `${backend}\n`, { mode: 0o600 });
    args.push(`-backend-config=${file}`);
  }
  const initialised = run(args, environment, path.join(directory, 'init.log'));
  if (initialised.status !== 0) {
    reportErrors(initialised);
    throw new Failure('Terraform init failed. Check the backend configuration and the credentials.');
  }
}

// Initialises the root and plans it to a saved plan in a new directory under RUNNER_TEMP.
function planRoot(lock) {
  const environment = secretEnv();
  const root = rootOf();
  const directory = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP, 'terraform-'));
  init(root, directory, environment);
  const planFile = path.join(directory, 'root.tfplan');
  const planJson = path.join(directory, 'plan.json');
  const planned = run(
    [`-chdir=${root}`, 'plan', '-input=false', '-no-color', '-detailed-exitcode', lock, `-out=${planFile}`],
    environment,
    path.join(directory, 'plan.log'),
  );
  printLog('terraform plan', planned);
  if (planned.status !== 0 && planned.status !== 2) {
    reportErrors(planned);
    throw new Failure('Terraform plan failed. Its errors are above.');
  }
  const shown = run([`-chdir=${root}`, 'show', '-json', planFile], environment);
  if (shown.status !== 0) {
    reportErrors(shown);
    throw new Failure('Terraform show failed.');
  }
  fs.writeFileSync(planJson, shown.stdout, { mode: 0o600 });
  const changes = changesOf(JSON.parse(shown.stdout));
  const print = fingerprint(changes);
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary(root, changes, print));
  output('changes', String(changes.length > 0));
  output('fingerprint', print);
  output('plan-json', planJson);
  return { root, directory, environment, planFile, changes, print };
}

// Plans again and applies only a plan with the fingerprint of the reviewed plan.
function apply() {
  const expected = process.env.TF_FINGERPRINT || '';
  if (!/^[0-9a-f]{64}$/.test(expected)) throw new Failure('fingerprint is not the fingerprint output of terraform-plan.');
  const planned = planRoot('-lock-timeout=5m');
  if (planned.print !== expected) {
    throw new Failure('The plan differs from the reviewed plan. Review the new plan before an apply.');
  }
  if (planned.changes.length === 0) {
    output('applied', 'false');
    return;
  }
  const applied = run(
    [`-chdir=${planned.root}`, 'apply', '-input=false', '-no-color', '-lock-timeout=5m', planned.planFile],
    planned.environment,
  );
  printLog('terraform apply', applied);
  if (applied.status !== 0) {
    reportErrors(applied);
    throw new Failure('Terraform apply failed. Review the current state before a new run.');
  }
  output('applied', 'true');
}

const COMMANDS = { check, apply };

if (require.main === module) {
  try {
    const step = COMMANDS[process.argv[2]];
    if (!step) throw new Failure(`${process.argv[2]} is not a command of this script.`);
    step();
  } catch (error) {
    const message = error instanceof Failure ? error.message : 'The Terraform step failed unexpectedly.';
    process.stderr.write(`::error::${message}\n`);
    process.exitCode = 1;
  }
}

module.exports = { changesOf, fingerprint, secretOutputs, secretRequests, summary, terraformEnv };
