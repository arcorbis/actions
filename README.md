# actions

Shared composite actions and reusable workflows for the projects of the arcorbis organization. A caller pins each one by its own release tag and passes its own `runs-on`. Every other action a workflow uses is pinned by tag too. The repository is public and holds no secret.

Each action is a Release Please package of its own. Its tag is `<action>-vX.Y.Z`, for example `move-to-review-v1.4.1`, and it changes only when a file under the action's directory changes. A caller pins an action by its own tag, `arcorbis/actions/move-to-review@move-to-review-vX.Y.Z`. The repository itself does not release. `move-to-review` runs the parser of `closing-issues/closing-issues.js`: a change to that parser also touches `move-to-review/`, so that both actions release. `logging/` belongs to no package: a change to it also touches each action that uses it, so that each one releases.

| Action | Does |
|---|---|
| `release` | Opens or updates the release pull request, or publishes the release, with a GitHub App token so the pull request runs its checks. |
| `lock-uv` | Writes the version of the release pull request into `uv.lock` of a Python project and pushes it with the App token, so the checks run again. |
| `merge-release` | Waits for every check of the release pull request to pass, then merges it at the head the checks ran on. |
| `merge-back` | Merges the released branch back into the development branch and pushes it with the App token. |
| `add-to-project` | Adds the issue of the event to an organization project, with a GitHub App token. A project's built-in auto-add serves one repository only. |
| `closing-issues` | Fails a pull request into the default branch when its body does not name every issue closed by the pull requests merged into its head branch. |
| `move-to-review` | Sets to In review each open issue that the body of a pull request closes, on any base branch, with a GitHub App token. |
| `delete-merged-branch` | Deletes the head branch of a merged pull request, unless a kept branch, a release branch or an open pull request needs it. |
| `scan-for-secrets` | Runs gitleaks over the checked-out history. |
| `semgrep` | Runs `semgrep ci` over the checked-out repository, or `semgrep scan` with public rules when it has no token. |

## How the actions fit together

```mermaid
flowchart LR
  subgraph releaseFlow["Release, on a push to main"]
    direction LR
    pushMain(["Push to main"]) --> release["release"]
    release -- "release pull request" --> lockUv["lock-uv<br/>Python projects"]
    lockUv --> mergeRelease["merge-release"]
    release -- "release pull request" --> mergeRelease
    mergeRelease -- "merges, a new push to main" --> pushMain
    release -- "release created" --> mergeBack["merge-back<br/>into develop"]
  end

  subgraph trackingFlow["Tracking"]
    direction LR
    issue(["Issue opened"]) --> addToProject["add-to-project"]
    pullRequest(["Pull request"]) --> moveToReview["move-to-review"]
    pullRequest -- "base is the default branch" --> closingIssues["closing-issues"]
  end

  addToProject --> board[("Organization project")]
  moveToReview -- "Status In review" --> board
  release --> app[("GitHub App token")]
  mergeRelease --> app
  mergeBack --> app
  lockUv --> app

  classDef sharedNode fill:#ECE8FD,stroke:#4B2BD6,color:#14233D
  classDef eventNode fill:#F8EDD3,stroke:#B98A3C,color:#14233D
  classDef platformNode fill:#E3E8F1,stroke:#14233D,color:#14233D
  class release,lockUv,mergeRelease,mergeBack,addToProject,moveToReview,closingIssues sharedNode
  class pushMain,issue,pullRequest eventNode
  class board,app platformNode
  style releaseFlow fill:#4B2BD61A,stroke:#4B2BD6
  style trackingFlow fill:#4B2BD61A,stroke:#4B2BD6
```

- The release actions push and merge with a GitHub App token, so the release pull request runs its checks and the merge passes the rulesets.
- `release` runs twice per release: it opens the release pull request, then publishes the release once that pull request is merged.
- `add-to-project` and `move-to-review` use the project App; `closing-issues` reads with the workflow token.

| Path | Holds |
|---|---|
| `<action>/action.yml` | A composite action |
| `<action>/<action>.js` | The script of an action that runs JavaScript, without a build step |
| `logging/logging.js` | The logger of the JavaScript actions: human text and OpenTelemetry JSON lines |
| `logging/emit.js` | The command that writes one event from a shell step |
| `logging/*.test.js` | Tests of `logging/`, run by `node --test` |
| `.github/workflows/release.yml` | This repository's own release: `release`, `merge-release` and `merge-back` from the working tree |
| `.github/workflows/ci.yml` | Checks of this repository |
| `docs/workflow.md` | Overrides of the shared workflow |

