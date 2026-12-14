#!/bin/bash
# One-time Raspberry Pi setup (run with sudo from the project folder):
#   sudo bash deploy/setup_pi_kiosk.sh
#  1. desktop logs in automatically as the operator user (no password at boot)
#  2. the web app starts at boot as a service (pad-pull-monitor.service)
#  3. after login, Firefox opens the Live Monitoring page full-screen (deploy/kiosk.sh)
#  4. startup.json {"mode": "auto"}: monitoring starts by itself. Set "manual" to turn
#     off 3 and 4 again (press Start yourself, normal browser) - no reboot needed.
# Undo: see the end of this script's output.
set -euo pipefail
[ "$(id -u)" -eq 0 ] || { echo "Run with sudo: sudo bash deploy/setup_pi_kiosk.sh"; exit 1; }

OP_USER="${SUDO_USER:-cvoperator}"
OP_HOME="$(getent passwd "$OP_USER" | cut -d: -f6)"
PROJECT="$(cd "$(dirname "$0")/.." && pwd)"
PY="${PAD_PYTHON:-$OP_HOME/miniconda3/envs/.venv/bin/python}"
SERVICE=/etc/systemd/system/pad-pull-monitor.service
GDM=/etc/gdm3/custom.conf
STAMP="$(date +%Y%m%d_%H%M%S)"

[ -x "$PY" ] || { echo "Python not found at $PY (set PAD_PYTHON=/path/to/python)"; exit 1; }
[ -f "$PROJECT/webapp/app.py" ] || { echo "webapp/app.py not found under $PROJECT"; exit 1; }
echo "user: $OP_USER | project: $PROJECT | python: $PY"

# 1) automatic login ---------------------------------------------------------
cp -p "$GDM" "$GDM.bak-$STAMP"
if grep -qE '^\s*AutomaticLogin\s*=' "$GDM"; then      # active lines only, not the commented examples
  sed -i -E "s/^\s*AutomaticLoginEnable\s*=.*/AutomaticLoginEnable=True/; s/^\s*AutomaticLogin\s*=.*/AutomaticLogin=$OP_USER/" "$GDM"
else
  sed -i -E "s/^\[daemon\]\s*$/[daemon]\nAutomaticLoginEnable=True\nAutomaticLogin=$OP_USER/" "$GDM"
fi
grep -qE '^AutomaticLoginEnable=True' "$GDM" || sed -i -E "s/^\[daemon\]\s*$/[daemon]\nAutomaticLoginEnable=True/" "$GDM"
echo "[1/4] auto-login: $(grep -E '^AutomaticLogin(Enable)?=' "$GDM" | tr '\n' ' ') (backup: $GDM.bak-$STAMP)"

# 2) web app as a boot service ------------------------------------------------
cat > "$SERVICE" <<UNIT
# Disc pad pull monitor web app, started at boot (deploy/setup_pi_kiosk.sh)
[Unit]
Description=Disc pad pull monitor webapp
Wants=network-online.target
After=network-online.target

[Service]
Type=simple
User=$OP_USER
Group=$OP_USER
# camera access without a desktop login
SupplementaryGroups=video
WorkingDirectory=$PROJECT
Environment=PYTHONUNBUFFERED=1
ExecStart=$PY -m webapp.app --port 5050
Restart=on-failure
RestartSec=5
TimeoutStopSec=20

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable pad-pull-monitor.service >/dev/null
if ss -ltn | grep -q ':5050 '; then
  echo "[2/4] service installed and enabled for boot. Port 5050 is in use right now (an app started by hand?),"
  echo "      so it was NOT started now. Stop that app, then: sudo systemctl start pad-pull-monitor"
else
  systemctl start pad-pull-monitor.service
  echo "[2/4] service installed, enabled for boot and started"
fi

# 3) full-screen Live page after login ----------------------------------------
chmod +x "$PROJECT/deploy/kiosk.sh"
AUTOSTART="$OP_HOME/.config/autostart"
install -d -o "$OP_USER" -g "$OP_USER" "$AUTOSTART"
cat > "$AUTOSTART/pad-monitor-kiosk.desktop" <<DESK
[Desktop Entry]
Type=Application
Name=Pad pull monitor (Live page)
Exec=$PROJECT/deploy/kiosk.sh
X-GNOME-Autostart-enabled=true
X-GNOME-Autostart-Delay=3
DESK
chown "$OP_USER:$OP_USER" "$AUTOSTART/pad-monitor-kiosk.desktop"
echo "[3/4] Live page opens full-screen after login ($AUTOSTART/pad-monitor-kiosk.desktop)"

# 4) auto mode switch ---------------------------------------------------------
if [ ! -f "$PROJECT/startup.json" ]; then
  echo '{"mode": "auto"}' > "$PROJECT/startup.json"
  chown "$OP_USER:$OP_USER" "$PROJECT/startup.json"
fi
echo "[4/4] startup.json: $(cat "$PROJECT/startup.json")  (auto = monitoring and the full-screen page start by themselves)"

cat <<DONE

Done. Reboot to check: sudo reboot
Leave the full-screen page: Alt+F4.  App log: journalctl -u pad-pull-monitor -f
Undo:
  sudo cp $GDM.bak-$STAMP $GDM                    # login password back
  sudo systemctl disable --now pad-pull-monitor     # no app at boot
  rm $AUTOSTART/pad-monitor-kiosk.desktop           # no full-screen page at login
Switch auto/manual any time: edit $PROJECT/startup.json ("auto" or "manual")
DONE
