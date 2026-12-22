#!/bin/sh
# Compile the example sketches that come with the installed Arduino-STC8
# core, with an existing arduino-cli (nothing is installed). The output
# contains that core, so it goes to target/arduino/stc8 and is not committed;
# the tests that use a sketch skip themselves when it is missing.
set -e
here=$(cd "$(dirname "$0")" && pwd)
out="$here/../../../../target/arduino/stc8"
cli=${ARDUINO_CLI:-$(command -v arduino-cli || echo "/Applications/Arduino IDE.app/Contents/Resources/app/lib/backend/resources/arduino-cli")}
core=${STC8_CORE:-$HOME/Library/Arduino15/packages/stc8051/hardware/stc8/1.0.0}
for sketch in "$core"/libraries/STC8G_Examples/examples/*/; do
  "$cli" compile --fqbn stc8051:stc8:stc8g1k08a:clock=11MHz --output-dir "$out" "$sketch"
done
