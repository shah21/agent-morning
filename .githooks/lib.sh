# Shared by the hooks. Loads the private names list into $PATTERNS (a temp file, one fixed string
# per line). The list lives outside the repository so the names are never committed.
TERMS="${PRIVATE_TERMS_FILE:-$HOME/.config/git/private-terms}"
if [ ! -s "$TERMS" ]; then
  echo "✗ No private names list at $TERMS." >&2
  echo "  Create it with one name per line (repositories, projects, organisations), or set PRIVATE_TERMS_FILE." >&2
  exit 1
fi
PATTERNS=$(mktemp)
trap 'rm -f "$PATTERNS"' EXIT
grep -v '^[[:space:]]*#' "$TERMS" | grep -v '^[[:space:]]*$' > "$PATTERNS" || true