With the default `required-checks: '[]'`, `merge-release` starts watching once the first check appears and uses the release App's existing administrator merge.

The job that calls `merge-release` grants `pull-requests`, `checks` and `statuses` read to the workflow token, which reads the checks; the App token only merges.

Callers with checks that start in a separate workflow set `required-checks` to a JSON array of unique GitHub Actions job names, for example `'["Check the API release contract"]'`. Every named check must succeed on the current release PR head. Missing checks and in-progress attempts wait up to `required-checks-timeout-seconds` (default 1800). A terminal unsuccessful check or changed head ends the attempt. The job timeout also limits the ordinary PR check watch.

A named-check merge submits the checked head SHA to GitHub. GitHub applies the branch rules to the merge App. The App must have Contents write and be subject to the rules that the caller expects GitHub to enforce, including the required checks. GitHub may refuse the merge if another review is required or the rules require a merge queue.

`release` exports `released-components`, a JSON object keyed by Release Please component path. Each value contains `tag_name` and `sha` for the release. The root path is `.`. An empty object means that Release Please created no releases in that run. `release-created`, `tag-name` and `pull-request-number` remain available.

The caller runs `merge-back` in a job gated on `release-created`. The App needs the repository permission Contents, write. Where a ruleset protects the target branch, the App is a bypass actor of it. A conflict fails the job, and the merge is then done by hand.

```yaml
merge-back:
  needs: release-please
  if: needs.release-please.outputs.release-created == 'true'
  runs-on: ubuntu-latest
  permissions:
    contents: read
  steps:
    - uses: arcorbis/actions/merge-back@merge-back-vX.Y.Z
      with:
        client-id: ${{ vars.RELEASE_APP_CLIENT_ID }}
        private-key: ${{ secrets.RELEASE_APP_PRIVATE_KEY }}
```

The job named in `needs` exports `release-created` from the outputs of `release`.

The App behind `add-to-project` needs the organization permission Projects, read and write, and the repository permission Issues, read. A caller runs it on `issues` events and passes the project URL, the variable `PROJECT_APP_CLIENT_ID` and the secret `PROJECT_APP_PRIVATE_KEY`.

GitHub closes an issue named by `Closes #N` only when the pull request merges into the default branch. The steps of a project merge into a project branch, so the final pull request of that branch into the default branch must name each issue its steps close. `closing-issues` reads the bodies of the pull requests merged into the head branch, transitively through stacked branches, and fails with the missing `Closes owner/name#N` lines. It checks only pull requests whose base is the default branch, ignores keywords in fenced code blocks, and does not require an issue that is already closed. The job summary lists each issue, the pull request that closes it and whether the final body names it.

```yaml
name: Closing issues
on:
  pull_request:
    types: [opened, edited, synchronize, reopened]
permissions:
  contents: read
  pull-requests: read
  issues: read
jobs:
  closing-issues:
    name: Closing Issues
    runs-on: ubuntu-latest
    steps:
      - uses: arcorbis/actions/closing-issues@closing-issues-vX.Y.Z
```

GitHub links an issue to a pull request by `Closes #N` only when the base is the default branch, so a project's built-in workflow does not move the issues of a stacked pull request or of a pull request into a project branch. `move-to-review` reads the closing keywords of the body with the parser of `closing-issues`, for any base branch, and sets the status field of each open issue of the organization to the option `status-option` (default `In review`) in every project that holds it. It skips a draft and a closed issue, and lists each issue, its project and its status before in the job summary. The App needs the organization permission Projects, read and write, and the repository permission Issues, read, on the repositories of the issues; the token covers only those repositories.

```yaml
name: Move to review
on:
  pull_request:
    types: [opened, reopened, edited, ready_for_review]
permissions: {}
jobs:
  move-to-review:
    name: move-to-review
    if: github.event.pull_request.head.repo.full_name == github.repository
    runs-on: ubuntu-latest
    steps:
      - uses: arcorbis/actions/move-to-review@move-to-review-vX.Y.Z
        with:
          client-id: ${{ vars.PROJECT_APP_CLIENT_ID }}
          private-key: ${{ secrets.PROJECT_APP_PRIVATE_KEY }}
```

