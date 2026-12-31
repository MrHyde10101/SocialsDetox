#!/bin/bash
# Writes a scrubbed status report to the `ci-status` branch so the build
# result can be read from git (the Actions API isn't reachable from the editor).
set -u
OUT="$RUNNER_TEMP/status"
rm -rf "$OUT" && mkdir -p "$OUT"
F="$OUT/STATUS.md"
{
  echo "# Run ${GITHUB_RUN_NUMBER} (attempt ${GITHUB_RUN_ATTEMPT}) — ${JOB_STATUS:-unknown}"
  echo "commit: ${GITHUB_SHA}"
  echo "time: $(date -u '+%Y-%m-%d %H:%M UTC')"
  echo "build number: ${BUILD_NUMBER:-?}"
  echo "steps: ${OUTCOMES}"
  echo
  cat "$RUNNER_TEMP/xcode.log" 2>/dev/null
  echo "available: $(cat "$RUNNER_TEMP/xcodes.txt" 2>/dev/null)"
  for f in "$RUNNER_TEMP/pushtest.log" "$RUNNER_TEMP/healthtest.log" "$RUNNER_TEMP/adblock.log" "$RUNNER_TEMP/asc.log" build/archive.log build/export.log build/upload.log; do
    [ -f "$f" ] || continue
    echo
    echo "## $(basename "$f")"
    echo "### error lines"
    grep -nE "error:|Error|ERROR|FAILED|failed" "$f" | grep -v "warning:" | head -60
    echo "### tail"
    tail -n 50 "$f"
  done
} > "$F" 2>&1

# scrub personal values and key identifiers
SCRUBS=("${ASC_KEY_ID:-}" "${ASC_ISSUER_ID:-}")
if [ -f "$RUNNER_TEMP/scrub.txt" ]; then
  while IFS= read -r line; do SCRUBS+=("$line"); done < "$RUNNER_TEMP/scrub.txt"
fi
python3 - "$F" "${SCRUBS[@]}" <<'PY'
import sys
path, values = sys.argv[1], [v for v in sys.argv[2:] if v.strip()]
text = open(path, encoding="utf-8", errors="replace").read()
for v in sorted(values, key=len, reverse=True):
    text = text.replace(v, "***")
open(path, "w").write(text)
PY

cd "$OUT"
git init -q -b ci-status
git config user.name "ci"
git config user.email "ci@users.noreply.github.com"
git add -A
git commit -qm "Run ${GITHUB_RUN_NUMBER}: ${JOB_STATUS:-unknown}"
git push -qf "https://x-access-token:${GH_TOKEN}@github.com/${GITHUB_REPOSITORY}.git" ci-status
