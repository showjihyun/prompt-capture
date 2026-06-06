#!/usr/bin/env bash
# install.sh — install the capture-prompt Claude Code skill.
#
#   curl -fsSL https://raw.githubusercontent.com/showjihyun/prompt-capture/main/install.sh | bash
#
# Installs into ~/.claude/skills/capture-prompt and wires the optional `claude-cap`
# launcher into ~/.local/bin. Re-running updates in place.
set -euo pipefail

REPO="https://github.com/showjihyun/prompt-capture.git"
SKILL_DIR="${CAPTURE_PROMPT_DIR:-$HOME/.claude/skills/capture-prompt}"
BIN_DIR="${CAPTURE_PROMPT_BIN:-$HOME/.local/bin}"

# Files that make up the skill (everything except repo meta / installers).
FILES=(SKILL.md capture.mjs serve.mjs view.mjs selfcheck.mjs
       claude-cap.sh claude-cap.ps1 capture-prompt.html
       claude-code-cli-capture.md claude-code-cli-capture-architecture.md
       LICENSE README.md)

say()  { printf '\033[32m%s\033[0m\n' "$*"; }
warn() { printf '\033[33m%s\033[0m\n' "$*" >&2; }

command -v git  >/dev/null 2>&1 || { warn "git not found on PATH — required to install."; exit 1; }
command -v node >/dev/null 2>&1 || warn "WARNING: 'node' not on PATH — the skill needs it at runtime."
command -v claude >/dev/null 2>&1 || warn "WARNING: 'claude' CLI not on PATH — the skill needs it at runtime."

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
say "Fetching capture-prompt…"
git clone --depth 1 -q "$REPO" "$tmp"

mkdir -p "$SKILL_DIR"
for f in "${FILES[@]}"; do
  [ -f "$tmp/$f" ] && cp -f "$tmp/$f" "$SKILL_DIR/$f"
done
chmod +x "$SKILL_DIR"/*.mjs "$SKILL_DIR"/claude-cap.sh 2>/dev/null || true
say "Installed skill → $SKILL_DIR"

# Wire the claude-cap launcher onto PATH (best effort).
mkdir -p "$BIN_DIR"
ln -sf "$SKILL_DIR/claude-cap.sh" "$BIN_DIR/claude-cap"
chmod +x "$BIN_DIR/claude-cap" 2>/dev/null || true
say "Linked launcher  → $BIN_DIR/claude-cap"

case ":$PATH:" in
  *":$BIN_DIR:"*) ;;
  *) warn "NOTE: $BIN_DIR is not on PATH. Add it to use 'claude-cap', e.g.:"
     warn "      echo 'export PATH=\"$BIN_DIR:\$PATH\"' >> ~/.bashrc   # or ~/.zshrc" ;;
esac

cat <<EOF

Done. Inside Claude Code, run:  /capture-prompt
Or from a shell:                node "$SKILL_DIR/capture.mjs" "your prompt"
Verify the pipeline (no cost):  node "$SKILL_DIR/selfcheck.mjs"
EOF
