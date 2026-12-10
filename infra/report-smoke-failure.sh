#!/usr/bin/env bash
# Open (or update) a GitHub issue when the post-deploy smoke test fails (#70).
#
# A failed smoke test leaves the new release live: rolling back automatically is
# unsafe once migrations ran, so a person must decide. One issue per environment and
# commit: a rerun of the same deployment adds a comment instead of a second issue.
#
# Called by .github/workflows/_deploy.yml (job smoke-failure-issue, issues: write
# only). Needs the gh CLI and GH_TOKEN. Inputs (environment variables):
#   REPO          owner/name
#   ENVIRONMENT   GitHub Environment deployed (e.g. production)
#   SHA           full commit SHA deployed
#   URL           public URL that was tested
#   RUN_URL       URL of the workflow run
#   FAILED_CHECKS failing smoke checks, one per line (may be empty)
#   DRY_RUN=1     print the gh commands instead of running them (local test)
set -euo pipefail

: "${REPO:?}" "${ENVIRONMENT:?}" "${SHA:?}" "${URL:?}" "${RUN_URL:?}"
short_sha=${SHA:0:7}
title="Smoke test failed after deploying ${ENVIRONMENT} ${short_sha}"

run() {
  if [[ "${DRY_RUN:-}" == "1" ]]; then printf 'DRY_RUN:'; printf ' %q' "$@"; printf '\n'; else "$@"; fi
}

checks=${FAILED_CHECKS:-}
[[ -n "$checks" ]] || checks="(no individual check reported: see the run log)"
body_file=$(mktemp)
trap 'rm -f "$body_file"' EXIT
{
  echo "The post-deploy smoke test failed. **The release is live**; nothing was rolled back automatically."
  echo
  echo "| | |"
  echo "|---|---|"
  echo "| Environment | \`${ENVIRONMENT}\` |"
  echo "| Commit | \`${SHA}\` |"
  echo "| URL | ${URL} |"
  echo "| Run | ${RUN_URL} |"
  echo
  echo "**Failing checks**"
  echo '```'
  printf '%s\n' "$checks" | head -n 30
  echo '```'
  echo
  echo "**What to do**"
  echo "1. Open the run log and check the live site (\`bash infra/smoke-test.sh ${URL}\`)."
  echo "2. If users are affected, roll back by redeploying the last good commit, from \`main\`:"
  echo "   \`gh workflow run deploy-${ENVIRONMENT}.yml -R ${REPO} --ref main -f confirm=${ENVIRONMENT} -f ref=<last good SHA>\`"
  echo "   Migrations are expand-only, so the previous code still works with the new schema. Rollback with \`--force\` deletes functions the older commit does not define (#200)."
  echo "3. Close this issue with a note once the site is healthy."
  echo
  echo "_Opened by the deploy workflow (#70); see Troubleshooting in docs/firebase-deployment.md._"
} > "$body_file"

# Exact title match among open issues (gh list, not search: search is eventually consistent).
existing=$(gh issue list -R "$REPO" --state open --limit 200 --json number,title \
  | jq -r --arg t "$title" '[.[] | select(.title == $t)][0].number // empty')

if [[ -n "$existing" ]]; then
  echo "Issue #${existing} already open for this deployment: adding a comment."
  run gh issue comment "$existing" -R "$REPO" --body-file "$body_file"
else
  echo "Opening an issue: ${title}"
  run gh issue create -R "$REPO" --title "$title" --body-file "$body_file"
fi