`delete-merged-branch`, `scan-for-secrets` and `semgrep` serve the private repositories of the organization, which have no ruleset, secret scanning or code scanning on GitHub Free.

The automatic deletion of head branches stays off in such a repository, because without a ruleset it would delete the development branch, the head of every promotion pull request. `delete-merged-branch` deletes the head branch of a merged pull request instead. It keeps the branches of `kept-branches` (default `["main", "develop"]`), the `release-please--` branches, a branch of another repository and a branch that an open pull request is based on, since deleting that base would close the pull request.

```yaml
name: Delete merged branch
on:
  pull_request:
    types: [closed]
permissions: {}
jobs:
  delete:
    name: delete-merged-branch
    if: github.event.pull_request.merged
    runs-on: ubuntu-latest
    permissions:
      contents: write
      pull-requests: read
    steps:
      - uses: arcorbis/actions/delete-merged-branch@delete-merged-branch-vX.Y.Z
```

`scan-for-secrets` and `semgrep` read their keys from Bitwarden Secrets Manager. A project `ci-tools` holds `GITLEAKS_LICENSE` and `SEMGREP_APP_TOKEN`, and a machine account reads that project only. An organization secret does not reach a private repository on GitHub Free, so each private repository holds the machine account's access token in the secret `BWS_CI_TOKEN`, and the Bitwarden secret IDs in the variables `CI_BWS_GITLEAKS_LICENSE_ID` and `CI_BWS_SEMGREP_APP_TOKEN_ID`. `scan-for-secrets` runs gitleaks over the history that the caller checked out with `fetch-depth: 0`. `semgrep` runs `semgrep ci` over the checked-out repository. Without a token or a secret ID, it runs `semgrep scan` with the public rules of `p/default`, reports to no Semgrep organization and fails on a finding; `semgrep ci` without a token scans nothing and succeeds.

```yaml
name: Security
on:
  pull_request:
  schedule:
    - cron: 3 14 * * *
  workflow_dispatch:
permissions: {}
jobs:
  secrets:
    name: scan-for-secrets
    if: github.event_name == 'pull_request'
    runs-on: ubuntu-latest
    permissions:
      contents: read
      pull-requests: read
    steps:
      - uses: actions/checkout@v7.0.1
        with:
          fetch-depth: 0
          persist-credentials: false
      - uses: arcorbis/actions/scan-for-secrets@scan-for-secrets-vX.Y.Z
        with:
          bws-access-token: ${{ secrets.BWS_CI_TOKEN }}
          gitleaks-license-id: ${{ vars.CI_BWS_GITLEAKS_LICENSE_ID }}
  semgrep:
    name: semgrep
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - uses: actions/checkout@v7.0.1
        with:
          fetch-depth: 0
          persist-credentials: false
      - uses: arcorbis/actions/semgrep@semgrep-vX.Y.Z
        with:
          bws-access-token: ${{ secrets.BWS_CI_TOKEN }}
          app-token-id: ${{ vars.CI_BWS_SEMGREP_APP_TOKEN_ID }}
```

The release actions are plain JavaScript that Node runs as is: `merge-release/merge-release.js`, `release/release.js`, `closing-issues/closing-issues.js`, `move-to-review/move-to-review.js` and `delete-merged-branch/delete-merged-branch.js`. There is no build step. The shell steps of `lock-uv`, `merge-back` and `semgrep` run `node`, which the runner provides.

## Log lines

Each event writes readable text and one JSON line that follows the OpenTelemetry log data model and the `logging` skill of `arcorbis-observability`. The GitHub page shows the text, as a plain line, a warning or an error annotation, and a folded group titled `Log lines` holds the JSON lines for a collector.

A JavaScript action records its events through `logging/logging.js` and writes the group once, at the end of the step, failure included. A shell step runs `node "$GITHUB_ACTION_PATH/../logging/emit.js"` once per event:

```bash
node "$GITHUB_ACTION_PATH/../logging/emit.js" --action merge-back --level INFO --event merge_back.merged \
  --body "release branch merged back" --text "Merged main into develop." \
  --int merge_back.attempt.count=1 vcs.ref.head.name=main vcs.ref.base.name=develop
```

`--int key=value` writes an integer, `key=value` a string, and `--title` the title of a warning or error annotation. An event without `--text` writes no text: an action that fails shows the error itself.

