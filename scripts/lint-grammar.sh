#!/usr/bin/env bash
# Grammar and spelling (LanguageTool, through ltex-cli-plus) over the docs we write. Used by
# CI and by hand, so both run the same thing. Needs Docker: the image carries its own JDK.
# ltex-cli-plus exits 3 on findings, so any non-zero is a failure.
set -euo pipefail
cd "$(dirname "$0")/.."

# The one place the image is pinned, by tag and digest, in a file Dependabot reads.
LTEX_IMAGE=$(grep -oE -m 1 'ghcr\.io/alrayyes/ltex-cli-plus:[^[:space:]]+@sha256:[0-9a-f]{64}' .github/ltex/Dockerfile) || true
if [ -z "$LTEX_IMAGE" ]; then
  echo "no ltex-cli-plus image in .github/ltex/Dockerfile" >&2
  exit 1
fi
FILES=("${@:-README.md CONTRIBUTING.md SECURITY.md}")
read -ra FILES <<<"${FILES[*]}"

docker run --rm --user "$(id -u):$(id -g)" -v "$PWD:/work" -w /work "$LTEX_IMAGE" \
  --client-configuration=.ltex.json "${FILES[@]}"
