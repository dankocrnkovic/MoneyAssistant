#!/usr/bin/env bash
# Tries the app in an iOS simulator (macOS runner, .github/workflows/ios.yml):
#   scripts/ios-simulator.sh <Money Assistant.app> <device name> <part> <out folder>
# Parts (see ios-selftest.js): "welcome" starts it with no data, "walk" with the made-up database,
# "again" starts it once more after "walk", "phone" only shows the first screen.
set -euo pipefail
app=$1 device=$2 part=$3 out=$4
id=hr.money.assistant
mkdir -p "$out"

xcrun simctl bootstatus "$device" -b > /dev/null
if [ "$part" != again ]; then
  xcrun simctl uninstall "$device" $id 2> /dev/null || true
  xcrun simctl install "$device" "$app"
fi
data="$(xcrun simctl get_app_container "$device" $id data)/Library/Application Support/$id"

if [ "$part" = welcome ]; then
  xcrun simctl launch "$device" $id
  sleep 12
  xcrun simctl io "$device" screenshot "$out/welcome.png"
  xcrun simctl terminate "$device" $id
  exit
fi

mkdir -p "$data"
rm -f "$data"/selftest-*
if [ "$part" != again ]; then
  cp data/demo.db "$data/money.db"
  # As after an update: the remembered path has the id of the app's previous folder.
  old=$(printf '%s' "$data" | sed -E 's#(/Containers/Data/Application/)[0-9A-Fa-f-]{36}/#\111111111-2222-3333-4444-555555555555/#')
  node -e 'console.log(JSON.stringify({ "money.dbPath": process.argv[1] + "/money.db", "money.lang": "en" }))' "$old" > "$data/prefs.json"
fi
script=$(mktemp)
node -e '
  const fs = require("node:fs");
  const [from, to, part] = process.argv.slice(1);
  const photo = fs.readFileSync("apps/money/src-tauri/testdata/ocr/receipt-upright.png").toString("base64");
  fs.writeFileSync(to, fs.readFileSync(from, "utf8").replace("\"@@PART@@\"", JSON.stringify(part)).replace("\"@@RECEIPT@@\"", JSON.stringify(photo)));
' scripts/ios-selftest.js "$script" "$part"

SIMCTL_CHILD_MONEY_SELFTEST="$script" xcrun simctl launch --terminate-running-process \
  --stdout="$PWD/$out/$part.log" --stderr="$PWD/$out/$part.err.log" "$device" $id
last=
for _ in $(seq 1 360); do
  now=$(cat "$data/selftest-shot.txt" 2> /dev/null || true)
  if [ -n "$now" ] && [ "$now" != "$last" ]; then
    sleep 1
    xcrun simctl io "$device" screenshot "$out/$part-$now.png"
    printf '%s' "$now" > "$data/selftest-taken.txt"
    last=$now
  fi
  [ -f "$data/selftest-$part.json" ] && break
  sleep 0.5
done
xcrun simctl io "$device" screenshot "$out/$part-end.png"
head -c 15 "$data/money.db" | xxd | head -1 > "$out/$part-db-header.txt"
xcrun simctl terminate "$device" $id || true
if ! [ -f "$data/selftest-$part.json" ]; then
  echo "::error::$part: the app did not finish"
  ls -la "$data"
  # What it said last (on iOS its output goes to the system log), and the report if it crashed.
  xcrun simctl spawn "$device" log show --last 5m --style compact --predicate 'process == "Money Assistant" OR process == "money"' 2> /dev/null \
    | grep -iE 'panick|must |fatal|exception|assert|could not' | tail -n 20 > "$out/crash-$part.md" || true
  report=$(ls -t ~/Library/Logs/DiagnosticReports/*oney*.ips 2> /dev/null | head -n 1 || true)
  if [ -n "$report" ]; then
    node -e '
      const [, ...body] = require("node:fs").readFileSync(process.argv[1], "utf8").split("\n");
      const r = JSON.parse(body.join("\n"));
      const t = r.threads[r.faultingThread ?? 0];
      console.log(JSON.stringify({ exception: r.exception, termination: r.termination, asi: r.asi }));
      for (const f of t.frames.slice(0, 40)) console.log(`${r.usedImages[f.imageIndex]?.name} ${f.symbol ?? f.imageOffset}`);
    ' "$report" >> "$out/crash-$part.md" || true
  fi
  exit 1
fi
cp "$data/selftest-$part.json" "$out/"
cat "$out/selftest-$part.json"
node -e 'process.exit(JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).opened ? 0 : 1)' "$out/selftest-$part.json"
