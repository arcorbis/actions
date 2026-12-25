#!/usr/bin/env bash
# Keeps one issue for the nightly run of a repository: open while the run fails, closed once it passes.
#
# Input: GH_TOKEN, GH_REPO, RESULT, TITLE, BODY, ASSIGNEE, and RUN, the address of the run
set -euo pipefail

open_issue() {
  gh issue list --state open --limit 500 --json number,title |
    jq --raw-output --arg title "$TITLE" '[.[] | select(.title == $title).number] | first // empty'
}

number=$(open_issue)

if [ "$RESULT" = success ]; then
  [ -z "$number" ] || gh issue close "$number" --comment "It passes again: $RUN"
elif [ -n "$number" ]; then
  gh issue comment "$number" --body "It failed again: $RUN"
else
  gh issue create --title "$TITLE" --assignee "$ASSIGNEE" --body "$BODY"$'\n\n'"$RUN"
fi
