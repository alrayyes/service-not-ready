#!/usr/bin/env bash
# Vale over the docs we write. Used by CI and by hand, so both run the same thing.
# scripts/vale.sh runs Vale from its pinned image (needs Docker).
set -euo pipefail
cd "$(dirname "$0")/.."

if [ "$#" -eq 0 ]; then
  set -- README.md CONTRIBUTING.md SECURITY.md
fi

exec ./scripts/vale.sh "$@"
