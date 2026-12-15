'use strict';

const { join } = require('node:path');
const { SafeError, createLogger } = require(join(__dirname, '..', 'logging', 'logging.js'));

function releasedComponents(outputs) {
  const paths = releasedPaths(outputs.paths_released);
  return Object.fromEntries(paths.map((path) => {
    const prefix = path === '.' ? '' : `${path}--`;
    const tag = outputs[`${prefix}tag_name`];
    const sha = outputs[`${prefix}sha`];
    if (typeof tag !== 'string' || !tag || typeof sha !== 'string' || !/^[0-9a-f]{40}$/.test(sha)) {
      throw new SafeError(`Missing or invalid release metadata for ${JSON.stringify(path)}`);
    }
    return [path, { tag_name: tag, sha }];
  }));
}

function releasedPaths(value) {
  let paths;
  if (typeof value === 'string') {
    try {
      paths = JSON.parse(value);
    } catch {
      throw new SafeError('Invalid Release Please paths_released output');
    }
  }
  if (!Array.isArray(paths) || paths.some((path) => typeof path !== 'string' || path.length === 0)) {
    throw new SafeError('Invalid Release Please paths_released output');
  }
  return paths;
}

function runRelease({ core, context }, env = process.env) {
  const logger = createLogger({ core, context, action: 'release', env });
  try {
    const outputs = JSON.parse(env.RELEASE_OUTPUTS ?? '{}');
    const components = releasedComponents(outputs);
    const pull = JSON.parse(env.PULL_REQUEST || 'null');
    const tags = Object.values(components).map((component) => component.tag_name);
    if (tags.length) {
      logger.info({
        event: 'release.created', body: 'releases created', text: `Released ${tags.join(', ')}.`,
        attributes: { 'release.count': tags.length, 'release.tag_names': tags },
      });
    }
    if (pull?.number) {
      logger.info({
        event: 'release.pull_request.updated', body: 'release pull request opened or updated',
        text: `Release pull request #${pull.number} is open.`,
        attributes: { 'vcs.change.id': pull.number, 'vcs.ref.head.name': pull.headBranchName },
      });
    }
    core.setOutput('components', JSON.stringify(components));
    core.setOutput('number', String(pull?.number ?? ''));
  } catch (error) {
    logger.error({ event: 'release.read.failed', body: 'release outputs not readable', error });
    throw error;
  } finally {
    logger.flush();
  }
}

module.exports = { releasedComponents, runRelease };
