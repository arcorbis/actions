# Master flow

What the CI of a repository of the organization looks like: one workflow, `.github/workflows/ci.yml`, for the pull requests, the pushes and the manual runs. It detects what changed, checks it, deploys it when the repository deploys, and sums up the run.

```mermaid
flowchart LR
  pr(["Pull request"]) --> detect
  push(["Push to main"]) --> detect
  manual(["Manual run"]) --> detect
  detect["Detect changes"] -- "units" --> check["Check …"]
  detect --> scan["Scan for secrets<br/>Scan for vulnerabilities"]
  check -- "pull request" --> plan["Plan …"]
  check -- "main" --> deploy["Deploy …"]
  check --> result["Result"]
  scan --> result
  plan --> result
  deploy --> result

  classDef sharedNode fill:#ECE8FD,stroke:#4B2BD6,color:#14233D
  classDef eventNode fill:#F8EDD3,stroke:#B98A3C,color:#14233D
  class detect,check,scan,plan,deploy,result sharedNode
  class pr,push,manual eventNode
```

## Jobs

| Job | Runs | Does |
|---|---|---|
| `Detect changes` | always | `detect-changes` gives the units that the change concerns. On a private repository it holds the only fork guard |
| `Check …` | its units changed | format, lint, types, tests. No credential |
| `Plan …` | pull request, its units changed | plans with a read-only credential |
| `Deploy …` | `main`, its units changed, after its checks | plans, then applies that plan |
| `Scan for secrets`, `Scan for vulnerabilities` | always | the scans of the organization |
| `Result` | always | `job-results`: fails when `Detect changes` did not succeed, or when any job failed or was cancelled |

A job is named after what it does: a verb, then its object, with the unit in parentheses, such as `Check Terraform (workplace)`. A public repository whose ruleset requires `ci` keeps that name for the last job.

## Units

`.github/units.json` lists the parts of the repository by kind. A new part is one line there, not a new workflow.

```json
{
  "terraform": [{ "name": "workplace", "dir": "workplace" }],
  "scripts": [{ "name": "deploy", "paths": ["scripts/", "package.json"] }]
}
```

- A unit covers its `dir`, or its `paths`. A path that ends with `/` is a directory.
- `paths` names every file that can change the result. A test that reads `README.md` needs `README.md` there.
- A manual run, a new branch, or a change to `ci.yml` or to `units.json` selects every unit.

## Rules

| Rule | Reason |
|---|---|
| One workflow file for the checks and the deployment | A deployment waits for the checks of its own commit |
| The checks run again on `main` | Two green pull requests can break together, and a private repository has no ruleset on GitHub Free |
| `concurrency` of the workflow: a new commit replaces the run of its pull request, and runs of `main` have a group each | GitHub keeps one waiting run per group. A second push would drop the first one and its deployment |
| `concurrency` of a deployment job: one group per target, `cancel-in-progress: false` | Two deployments never overlap, and none stops halfway |
| `if: always()` on `Result` | A skipped required check counts as passed |
| No expression in the name of a matrix job; the matrix holds plain names | A skipped matrix job shows its raw expression. GitHub adds the value in parentheses by itself |
| A deployment signs in through federation, for this file, on `main` | No stored key, and no other workflow gets the credential |
| `permissions: contents: read` at the top; each job adds its own | A compromised step reaches little |
| `timeout-minutes` on each job | A stuck job holds a shared runner |

```yaml
concurrency:
  group: ci-${{ github.event_name == 'pull_request' && github.ref || github.run_id }}
  cancel-in-progress: true
```

## Deployment

| Case | Trigger |
|---|---|
| Default | every merge into `main` |
| A repository that holds the access of the others | the manual run of the owner, with an input `apply` that is off by default |
| A target that is not adopted yet | its unit stays out of the list of deployed units until its first import |

- The manual run plans, and applies only with `apply`.
- A trust condition that accepts the first attempt only refuses a re-run. A new manual run replaces it.
- A change outside the repository, such as an output of another state, changes no file here. The manual run applies it.

## Nightly comparison

`nightly.yml` of `arcorbis/system-tests` assembles the blocks of the night. One of them per repository compares the reality with the code, on the PC, and changes nothing. A setting changed by hand shows the next morning, and so does a merge that nobody applied.

- The job of a repository is in its own `.github/workflows/compare.yml`, whose only trigger is `workflow_call`. It plans, then fails when the plan has changes.
- `repository_dispatch` needs an App that writes the code of the repository, and `workflow_dispatch` one that manages its runs. A call needs neither, and gives one run with every result.
- A called workflow gets the token and the variables of its caller. `$/.github/actions/source` copies the code of the repository, and `arcorbis-repos` sets the variables on `system-tests`.
- The credential trusts `job_workflow_ref`, the file `compare.yml` on `main`, and reads only when the service allows it.
- The repository is `callable` in `arcorbis-repos`: the private repositories of the organization may call its workflows.
- `nightly-issue` opens one issue in `system-tests`, and closes it once a night passes.

## What stays apart

| Workflow | Reason |
|---|---|
| Release | it follows the release pull request, and its federation policies name its file |
| `move-to-review`, `closing-issues` | they react to an edit of the description, and would replace the result of the checks |
| `add-to-project` | it reacts to issues |
| `compare` | `system-tests` calls it, and its credentials trust its file |
| A scheduled job, such as a renewal or a daily scan | it has its own trigger and credentials |

## New repository

1. Write `.github/units.json`.
2. Copy `ci.yml` from the closest repository: `system-tests` for checks only, `doppler-infra` for one Terraform root, `cloudflare-infra` for several roots, `action-runner-scaler` for a public repository.
3. For a deployment, add the federation condition first: repository, `ci.yml`, `main`, events.
4. Open the pull request: it changes the flow, so it runs every check.
5. Merge, then read the first run of `main`: the deployment plans no change.
