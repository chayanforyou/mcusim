#!/bin/sh
# Compile the sketches here (or the ones named) for the ESP32 DevKit V1 with
# an existing arduino-cli and the esp32 core (nothing is installed). The
# output contains the Arduino core (LGPL) and ESP-IDF, so it goes to
# target/arduino-esp32 and is never committed; the tests that use a sketch
# skip themselves when it is missing.
set -e
here=$(cd "$(dirname "$0")" && pwd)
out="$here/../../../../../target/arduino-esp32"
cli=${ARDUINO_CLI:-$(command -v arduino-cli || echo "/Applications/Arduino IDE.app/Contents/Resources/app/lib/backend/resources/arduino-cli")}
for sketch in ${@:-$(cd "$here" && ls -d */ | tr -d /)}; do
  "$cli" compile --fqbn esp32:esp32:esp32doit-devkit-v1 --output-dir "$out" "$here/$sketch"
done
