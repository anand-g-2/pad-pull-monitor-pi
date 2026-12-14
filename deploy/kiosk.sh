#!/bin/bash
# Runs at desktop login (autostart entry installed by setup_pi_kiosk.sh). In auto mode
# (startup.json {"mode": "auto"}) it keeps the screen on and shows the Live Monitoring
# page full-screen; in manual mode it does nothing.
# To leave the full-screen page: Alt+F4. To get it back: log out and in, or run this script.
URL="http://localhost:5050/#live"
PROJECT="$(cd "$(dirname "$0")/.." && pwd)"

# only in auto mode: startup.json {"mode": "auto"} (the same switch makes the app start monitoring)
MODE="$(python3 -c 'import json,sys; print(str(json.load(open(sys.argv[1])).get("mode","manual")).strip().lower())' "$PROJECT/startup.json" 2>/dev/null)"
[ "$MODE" = "auto" ] || exit 0

# keep the screen on and unlocked (it is a monitoring display)
gsettings set org.gnome.desktop.session idle-delay 0
gsettings set org.gnome.desktop.screensaver lock-enabled false
gsettings set org.gnome.desktop.screensaver ubuntu-lock-on-suspend false 2>/dev/null || true
gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-ac-type 'nothing'

# wait for the web app (started at boot by pad-pull-monitor.service; the first start can take a minute)
for _ in $(seq 1 300); do
  curl -s -o /dev/null http://localhost:5050/ && break
  sleep 1
done

# separate Firefox profile: no "restore session" / welcome pages after a power cut
PROFILE="$HOME/snap/firefox/common/pad-kiosk-profile"
mkdir -p "$PROFILE"
cat > "$PROFILE/user.js" <<'PREFS'
user_pref("browser.sessionstore.resume_from_crash", false);
user_pref("browser.shell.checkDefaultBrowser", false);
user_pref("browser.aboutwelcome.enabled", false);
user_pref("browser.startup.homepage_override.mstone", "ignore");
user_pref("datareporting.policy.dataSubmissionPolicyBypassNotification", true);
user_pref("toolkit.telemetry.reportingpolicy.firstRun", false);
user_pref("browser.translations.automaticallyPopup", false);
PREFS

exec firefox --kiosk --no-remote --profile "$PROFILE" "$URL"
