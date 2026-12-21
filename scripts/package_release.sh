#!/usr/bin/env bash
# Build GitHub release archives into ./release:
#   wireless-planner-<version>-src.tar.gz     source only (what a git tag would contain)
#   wireless-planner-<version>-bundle.tar.gz  source + prebuilt frontend (run with Python only)
#   SHA256SUMS
# Only an allow-list of project paths is packaged, so local data (data/), editor settings
# (.claude/), .env files and dependencies can never end up in an archive.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
VERSION="${1:-$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' frontend/package.json | head -1)}"
NAME="wireless-planner-${VERSION}"
OUT="$ROOT/release"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT

INCLUDE=(README.md LICENSE CHANGELOG.md .env.example .gitignore .dockerignore Dockerfile docker-compose.yml
         .github backend db docs frontend shared scripts)
EXCLUDES=(--exclude=node_modules --exclude=.venv --exclude=__pycache__ --exclude=.pytest_cache --exclude='*.pyc'
          --exclude='*.tsbuildinfo' --exclude=frontend/dist --exclude=.env --exclude=.claude --exclude=data)

mkdir -p "$STAGE/$NAME"
tar "${EXCLUDES[@]}" -cf - "${INCLUDE[@]}" | tar -xf - -C "$STAGE/$NAME"

# --- privacy gate: absolute home paths or e-mail addresses (other than placeholders) fail the build
if grep -rInE '(/home/[A-Za-z0-9._-]+|/Users/[A-Za-z0-9._-]+|C:\\Users\\)' "$STAGE/$NAME" ; then
  echo "ERROR: absolute user paths found in the release (see above)" >&2; exit 1
fi
if grep -rIoE '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}' "$STAGE/$NAME" --exclude=package-lock.json \
   | grep -vE '@(example\.(com|org)|users\.noreply\.github\.com)$|noreply@' ; then
  echo "ERROR: e-mail addresses found in the release (see above)" >&2; exit 1
fi

# archives must not record the local user/group (tar stores owner names by default)
TAROPTS=(--owner=0 --group=0 --numeric-owner --mode='u+rwX,go+rX,go-w' --sort=name)
rm -rf "$OUT" && mkdir -p "$OUT"
tar "${TAROPTS[@]}" -C "$STAGE" -czf "$OUT/${NAME}-src.tar.gz" "$NAME"

# --- bundle: add a fresh production build of the frontend
if command -v npm >/dev/null 2>&1; then
  (cd frontend && npm run build >/dev/null)
fi
if [ -d frontend/dist ]; then
  mkdir -p "$STAGE/$NAME/frontend/dist"
  cp -R frontend/dist/. "$STAGE/$NAME/frontend/dist/"
  find "$STAGE/$NAME/frontend/dist" -name '*.map' -delete   # source maps are not needed at runtime
  tar "${TAROPTS[@]}" -C "$STAGE" -czf "$OUT/${NAME}-bundle.tar.gz" "$NAME"
else
  echo "warning: npm not found and no frontend/dist – skipping the bundle archive" >&2
fi

(cd "$OUT" && sha256sum ./*.tar.gz > SHA256SUMS)
echo "Release files in $OUT:"
ls -lh "$OUT"
