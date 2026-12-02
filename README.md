# actions

Shared composite actions and reusable workflows for the projects of the arcorbis organization. A caller pins each one by its release tag (`vX.Y.Z`) and passes its own `runs-on`. Every other action a workflow uses is pinned by tag too. The repository is public and holds no secret.

| Action | Does |
|---|---|
| `release` | Opens or updates the release pull request, or publishes the release, with a GitHub App token so the pull request runs its checks. |
| `lock-uv` | Writes the version of the release pull request into `uv.lock` of a Python project and pushes it with the App token, so the checks run again. |
| `merge-release` | Waits for every check of the release pull request to pass, then merges it at the head the checks ran on. |
| `add-to-project` | Adds the issue of the event to an organization project, with a GitHub App token. A project's built-in auto-add serves one repository only. |

The App that owns the release is a bypass actor of the rules of `main`, so the release pull request needs no review. The checks stay the gate: `merge-release` merges only after they pass.

The job that calls `merge-release` grants `pull-requests`, `checks` and `statuses` read to the workflow token, which reads the checks; the App token only merges.

The App behind `add-to-project` needs the organization permission Projects, read and write, and the repository permission Issues, read. A caller runs it on `issues` events and passes the project URL, the variable `PROJECT_APP_CLIENT_ID` and the secret `PROJECT_APP_PRIVATE_KEY`.
