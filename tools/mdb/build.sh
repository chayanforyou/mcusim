#!/bin/sh
# Compile MdbStep against the MPLAB X jars (any JDK >= 9: --release 8 for MPLAB's JRE 8).
B=${MPLABX:-/Applications/microchip/mplabx/v6.35.1}/mplab_platform
JAVAC=${JAVAC:-javac}
cd "$(dirname "$0")"
"$JAVAC" -nowarn -Xlint:-options --release 8 -cp "$B/lib/mdb.jar:$B/mdbcore/modules/*:$B/mplablibs/modules/*:$B/platform/lib/*" -d classes MdbStep.java
