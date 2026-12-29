#!/bin/bash
# Runs the browser self-test on the server: starts the preview server as an admin, loads ?selftest=1 in headless Chrome
# (~/.local/bin/gti-chrome), prints the counts and every FAIL line, and stops the server it started.
# usage: bash app/preview/run-selftest.sh [port] [output prefix]     (default port 8800, prefix /tmp/gti-selftest)
# Needs about 15 minutes of virtual time (the two 40-device class hand-outs take about 8 of them): the budget below is 25; wall time is about 5 to 10 minutes under load. Exit code 1 when a step failed.
PORT=${1:-8800}
OUT=${2:-/tmp/gti-selftest}
export PATH=$HOME/.local/node/bin:$PATH
cd "$(dirname "$0")/../.." || exit 2
node app/preview/server.js --sample --today "${GTI_TODAY:-2026-12-17}" --as sdomenicali@nssk12.org --port "$PORT" > "$OUT.server.log" 2>&1 &
SP=$!
trap 'kill $SP 2>/dev/null' EXIT
for i in $(seq 1 60); do
  if (exec 3<>/dev/tcp/127.0.0.1/"$PORT") 2>/dev/null; then break; fi
  sleep 1
done
"$HOME/.local/bin/gti-chrome" --window-size=1400,1000 --virtual-time-budget=1500000 --dump-dom "http://localhost:$PORT/?selftest=1" > "$OUT.dom.html"
echo "PASS: $(grep -c '^PASS' "$OUT.dom.html")"
grep -n '^FAIL' "$OUT.dom.html" | cut -c1-400
grep -n '^PAGE ERRORS' "$OUT.dom.html"
if grep -q '^FAIL' "$OUT.dom.html" || ! grep -q '^PAGE ERRORS: none' "$OUT.dom.html"; then exit 1; fi
