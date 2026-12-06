#!/usr/bin/env bash
set -euo pipefail

export GH_TOKEN="$CHECKS_TOKEN"

read_head() {
  gh pr view "$PULL_REQUEST" --json headRefOid --jq .headRefOid
}

require_same_head() {
  if [[ $(read_head) != "$head" ]]; then
    printf 'Release pull request %s head changed from %s.\n' "$PULL_REQUEST" "$head" >&2
    exit 1
  fi
}

required_check_results() {
  gh api --paginate --slurp "repos/$GH_REPO/commits/$head/check-runs?filter=all&per_page=100" |
    jq -c --arg head "$head" --argjson required "$REQUIRED_CHECKS_JSON" '
      [.[].check_runs[]
        | select(.head_sha == $head and .app.slug == "github-actions")] as $runs
      | [$required[] as $name
          | ($runs | map(select(.name == $name)) | max_by(.id)) as $run
          | {name: $name, result: (
               if $run == null then "missing"
               elif $run.status != "completed" then "pending"
               else $run.conclusion // "unknown"
               end)}]
    '
}

wait_for_required_checks() {
  local checks failed
  while true; do
    require_same_head
    checks=$(required_check_results)
    failed=$(jq -c 'map(select(.result != "success" and .result != "missing" and .result != "pending"))' <<< "$checks")
    if [[ "$failed" != "[]" ]]; then
      printf 'Required release checks failed on %s. %s\n' "$head" "$failed" >&2
      exit 1
    fi
    if jq -e 'all(.[]; .result == "success")' <<< "$checks" >/dev/null; then
      return
    fi
    if (( SECONDS >= deadline )); then
      printf 'Timed out waiting for required release checks on %s. %s\n' "$head" "$checks" >&2
      exit 1
    fi
    sleep 10
  done
}

if ! jq -e 'type == "array" and all(.[]; type == "string" and length > 0)' <<< "$REQUIRED_CHECKS_JSON" >/dev/null; then
  printf 'required-checks must be a JSON array of nonempty check names.\n' >&2
  exit 1
fi
if [[ ! $START_TIMEOUT =~ ^[0-9]{1,5}$ || ! $REQUIRED_CHECKS_TIMEOUT =~ ^[0-9]{1,5}$ ]]; then
  printf 'Check timeouts must be integers between 0 and 99999 seconds.\n' >&2
  exit 1
fi

head=$(read_head)
if ! jq -e 'length > 0' <<< "$REQUIRED_CHECKS_JSON" >/dev/null; then
  deadline=$((SECONDS + 10#$START_TIMEOUT))
  until [[ -n $(gh pr checks "$PULL_REQUEST" --json name --jq '.[].name' 2>/dev/null || true) ]]; do
    if (( SECONDS >= deadline )); then
      printf 'No check started for pull request %s.\n' "$PULL_REQUEST" >&2
      exit 1
    fi
    sleep 10
  done
  gh pr checks "$PULL_REQUEST" --watch --fail-fast --interval 30
  GH_TOKEN="$MERGE_TOKEN" gh pr merge "$PULL_REQUEST" "--$MERGE_METHOD" --admin --match-head-commit "$head"
  exit
fi

deadline=$((SECONDS + 10#$REQUIRED_CHECKS_TIMEOUT))
wait_for_required_checks
gh pr checks "$PULL_REQUEST" --watch --fail-fast --interval 30
wait_for_required_checks
GH_TOKEN="$MERGE_TOKEN" gh api --method PUT "repos/$GH_REPO/pulls/$PULL_REQUEST/merge" \
  -f "sha=$head" -f "merge_method=$MERGE_METHOD" |
  jq -e 'if .merged == true then . else error(.message // "GitHub did not merge the release pull request") end'
