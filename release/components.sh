#!/usr/bin/env bash
set -euo pipefail

components=$(jq -ce '
  . as $outputs
  | (try (.paths_released | fromjson) catch null) as $paths
  | if ($paths | type != "array" or any(.[]; type != "string" or length == 0))
    then error("Invalid Release Please paths_released output")
    else reduce $paths[] as $path ({};
      (if $path == "." then "" else $path + "--" end) as $prefix
      | $outputs[$prefix + "tag_name"] as $tag
      | $outputs[$prefix + "sha"] as $sha
      | if ($tag | type != "string" or length == 0)
           or ($sha | type != "string" or (test("^[0-9a-f]{40}$") | not))
        then error("Missing or invalid release metadata for " + ($path | @json))
        else .[$path] = {tag_name: $tag, sha: $sha}
        end)
    end
' <<< "$RELEASE_OUTPUTS")
printf 'components=%s\n' "$components" >> "$GITHUB_OUTPUT"
