#!/usr/bin/env bash
# ─── Save: commit and push the CURRENT branch ────────────────────────────────
# Usage: bash save.sh "Description of what changed"
#
# - Commits tracked + new files, but never .claude/worktrees (leftover agent
#   worktrees) or anything that looks like a secret.
# - Pushes the branch you are on (previously it always pushed main).
# - Exits cleanly when there is nothing to commit.

set -euo pipefail

DESCRIPTION="${1:-}"
TIMESTAMP=$(date +"%Y-%m-%d %H:%M")
MESSAGE="${DESCRIPTION:-Save} [${TIMESTAMP}]"
BRANCH=$(git rev-parse --abbrev-ref HEAD)

echo "[save] Branch: ${BRANCH}"
git add -A -- . ':(exclude).claude/worktrees'

# Safety: never commit secrets.
SENSITIVE=$(git diff --cached --name-only | grep -iE '(^|/)\.env($|\.)|secret|credential|\.pem$|\.key$' | grep -v '\.env\.example$' || true)
if [ -n "$SENSITIVE" ]; then
  echo "[save] Refusing to commit potentially sensitive files:"
  printf '  %s\n' $SENSITIVE
  printf '%s\n' "$SENSITIVE" | while IFS= read -r f; do git reset -q HEAD -- "$f"; done
fi

if git diff --cached --quiet; then
  echo "[save] Nothing to commit."
  exit 0
fi

echo "[save] Committing: \"${MESSAGE}\""
git commit -q -m "${MESSAGE}"

echo "[save] Pushing ${BRANCH} to origin…"
git push -u origin "${BRANCH}"
echo "[save] Done."
