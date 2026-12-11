#!/usr/bin/env bash
# ZAP baseline scan (#183) of the site served by the Firebase emulators (Hosting ->
# /api -> function -> a throwaway Postgres): passive checks only, no attack traffic.
# Never against production (decision of 2026-12-08 in #183). Run inside:
#
#   firebase --config firebase.emulator.json emulators:exec --project demo-dropi \
#     --only auth,hosting,functions "bash infra/zap/scan.sh"
#
# Writes JSON and HTML reports to $REPORT_DIR (default ./zap-report) and fails when
# any alert is high risk (riskcode 3). Medium and low alerts are listed for triage in
# docs/engineering/security-baseline.md; known false positives are in rules.tsv.
set -euo pipefail

BASE="${BASE_URL:-http://127.0.0.1:5000}"
REPORT_DIR="${REPORT_DIR:-$PWD/zap-report}"
# ZAP 2.17.1 (stable), pinned by digest.
ZAP_IMAGE="ghcr.io/zaproxy/zaproxy@sha256:d0fa70b1d435b883ed66ab97f8b50a5406dc75e9fbaeef80a8884293c8f9437c"
summary="${GITHUB_STEP_SUMMARY:-/dev/null}"

mkdir -p "$REPORT_DIR"
cp "$(dirname "$0")/rules.tsv" "$REPORT_DIR/rules.tsv"
chmod -R a+rwX "$REPORT_DIR" # the image runs as the `zap` user

for target in "/" "/app/" "/ops/" "/terms"; do
  name="$(tr -c 'a-z0-9\n' '-' <<<"${target#/}" | sed 's/-*$//')"
  name="${name:-landing}"
  # -I: warnings never fail the run (only high risk does, below); -m 1: one-minute spider.
  docker run --rm --network host -v "$REPORT_DIR:/zap/wrk:rw" "$ZAP_IMAGE" \
    zap-baseline.py -t "$BASE$target" -m 1 -I -c rules.tsv -J "$name.json" -r "$name.html" \
    || { code=$?; [[ $code -le 2 ]] || { echo "ZAP failed on $target (exit $code)" >&2; exit 1; }; }
done

python3 - "$REPORT_DIR" "$summary" <<'PY'
import glob, json, os, sys
report_dir, summary = sys.argv[1], sys.argv[2]
risks = {"3": "High", "2": "Medium", "1": "Low", "0": "Info"}
rows, high = {}, 0
for path in sorted(glob.glob(os.path.join(report_dir, "*.json"))):
    page = os.path.basename(path)[:-5]
    for site in json.load(open(path)).get("site", []):
        for alert in site.get("alerts", []):
            key = (alert["riskcode"], alert["pluginid"], alert["alert"])
            rows.setdefault(key, set()).add(page)
            high += alert["riskcode"] == "3"
lines = ["## ZAP baseline (emulators)", "", f"High-risk alerts: **{high}**", "", "| Risk | Rule | Alert | Pages |", "|---|---|---|---|"]
for (risk, plugin, name), pages in sorted(rows.items(), key=lambda kv: (-int(kv[0][0]), kv[0][1])):
    lines.append(f"| {risks.get(risk, risk)} | {plugin} | {name} | {', '.join(sorted(pages))} |")
text = "\n".join(lines) + "\n"
print(text)
open(summary, "a").write(text)
sys.exit(1 if high else 0)
PY
