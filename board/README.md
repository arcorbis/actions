# Project board Worker

A Cloudflare Worker that keeps the organization projects up to date. It replaces the workflows that call `add-to-project` and `move-to-review`. The private key of the GitHub App has one copy, in the Worker.

## Rules

| Event | Result |
|---|---|
| An issue is opened or reopened | It is added to the project of its repository, from `src/table.mjs`. |
| A pull request is opened, reopened, edited or ready for review | Each open issue of the organization that its body closes moves to In review, in each project that holds it. |
| Same event | Each open parent of such an issue moves from Backlog, Todo or no status to In progress. |

A draft, a pull request from a fork and a repository outside the table change nothing.

The move to review waits 15 seconds. The built-in "Pull request linked to issue" workflow of a project sets In progress a few seconds after the event, and the later write wins.

The daily run, at 04:23 UTC, does the same for every open issue and pull request. It changes a status only when the status was set before the pull request was opened, or in its first 2 minutes. A later status is a decision, and it stays. An open issue removed from its project by hand comes back.

## Files

| File | Content |
|---|---|
| `src/index.mjs` | Signature, events, daily trigger |
| `src/table.mjs` | Repositories and their projects |
| `src/github.mjs` | App token, installation token, GraphQL |
| `src/add-to-project.mjs` | Add of an issue |
| `src/move-to-review.mjs` | Statuses. The parser is `../closing-issues/closing-issues.js`. |
| `src/catch-up.mjs` | Daily run |
| `wrangler.jsonc` | Name, schedule, logs |
| `../.github/workflows/deploy-board.yml` | Deployment |

## GitHub App

| Setting | Value |
|---|---|
| Organization permission | Projects: read and write |
| Repository permissions | Issues: read. Pull requests: read. Metadata: read. |
| Events | Issues, Pull request |
| Webhook | Active, content type `application/json`, the address of the Worker, a secret |
| Installation | Every repository of the table |

A new repository is one line in `src/table.mjs` and one repository in the installation. The daily run fails when a repository of the table is not in the installation.

## Secrets of the Worker

The owner sets them once. A deployment keeps them. They are in no file, no state and no CI secret. The commands run in this directory.

```sh
npx wrangler@4.176.2 secret put APP_CLIENT_ID
npx wrangler@4.176.2 secret put WEBHOOK_SECRET
openssl pkcs8 -topk8 -nocrypt -in <downloaded key>.pem | npx wrangler@4.176.2 secret put APP_PRIVATE_KEY
```

GitHub gives a PKCS#1 key. WebCrypto reads PKCS#8 only, hence `openssl`.

## Deployment

`deploy-board.yml` runs `wrangler deploy` on a push to `main` that changes the Worker or the parser, and on a manual run. It runs on a GitHub runner, as every workflow of this repository.

Terraform is not used. A secret of a Worker declared in Terraform is written in the state.

| Needed | Value |
|---|---|
| Environment `board` | Deployment branches: `main` only |
| Secret `CLOUDFLARE_API_TOKEN` of the environment | Account permission Workers Scripts: Edit, this account only, with an expiry date |
| Secret `CLOUDFLARE_ACCOUNT_ID` of the environment | The account |
| Repository variable `BOARD_DEPLOY` | `true`. Without it the job is skipped. |

Workers Scripts: Edit covers every Worker of the account.

## Versions

- Renovate updates `WRANGLER_VERSION` through the `# renovate:` comment, and the actions of the workflow. The version in the commands of this file follows by hand.
- `compatibility_date` in `wrangler.jsonc` changes by hand.
- The Worker has no dependency.

## Operation

- The App settings list each delivery under Advanced. The Worker answers 202 before it works, so a failed change shows in the logs of the Worker only.
- A log line names a repository and a number.
- The daily run costs one request per repository, plus a few per open pull request that closes an issue. A free Workers plan stops at 50 requests per run.
