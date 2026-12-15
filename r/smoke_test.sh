#!/usr/bin/env bash
# Smoke test for the tessera R runner: sends ping + describe, expects two
# JSON response lines on stdout.
set -euo pipefail
cd "$(dirname "$0")/.."

printf '%s\n' \
  '{"id":1,"method":"ping","params":{}}' \
  '{"id":2,"method":"describe","params":{"x":[1,2,3,4]}}' \
  | Rscript r/tessera.R