The resource holds `service.namespace` `arcorbis-actions`, `service.name` the action directory, `service.version` the tag the caller pinned (`ACTION_REF`, set from `github.action_ref` in each action's `env`), `deployment.environment.name` `ci`, a random `service.instance.id` and `process.pid`. Every line carries `vcs.repository.name`, `cicd.pipeline.name`, `cicd.pipeline.run.id` and `cicd.pipeline.task.name`. A failure adds `error.type`, `exception.type`, `exception.stacktrace` with paths relative to this repository, `http.response.status_code` for an API error, and `exception.message` only for a `SafeError`. A warning or an error from a script adds `code.function.name`, `code.file.path` and `code.line.number`. A value that looks like a token, a credential, an e-mail address or a home path is left out.

| Event | Level | Attributes | Action |
|---|---|---|---|
| `branch.deleted` | INFO | `vcs.change.id`, `vcs.ref.head.name` | `delete-merged-branch` |
| `branch.kept` | INFO | `vcs.change.id`, `vcs.ref.head.name`, `branch.kept.reason`: `not_merged`, `other_repository`, `kept` or `stacked` | `delete-merged-branch` |
| `branch.delete.failed` | ERROR | `vcs.change.id`, `vcs.ref.head.name`, failure | `delete-merged-branch` |
| `closing_issues.checked` | INFO | `vcs.change.id`, `vcs.ref.head.name`, `vcs.ref.base.name`, `closing_issues.result`: `complete`, `missing` or `other_base`, `closing_issues.count`, `closing_issues.missing.count` | `closing-issues` |
| `closing_issues.check.failed` | ERROR | `vcs.change.id`, failure | `closing-issues` |
| `move_to_review.skipped` | INFO | `vcs.change.id`, `move_to_review.skipped.reason`: `draft` or `no_issue` | `move-to-review` |
| `issue.moved` | INFO | `vcs.change.id`, `issue.repository.name`, `issue.number`, `issue.project.title`, `issue.previous_status`, `issue.status` | `move-to-review` |
| `issue.move.failed` | WARN | `vcs.change.id`, `issue.repository.name`, `issue.number`, failure | `move-to-review` |
| `move_to_review.failed` | ERROR | `vcs.change.id`, failure | `move-to-review` |
| `release.created` | INFO | `release.count`, `release.tag_names` | `release` |
| `release.pull_request.updated` | INFO | `vcs.change.id`, `vcs.ref.head.name` | `release` |
| `release.read.failed` | ERROR | failure | `release` |
| `release.merged` | INFO | `vcs.change.id`, `vcs.ref.head.revision`, `release.merge.method`, `release.required_checks.count` | `merge-release` |
| `release.merge.failed` | ERROR | `vcs.change.id`, failure | `merge-release` |
| `uv_lock.unchanged` | INFO | `vcs.change.id`, `vcs.ref.head.name` | `lock-uv` |
| `uv_lock.pushed` | INFO | `vcs.change.id`, `vcs.ref.head.name` | `lock-uv` |
| `uv_lock.refused` | ERROR | `vcs.change.id` | `lock-uv` |
| `merge_back.merged` | INFO | `vcs.ref.head.name`, `vcs.ref.base.name`, `merge_back.attempt.count` | `merge-back` |
| `merge_back.skipped` | INFO | `vcs.ref.head.name`, `vcs.ref.base.name` | `merge-back` |
| `merge_back.retried` | WARN | `vcs.ref.head.name`, `vcs.ref.base.name`, `merge_back.attempt.count` | `merge-back` |
| `merge_back.conflicted` | ERROR | `vcs.ref.head.name`, `vcs.ref.base.name`, `merge_back.conflict.count` | `merge-back` |
| `merge_back.failed` | ERROR | `vcs.ref.head.name`, `vcs.ref.base.name` | `merge-back` |
| `merge_back.push.refused` | ERROR | `vcs.ref.head.name`, `vcs.ref.base.name` | `merge-back` |
| `merge_back.exhausted` | ERROR | `vcs.ref.head.name`, `vcs.ref.base.name`, `merge_back.attempt.count` | `merge-back` |
| `semgrep.public_rules` | WARN | `semgrep.config` | `semgrep` |

In `merge-back`, `vcs.ref.head.name` is the released branch and `vcs.ref.base.name` the branch it merges into. The text of `merge_back.conflicted` lists the conflicting files; the line holds their count only.
