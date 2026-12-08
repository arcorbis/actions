# actions

Shared composite actions and reusable workflows for the projects of the arcorbis organization. A caller pins each one by its release tag (`vX.Y.Z`) and passes its own `runs-on`. Every other action a workflow uses is pinned by tag too. The repository is public and holds no secret.

| Action | Does |
|---|---|
| `release` | Opens or updates the release pull request, or publishes the release, with a GitHub App token so the pull request runs its checks. |
| `lock-uv` | Writes the version of the release pull request into `uv.lock` of a Python project and pushes it with the App token, so the checks run again. |
| `merge-release` | Waits for every check of the release pull request to pass, then merges it at the head the checks ran on. |
| `merge-back` | Merges the released branch back into the development branch and pushes it with the App token. |
| `add-to-project` | Adds the issue of the event to an organization project, with a GitHub App token. A project's built-in auto-add serves one repository only. |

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
    - uses: arcorbis/actions/merge-back@v1.2.0
      with:
        client-id: ${{ vars.RELEASE_APP_CLIENT_ID }}
        private-key: ${{ secrets.RELEASE_APP_PRIVATE_KEY }}
```

The job named in `needs` exports `release-created` from the outputs of `release`.

The App behind `add-to-project` needs the organization permission Projects, read and write, and the repository permission Issues, read. A caller runs it on `issues` events and passes the project URL, the variable `PROJECT_APP_CLIENT_ID` and the secret `PROJECT_APP_PRIVATE_KEY`.

The release actions are plain JavaScript that Node runs as is: `merge-release/merge-release.js` and `release/release.js`. There is no build step. `npm test` runs the offline tests in `test/` with the Node test runner.
