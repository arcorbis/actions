# actions

Shared composite actions and reusable workflows for the projects of the arcorbis organization. A caller pins each one by its own release tag and passes its own `runs-on`. Every other action a workflow uses is pinned by tag too. The repository is public and holds no secret.

Each action is a Release Please package of its own. Its tag is `<action>-vX.Y.Z`, for example `move-to-review-v1.4.1`, and it changes only when a file under the action's directory changes. A caller pins an action by its own tag, `arcorbis/actions/move-to-review@move-to-review-vX.Y.Z`. The repository itself does not release. `move-to-review` runs the parser of `closing-issues/closing-issues.js`: a change to that parser also touches `move-to-review/`, so that both actions release.

| Action | Does |
|---|---|
| `release` | Opens or updates the release pull request, or publishes the release, with a GitHub App token so the pull request runs its checks. |
| `lock-uv` | Writes the version of the release pull request into `uv.lock` of a Python project and pushes it with the App token, so the checks run again. |
| `merge-release` | Waits for every check of the release pull request to pass, then merges it at the head the checks ran on. |
| `merge-back` | Merges the released branch back into the development branch and pushes it with the App token. |
| `add-to-project` | Adds the issue of the event to an organization project, with a GitHub App token. A project's built-in auto-add serves one repository only. |
| `closing-issues` | Fails a pull request into the default branch when its body does not name every issue closed by the pull requests merged into its head branch. |
| `move-to-review` | Sets to In review each open issue that the body of a pull request closes, on any base branch, with a GitHub App token. Its milestone and epic move to In progress when they have not started, if they live in the repository of the issue. |
| `delete-merged-branch` | Deletes the head branch of a merged pull request, unless a kept branch, a release branch or an open pull request needs it. |
| `scan-for-secrets` | Runs gitleaks over the checked-out history. |
| `semgrep` | Runs `semgrep ci` over the checked-out repository, or `semgrep scan` with public rules when it has no token. |
| `terraform-plan` | Installs Terraform, authenticates to Google through workload identity federation, passes Secret Manager secrets to Terraform as environment variables, and plans one root with a summary and a fingerprint. The native plan output is printed in a collapsed group of the job log. |
| `terraform-apply` | Runs the steps of `terraform-plan`, then applies the plan when its fingerprint is the fingerprint of the reviewed plan. The native plan and apply outputs are printed in collapsed groups of the job log. Tokens and checks stay in the calling workflow. |
| `detect-changes` | First job of a master flow: gives the mode of the run and the units that the change concerns. |
| `job-results` | Last job of a master flow: fails when a required job did not succeed, or when any job failed or was cancelled. |
| `nightly-issue` | After a nightly run: opens one issue when it fails, adds to it while it fails, and closes it when it passes. |

The board Worker of `arcorbis/cloudflare-infra` does the work of `add-to-project` and `move-to-review` from the webhook of the GitHub App. No repository of the organization needs these two actions once `budget` stops using them.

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
  moveToReview -- "Status In review,<br/>parents In progress" --> board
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
| `.github/workflows/release.yml` | This repository's own release: `release`, `merge-release` and `merge-back` from the working tree |
| `.github/workflows/ci.yml` | Checks of this repository |
| `docs/master-flow.md` | What the CI of a repository looks like |
| `docs/workflow.md` | Overrides of the shared workflow |

With the default `required-checks: '[]'`, `merge-release` starts watching once the first check appears and uses the release App's existing administrator merge.

The job that calls `merge-release` grants `pull-requests`, `checks` and `statuses` read to the workflow token, which reads the checks; the App token only merges.

Callers with checks that start in a separate workflow set `required-checks` to a JSON array of unique GitHub Actions job names, for example `'["Check the API release contract"]'`. Every named check must succeed on the current release PR head. Missing checks and in-progress attempts wait up to `required-checks-timeout-seconds` (default 1800). A terminal unsuccessful check or changed head ends the attempt. The job timeout also limits the ordinary PR check watch.

A named-check merge submits the checked head SHA to GitHub. GitHub applies the branch rules to the merge App. The App must have Contents write and be subject to the rules that the caller expects GitHub to enforce, including the required checks. GitHub may refuse the merge if another review is required or the rules require a merge queue.

`release` exports `released-components`, a JSON object keyed by Release Please component path. Each value contains `tag_name` and `sha` for the release. The root path is `.`. An empty object means that Release Please created no releases in that run. `release-created`, `tag-name` and `pull-request-number` remain available.

