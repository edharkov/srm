#!/bin/sh
# Collects the static UI in one folder: API_URL=https://api.example.com ./build-ui.sh dist
set -eu
cd "$(dirname "$0")"
out=${1:?usage: API_URL=https://... ./build-ui.sh <folder>}
url=$(printf %s "${API_URL:-}" | sed 's:/*$::')
# A GitHub Pages site is HTTPS, and browsers refuse to call plain HTTP from it.
printf %s "$url" | grep -Eq '^(https://|http://localhost(:|$))[A-Za-z0-9.:-]*$' || {
  echo "Set API_URL to the API's https:// address, without a path" >&2; exit 1; }
mkdir -p "$out"
cp -R public/. shared/rules.js "$out"/
chmod -R a+rX "$out"
printf "window.API_URL = '%s';\n" "$url" > "$out/config.js"
