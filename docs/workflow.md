# Workflow

Overrides of this repository. Every other value is the default of the `arcorbis-workflow` plugin (`docs/workflow-defaults.md` of `arcorbis/claude-plugins`), with the values of the kind `config`.

## Project

| Key | Value |
|---|---|
| Project URL | https://github.com/orgs/arcorbis/projects/3 |

## Repository

| Key | Value |
|---|---|
| Kind | `config` |

## Issue forms

| Key | Value |
|---|---|
| Forms directory | `.github/ISSUE_TEMPLATE/` of `arcorbis/.github` |

## Agents

| Key | Value |
|---|---|
| Gate command | the `ci` check: actionlint and `uvx zizmor==1.33.1 --offline .`; the actions are plain JavaScript run as they are, with no build step |
