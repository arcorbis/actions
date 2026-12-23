# Repository rules

## Git

- Identity: an agent commits as `timothee-auffret-agent <334377294+timothee-auffret-agent@users.noreply.github.com>`; the owner commits as `Timothée Auffret <98650963+timothee-auffret@users.noreply.github.com>`. Author equals committer. An agent checks `git config --get user.email` before its first commit.
- Every agent commit ends with the trailer `Co-authored-by: Timothée Auffret <98650963+timothee-auffret@users.noreply.github.com>`.
- Conventional Commits in English: `type(scope): subject`, imperative, lower case, no final period. The body states what was wrong, then what changed; it is written to a file and passed with `-F`.
- `develop` and `main` accept pull requests only. A pull request merges when `ci` is green and the owner approved it. A ruleset rejects a commit whose message is not a Conventional Commit: the squash merge takes the subject of the single commit, or the pull request title when there are several, and the title follows the same form. `develop` merges into `main` by a merge commit, never squashed; release-please reads each commit and releases from `main`.
- Only collaborators open pull requests and issues. Fork pull-request workflows need approval.
- A release tag, `v*` or `*-v*`, is never moved or deleted.
- No test files: this repository holds configuration as code. A script is tried by hand, and the trial stays outside the repository.

## Prose

Short, plain declarative sentences. No narration, no metaphor, no first or second person, no history.

## Secrets

- No secret, token, key, host name or address in the repository, an image, a log or a command line.
- A configuration file with a secret is passed by path and mounted read-only.

## Public repository

- A workflow of this repository never runs on a self-hosted runner.
- A caller pins an action of this repository by its own release tag, `<action>-vX.Y.Z`. A release tag is never moved or deleted, and there is no floating major tag. Every other action is pinned by tag; zizmor enforces it (`ref-pin`).
