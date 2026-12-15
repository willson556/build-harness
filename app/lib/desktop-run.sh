#!/bin/sh
# One virtual desktop (lib/desktop.mjs): TigerVNC's Xvnc (an X server that is also the VNC server) on display :N, speaking RFB
# ONLY on a unix socket in build's 0700 runtime folder (no TCP port at all), X clients need the cookie in AUTH, and a light
# window manager (openbox). Runs until Xvnc ends; build stops it by stopping its unit (or its process group).
#   desktop-run.sh N WIDTH HEIGHT SOCKET AUTHFILE LOGFILE [SINK]
set -u
N=$1 W=$2 H=$3 SOCK=$4 AUTH=$5 LOG=$6 SINK=${7:-}
exec >>"$LOG" 2>&1
echo "[$(date '+%F %T')] desktop :$N ${W}x$H starting"
rm -f "$SOCK"
Xvnc ":$N" -auth "$AUTH" -geometry "${W}x$H" -depth 24 -rfbport -1 -rfbunixpath "$SOCK" -rfbunixmode 0600 \
	-SecurityTypes None -AlwaysShared -AcceptSetDesktopSize -nolisten tcp -desktop "build :$N" &
X=$!
trap 'kill "$X" 2>/dev/null' TERM INT HUP
i=0
while [ ! -S "/tmp/.X11-unix/X$N" ] && [ $i -lt 100 ]; do
	kill -0 "$X" 2>/dev/null || { echo "Xvnc :$N exited during start"; exit 1; }
	sleep 0.05; i=$((i + 1))
done
# GTK, Qt and Firefox would otherwise try the box's Wayland socket first
export DISPLAY=":$N" XAUTHORITY="$AUTH" GDK_BACKEND=x11 QT_QPA_PLATFORM=xcb MOZ_ENABLE_WAYLAND=0
unset WAYLAND_DISPLAY
# sound goes to the desktop's own sink (build makes it; the page plays its monitor)
[ -n "$SINK" ] && export PULSE_SINK="$SINK"
command -v xsetroot >/dev/null && xsetroot -solid "#24262b"
command -v openbox >/dev/null && openbox >/dev/null 2>&1 &
wait "$X"
echo "[$(date '+%F %T')] desktop :$N ended"
