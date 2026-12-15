'use strict';

const path = require('node:path');
const { createLogger } = require(path.join(__dirname, 'logging.js'));

const LEVELS = new Set(['DEBUG', 'INFO', 'WARN', 'ERROR']);
const OPTIONS = new Set(['--action', '--level', '--event', '--body', '--text', '--title']);
const USAGE = 'Usage: emit.js --action <dir> --level <LEVEL> --event <name> --body <sentence> '
  + '[--text <sentence>] [--title <title>] [--int key=value ...] [key=value ...]';

class UsageError extends Error {}

function pair(argument) {
  const separator = argument.indexOf('=');
  if (separator <= 0) throw new UsageError(`Expected key=value, got ${JSON.stringify(argument)}.`);
  return [argument.slice(0, separator), argument.slice(separator + 1)];
}

function parseArguments(argv) {
  const options = {};
  const attributes = {};
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (OPTIONS.has(argument) || argument === '--int') {
      if (index + 1 >= argv.length) throw new UsageError(`${argument} needs a value.`);
      const value = argv[++index];
      if (argument !== '--int') {
        options[argument.slice(2)] = value;
        continue;
      }
      const [key, number] = pair(value);
      if (number === '') continue;
      if (!/^-?\d+$/.test(number)) throw new UsageError(`--int ${key} is not an integer.`);
      attributes[key] = Number(number);
    } else if (argument.startsWith('--')) {
      throw new UsageError(`Unknown option ${argument}.`);
    } else {
      const [key, value] = pair(argument);
      attributes[key] = value;
    }
  }
  for (const name of ['action', 'level', 'event', 'body']) {
    if (!options[name]) throw new UsageError(`--${name} is required.`);
  }
  if (!LEVELS.has(options.level)) throw new UsageError(`--level is one of ${[...LEVELS].join(', ')}.`);
  return { ...options, attributes };
}

function escapeData(text) {
  return String(text).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

function escapeProperty(text) {
  return escapeData(text).replace(/:/g, '%3A').replace(/,/g, '%2C');
}

function workflowCommands(write) {
  const command = (name, text, properties) => {
    const title = properties?.title ? ` title=${escapeProperty(properties.title)}` : '';
    write(`::${name}${title}::${escapeData(text)}`);
  };
  return {
    info: (text) => write(String(text)),
    debug: (text) => command('debug', text),
    warning: (text, properties) => command('warning', text, properties),
    error: (text, properties) => command('error', text, properties),
    startGroup: (name) => write(`::group::${escapeData(name)}`),
    endGroup: () => write('::endgroup::'),
  };
}

function main(argv, env, write, writeError) {
  let parsed;
  try {
    parsed = parseArguments(argv);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    writeError(`${error.message}\n${USAGE}`);
    return 2;
  }
  const { action, level, event, body, text, title, attributes } = parsed;
  const logger = createLogger({ core: workflowCommands(write), action, env });
  try {
    logger[level.toLowerCase()]({ event, body, text, title, attributes });
  } finally {
    logger.flush();
  }
  return 0;
}

if (require.main === module) {
  process.exitCode = main(
    process.argv.slice(2),
    process.env,
    (line) => process.stdout.write(`${line}\n`),
    (line) => process.stderr.write(`${line}\n`),
  );
}

module.exports = { escapeData, main, parseArguments };
