// Receives the webhook of the GitHub App and keeps the organization projects up to date.
import { addToProject } from './add-to-project.mjs';
import { catchUp } from './catch-up.mjs';
import { connect } from './github.mjs';
import { moveToReview } from './move-to-review.mjs';
import { ORG, REPOSITORIES } from './table.mjs';

const ISSUE_ACTIONS = ['opened', 'reopened'];
const PULL_ACTIONS = ['opened', 'reopened', 'edited', 'ready_for_review'];

// The built-in "Pull request linked to issue" workflow sets "In progress" a few seconds after the event.
// The move to review comes after it. A Worker has 30 seconds after its answer.
const PULL_DELAY_MS = 15_000;

const answer = (status) => new Response(null, { status });

// crypto.subtle.verify compares in constant time.
async function isSigned(secret, header, body) {
  const hex = /^sha256=([0-9a-f]{64})$/.exec(header ?? '')?.[1];
  if (!secret || !hex) return false;
  const signature = Uint8Array.from(hex.match(/../g), (pair) => parseInt(pair, 16));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  return crypto.subtle.verify('HMAC', key, signature, body);
}

async function onIssue(env, name, { action, issue }) {
  if (!ISSUE_ACTIONS.includes(action) || !REPOSITORIES[name].add) return null;
  return async () => addToProject(await connect(env, [name]), name, issue);
}

async function onPullRequest(env, name, { action, pull_request: pull, repository }) {
  if (!PULL_ACTIONS.includes(action) || pull.draft) return null;
  if (pull.head.repo?.full_name !== repository.full_name) return null;
  return async () => {
    await new Promise((resolve) => setTimeout(resolve, PULL_DELAY_MS));
    await moveToReview(env, name, pull.body);
  };
}

const HANDLERS = { issues: onIssue, pull_request: onPullRequest };

function jobFor(env, event, payload) {
  const { repository } = payload;
  if (!Object.hasOwn(HANDLERS, event) || repository?.owner.login !== ORG) return null;
  if (!Object.hasOwn(REPOSITORIES, repository.name)) return null;
  return HANDLERS[event](env, repository.name, payload);
}

async function run(job, payload) {
  const number = payload.issue?.number ?? payload.pull_request?.number;
  try {
    await job();
  } catch (error) {
    console.error(`${payload.repository.name}#${number}: ${error.message}`);
  }
}

export default {
  async fetch(request, env, context) {
    const body = await request.arrayBuffer();
    if (!await isSigned(env.WEBHOOK_SECRET, request.headers.get('x-hub-signature-256'), body)) return answer(401);
    const payload = JSON.parse(new TextDecoder().decode(body));
    const job = await jobFor(env, request.headers.get('x-github-event'), payload);
    if (!job) return answer(204);
    context.waitUntil(run(job, payload));
    return answer(202);
  },

  async scheduled(controller, env) {
    await catchUp(env);
  },
};
