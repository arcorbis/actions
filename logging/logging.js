'use strict';

const crypto = require('node:crypto');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const LOGGING_FILES = new Set([__filename, path.join(__dirname, 'emit.js')]);
const NAMESPACE = 'arcorbis-actions';
const ENVIRONMENT = 'ci';
const GROUP_TITLE = 'Log lines';
const STACKTRACE_LIMIT_BYTES = 256 * 1024;
const SEVERITY = { DEBUG: 5, INFO: 9, WARN: 13, ERROR: 17 };
const KEY = /^[a-z][a-z0-9_]*(?:\.[a-z0-9_]+)*$/;
const FRAME = /^\s+at /;
// A value that matches one of these is left out of a line.
const UNSAFE_VALUES = [
  /\bgh[pousr]_[A-Za-z0-9]{20,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(?:authorization\b|bearer\s|basic\s+[A-Za-z0-9+/=]{8,})/i,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s/@]+@/i,
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/,
  /(?:^|[\s("'=:])\/(?:home|Users|root)\//,
];
const ABSOLUTE_PATH = /(?<=^|[\s(])(?:file:\/\/)?(?:[A-Za-z]:[\\/]|\/)[^\s():'"]+/g;

/** An error whose message is fixed text built from allowed values, so a log line may hold it. */
class SafeError extends Error {}

function reducePath(file) {
  const plain = file.replace(/^file:\/\//, '');
  if (plain === ROOT || plain.startsWith(ROOT + path.sep)) {
    return path.relative(ROOT, plain).split(path.sep).join('/');
  }
  const normalised = plain.replace(/\\/g, '/');
  const marker = normalised.lastIndexOf('/_actions/');
  if (marker >= 0) return normalised.slice(marker + '/_actions/'.length);
  return normalised.slice(normalised.lastIndexOf('/') + 1);
}

function reducePaths(text) {
  return text.replace(ABSOLUTE_PATH, reducePath);
}

function typeName(value) {
  if (value !== null && typeof value === 'object') return value.constructor?.name || 'Object';
  return typeof value;
}

function frames(value) {
  if (!(value instanceof Error) || typeof value.stack !== 'string') return [];
  // V8 starts the stack with the message, which may span lines that look like frames.
  const message = value.message ? `${value.name}: ${value.message}` : String(value.name);
  const stack = value.stack.startsWith(message) ? value.stack.slice(message.length) : value.stack;
  return stack.split('\n').filter((line) => FRAME.test(line)).map((line) => `    ${reducePaths(line.trim())}`);
}

function header(value) {
  const type = typeName(value);
  return value instanceof SafeError && value.message ? `${type}: ${value.message}` : type;
}

function segments(error) {
  const found = [];
  const seen = new Set();
  const visit = (value, label) => {
    if (value !== null && typeof value === 'object') {
      if (seen.has(value)) return;
      seen.add(value);
    }
    found.push({ header: `${label}${header(value)}`, frames: frames(value), kept: null });
    if (value instanceof AggregateError) {
      value.errors.forEach((member, index) => visit(member, `Member ${index + 1}: `));
    }
    if (value !== null && typeof value === 'object' && value.cause !== undefined) visit(value.cause, 'Caused by: ');
  };
  visit(error, '');
  return found;
}

function render(parts) {
  const lines = [];
  for (const part of parts) {
    lines.push(part.header);
    if (part.kept === null || part.kept >= part.frames.length) {
      lines.push(...part.frames);
    } else {
      const head = Math.ceil(part.kept / 2);
      const tail = part.kept - head;
      lines.push(...part.frames.slice(0, head));
      lines.push(`    [… ${part.frames.length - part.kept} frames omitted …]`);
      lines.push(...part.frames.slice(part.frames.length - tail));
    }
  }
  return lines.join('\n');
}

function stacktrace(error, limit = STACKTRACE_LIMIT_BYTES) {
  const parts = segments(error);
  let text = render(parts);
  while (Buffer.byteLength(text) > limit) {
    const longest = parts
      .filter((part) => (part.kept ?? part.frames.length) > 2)
      .sort((a, b) => (b.kept ?? b.frames.length) - (a.kept ?? a.frames.length))[0];
    if (!longest) break;
    longest.kept = Math.max(2, Math.floor((longest.kept ?? longest.frames.length) / 2));
    text = render(parts);
  }
  // A trace with few frames can still exceed the limit through a long safe message.
  while (Buffer.byteLength(text) > limit) text = text.slice(0, Math.floor(text.length * 0.9));
  return text;
}

function errorAttributes(error) {
  const type = typeName(error);
  const attributes = { 'error.type': type, 'exception.type': type };
  if (error instanceof SafeError) attributes['exception.message'] = error.message;
  if (error !== null && typeof error === 'object' && Number.isInteger(error.status)) {
    attributes['http.response.status_code'] = error.status;
  }
  attributes['exception.stacktrace'] = stacktrace(error);
  return attributes;
}

function safeValue(value) {
  if (value === null || value === undefined || value === '') return undefined;
  if (typeof value === 'string') return UNSAFE_VALUES.some((pattern) => pattern.test(value)) ? undefined : value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    const kept = value.map(safeValue).filter((item) => item !== undefined && !Array.isArray(item));
    return kept.length ? kept : undefined;
  }
  throw new TypeError('A log attribute value is a string, a number, a boolean or an array of these.');
}

function compact(attributes) {
  const kept = {};
  for (const [key, value] of Object.entries(attributes)) {
    if (!KEY.test(key)) throw new TypeError(`Invalid log attribute key ${JSON.stringify(key)}.`);
    const safe = safeValue(value);
    if (safe !== undefined) kept[key] = safe;
  }
  return kept;
}

function timestamp(date) {
  return date.toISOString().replace(/\.(\d{3})Z$/, '.$1000000Z');
}

function callSite() {
  const lines = (new Error().stack ?? '').split('\n').filter((line) => FRAME.test(line));
  for (const line of lines) {
    const match = /^\s+at (?:async )?(?:(.+?) \()?(.+?):(\d+):\d+\)?$/.exec(line);
    if (!match) continue;
    const file = match[2].replace(/^file:\/\//, '');
    if (LOGGING_FILES.has(file)) continue;
    if (!file.startsWith(ROOT + path.sep)) return {};
    return {
      'code.function.name': match[1],
      'code.file.path': reducePath(file),
      'code.line.number': Number(match[3]),
    };
  }
  return {};
}

function pipelineAttributes(context, env) {
  const repository = context?.repo?.repo ?? (env.GITHUB_REPOSITORY ?? '').split('/')[1];
  const runId = Number(context?.runId ?? env.GITHUB_RUN_ID);
  return {
    'vcs.repository.name': repository,
    'cicd.pipeline.name': context?.workflow ?? env.GITHUB_WORKFLOW,
    'cicd.pipeline.run.id': Number.isInteger(runId) && runId > 0 ? runId : undefined,
    'cicd.pipeline.task.name': context?.job ?? env.GITHUB_JOB,
  };
}

/**
 * Creates the logger of one action step.
 * ACTION_REF holds github.action_ref, passed by the action's env: in a step that runs another action,
 * GITHUB_ACTION_REF names that other action's ref.
 */
function createLogger({ core, context, action, env = process.env, now = () => new Date() }) {
  if (!/^[a-z][a-z0-9-]*$/.test(action ?? '')) throw new TypeError('The action name is the action directory.');
  const resource = compact({
    'service.namespace': NAMESPACE,
    'service.name': action,
    'service.version': env.ACTION_REF,
    'service.instance.id': crypto.randomBytes(16).toString('hex'),
    'deployment.environment.name': ENVIRONMENT,
    'process.pid': process.pid,
  });
  const pipeline = pipelineAttributes(context, env);
  const lines = [];

  function record(level, { event, body, text, title, error, attributes = {} }) {
    if (!event || !body) throw new TypeError('A log event has an event name and a body.');
    const location = level === 'WARN' || level === 'ERROR' ? callSite() : {};
    const line = {
      timestamp: timestamp(now()),
      severity_text: level,
      severity_number: SEVERITY[level],
      body,
      event_name: event,
      resource,
      attributes: compact({
        ...pipeline,
        ...attributes,
        ...location,
        ...(error === undefined ? {} : errorAttributes(error)),
      }),
    };
    lines.push(JSON.stringify(line));
    if (!text) return;
    const properties = title ? { title } : undefined;
    if (level === 'ERROR') core.error(text, properties);
    else if (level === 'WARN') core.warning(text, properties);
    else if (level === 'INFO') core.info(text);
    else core.debug(text);
  }

  return {
    debug: (event) => record('DEBUG', event),
    info: (event) => record('INFO', event),
    warn: (event) => record('WARN', event),
    error: (event) => record('ERROR', event),
    flush() {
      if (!lines.length) return;
      core.startGroup(GROUP_TITLE);
      try {
        for (const line of lines.splice(0)) core.info(line);
      } finally {
        core.endGroup();
      }
    },
  };
}

module.exports = { SafeError, createLogger, errorAttributes, stacktrace };
