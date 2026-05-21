#!/usr/bin/env bash
# scripts/install-hooks.sh — wire .githooks into git for this clone.
#
# Why this script and not just `git config` in onboarding docs:
#   - Idempotent. Re-running is safe.
#   - Single command for new contributors: `./scripts/install-hooks.sh`
#   - Verifies the hooks dir exists, prints a clear summary.
#
# Why `core.hooksPath` instead of symlinking into .git/hooks:
#   - .git/hooks is per-clone (not version-controlled). A symlink works on
#     macOS/Linux but breaks on Windows. core.hooksPath is cross-platform and
#     git-native — points at a tracked directory so updates flow with pulls.

set -e

REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null)"
if [ -z "$REPO_ROOT" ]; then
  echo "✗ not inside a git repo — run from inside the AgentCode checkout"
  exit 1
fi

cd "$REPO_ROOT"

if [ ! -d .githooks ]; then
  echo "✗ .githooks/ directory missing — did the clone finish?"
  exit 1
fi

# Make every hook script executable. Required because git's executable bit
# survives clones on Unix but a fresh `chmod +x` is cheap insurance.
chmod +x .githooks/*

git config core.hooksPath .githooks

echo "✓ git hooks installed (core.hooksPath = .githooks)"
echo ""
echo "Currently active hooks:"
ls .githooks/ | sed 's/^/    /'
echo ""
echo "Bypass for a single commit when needed:  git commit --no-verify"
