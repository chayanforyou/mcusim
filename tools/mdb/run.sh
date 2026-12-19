#!/bin/sh
# Run MdbStep with MPLAB X's bundled JRE 8: run.sh <config>
M=${MPLABX:-/Applications/microchip/mplabx/v6.35.1}
B=$M/mplab_platform
JAVA=${JAVA:-$(ls -d "$M"/sys/java/*/bin/java | head -1)}
HERE="$(cd "$(dirname "$0")" && pwd)"
export DYLD_LIBRARY_PATH=$B/bin
exec "$JAVA" -Dfile.encoding=UTF-8 -Djava.awt.headless=true \
  -cp "$HOME/Library/Application Support/mplab_ide/dev/v6.35.1/modules/*:$B/lib/mdb.jar:$HERE/classes" MdbStep "$@"
