#!/bin/bash
# Project setup script for new developers.
# Usage: bash scripts/setup.sh

set -e

echo "=== Project Setup ==="

# Check prerequisites
command -v git >/dev/null 2>&1 || { echo "ERROR: git is required"; exit 1; }
command -v node >/dev/null 2>&1 || { echo "ERROR: Node.js 24 or newer is required"; exit 1; }
NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]')
[ "$NODE_MAJOR" -ge 24 ] || { echo "ERROR: Node.js 24 or newer is required, found $(node -v)"; exit 1; }
command -v python3 >/dev/null 2>&1 || echo "WARNING: python3 not found; npm test needs it for serving/chronos and the script tests"

# Install dependencies
echo "Installing Node.js dependencies..."
npm install

# Setup environment
if [ -f ".env.example" ] && [ ! -f ".env" ]; then
    echo "Creating .env from .env.example..."
    cp .env.example .env
    echo "NOTE: .env is for local runs only; its values work with 'npm run dev-data'"
fi

# Setup Claude Code hooks
if [ -f ".claude/hooks/check-doc-sync.sh" ]; then
    chmod +x .claude/hooks/*.sh
    echo "Claude hooks configured"
fi

# Install the commit-msg hook. `git rev-parse` also finds a linked worktree, where .git is a file.
# A hook manager (core.hooksPath) makes install-hooks.sh print the line to add instead; setup goes on.
if git rev-parse --git-dir >/dev/null 2>&1 && [ -f "scripts/install-hooks.sh" ]; then
    bash scripts/install-hooks.sh || echo "WARNING: commit-msg hook not installed; see the message above"
fi

echo "=== Setup Complete ==="
echo "Next steps:"
echo "  1. Read CLAUDE.md for project conventions"
echo "  2. Read docs/onboarding.md for development workflow"
echo "  3. Run 'npm run build && npm run dev-data', then 'node --env-file=.env packages/api/dist/server.js'"