The actions that take `client-id` and `private-key` accept two ways to sign in as the GitHub App:

| Way | The caller gives | The App needs |
|---|---|---|
| Private key | `client-id` and `private-key` | nothing more |
| Workload federation | `client-id` only, and `id-token: write` in the permissions of the job | to be private to the organization, with one federation policy for the calling workflow file, its branch and its events |

A policy matches the workflow that started the run, never this repository. A `pull_request` run matches no policy, because its ref is not a branch, so `move-to-review` keeps the private key.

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

`scan-for-secrets` and `semgrep` read their keys from Google Secret Manager through GitHub OIDC, with no stored credential. The secret `ci-scan` holds the keys as one JSON object, `gitleaks_license` and `semgrep_app_token`; inputs override the secret and the keys. A missing `gitleaks_license` fails the scan; a missing `semgrep_app_token` runs the public-rules scan. Each key is masked before it is used. Each private repository holds the Workload Identity provider in the variable `CI_WIF_PROVIDER` and the project in `CI_GCP_PROJECT`, and the calling job grants `id-token: write`. Each action removes the Google credential file before it scans. `scan-for-secrets` runs gitleaks over the history that the caller checked out with `fetch-depth: 0`. `semgrep` runs `semgrep ci` over the checked-out repository. Without a provider, it runs `semgrep scan` with the public rules of `p/default`, reports to no Semgrep organization and fails on a finding; `semgrep ci` without a token scans nothing and succeeds.

`semgrep` gives git the job token for the time of the scan, because `semgrep ci` fetches the base of a pull request. The checkout needs no persisted credentials and the job needs `contents: read`.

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
      id-token: write
      pull-requests: read
    steps:
      - uses: actions/checkout@v7.0.1
        with:
          fetch-depth: 0
          persist-credentials: false
      - uses: arcorbis/actions/scan-for-secrets@scan-for-secrets-vX.Y.Z
        with:
          workload-identity-provider: ${{ vars.CI_WIF_PROVIDER }}
          project-id: ${{ vars.CI_GCP_PROJECT }}
  vulnerabilities:
    name: Scan for vulnerabilities
    runs-on: ubuntu-latest
    permissions:
      contents: read
      id-token: write
    steps:
      - uses: actions/checkout@v7.0.1
        with:
          fetch-depth: 0
          persist-credentials: false
      - uses: arcorbis/actions/semgrep@semgrep-vX.Y.Z
        with:
          workload-identity-provider: ${{ vars.CI_WIF_PROVIDER }}
          project-id: ${{ vars.CI_GCP_PROJECT }}
```

The release actions are plain JavaScript that Node runs as is: `merge-release/merge-release.js`, `release/release.js`, `closing-issues/closing-issues.js`, `move-to-review/move-to-review.js` and `delete-merged-branch/delete-merged-branch.js`. There is no build step.

`detect-changes` and `job-results` are the first and the last job of a master flow: one workflow for the pull requests, the pushes and the manual runs of a repository. [`docs/master-flow.md`](docs/master-flow.md) says what such a workflow looks like. `.github/units.json` lists the units of the repository by kind. A unit has a `name`, and a `dir` or a list of `paths`; a path that ends with `/` covers a directory. Any other key is returned as it is.

```json
{ "terraform": [{ "name": "workplace", "dir": "workplace" }] }
```

A pull request is compared with its base and a push with its previous commit. A manual run, a new branch, or a change to the units file or to the calling workflow selects every unit. `changed` is `true` only when the files of the unit changed. The caller checks out with `fetch-depth: 0`.

```yaml
jobs:
  detect:
    name: Detect changes
    runs-on: ubuntu-latest
    outputs:
      mode: ${{ steps.detect.outputs.mode }}
      units: ${{ steps.detect.outputs.units }}
    steps:
      - uses: actions/checkout@v7.0.1
        with:
          fetch-depth: 0
          persist-credentials: false
      - id: detect
        uses: arcorbis/actions/detect-changes@detect-changes-vX.Y.Z
  terraform:
    name: Check Terraform
    needs: detect
    if: fromJSON(needs.detect.outputs.units).terraform[0] != null
    strategy:
      matrix:
        unit: ${{ fromJSON(needs.detect.outputs.units).terraform }}
  result:
    name: Result
    if: always()
    needs: [detect, terraform]
    runs-on: ubuntu-latest
    steps:
      - uses: arcorbis/actions/job-results@job-results-vX.Y.Z
        with:
          needs: ${{ toJSON(needs) }}
```
