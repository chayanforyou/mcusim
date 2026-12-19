#!/bin/sh
# Compile the sketches here (or the ones named) for the NodeMCU with an
# existing arduino-cli and the esp8266 core (nothing is installed). The
# output contains the Arduino core (LGPL) and Espressif's SDK, so it goes to
# target/arduino and is never committed; the tests that use a sketch skip
# themselves when it is missing.
set -e
here=$(cd "$(dirname "$0")" && pwd)
out="$here/../../../../../target/arduino"
cli=${ARDUINO_CLI:-$(command -v arduino-cli || echo "/Applications/Arduino IDE.app/Contents/Resources/app/lib/backend/resources/arduino-cli")}
for sketch in ${@:-$(cd "$here" && ls -d */ | tr -d /)}; do
  "$cli" compile --fqbn esp8266:esp8266:nodemcuv2 --output-dir "$out" "$here/$sketch"
done
