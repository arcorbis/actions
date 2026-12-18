#!/usr/bin/env bash
set -euo pipefail
exec uvx semgrep==1.189.0 "$@"
