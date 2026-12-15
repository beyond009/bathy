#!/usr/bin/env bash
# Publish the package in the current directory unless its version is already on npm.
# prepublishOnly runs the package's checks and build first.
set -euo pipefail
name=$(node -p "require('./package.json').name")
version=$(node -p "require('./package.json').version")
if npm view "$name@$version" version >/dev/null 2>&1; then
  echo "$name@$version is already on npm: skipped"
  exit 0
fi
npm publish --provenance --access public
