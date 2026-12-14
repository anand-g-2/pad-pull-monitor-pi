"""
webapp/autostart.py

Unattended start-up, switched by startup.json in the project folder:

    {"mode": "auto"}     monitoring starts by itself (and the Pi's kiosk script
                         opens the Live page full-screen at login)
    {"mode": "manual"}   (or no file) press Start as usual

The file is re-read every CHECK_S seconds, so it can be switched while the app
runs. In auto mode a background thread starts monitoring whenever it is not
running: right after boot (waiting for the assigned camera to appear), and
again after an error such as a camera that stayed unplugged past the runner's
reconnect window. It leaves monitoring alone when
  * someone pressed Stop (until Start is pressed again, or the app restarts),
  * the Calibration page has the camera open for its preview.
"""
from __future__ import annotations

import json
import threading

from . import camera_session
from .runner import PROJECT_DIR, StartError, runner

STARTUP_FILE = PROJECT_DIR / "startup.json"
CHECK_S = 10.0


def load_mode() -> str:
    try:
        mode = json.loads(STARTUP_FILE.read_text()).get("mode", "manual")
    except FileNotFoundError:
        return "manual"
    except (ValueError, AttributeError, OSError):
        return "manual"                      # unreadable file: never start by surprise
    return "auto" if str(mode).strip().lower() == "auto" else "manual"


class AutoStarter:
    def __init__(self):
        self._user_stopped = False
        self._last_note = None
        self._wake = threading.Event()
        threading.Thread(target=self._loop, daemon=True).start()

    # called by the Start / Stop buttons' routes
    def user_started(self):
        self._user_stopped = False

    def user_stopped(self):
        self._user_stopped = True

    def _note(self, text):
        if text != self._last_note:          # log each new situation once, not every retry
            self._last_note = text
            if text:
                runner._event(text)

    def _loop(self):
        while True:
            try:
                self._tick()
            except Exception as exc:        # never let the watcher thread die
                self._note(f"auto-start: {type(exc).__name__}: {exc}")
            self._wake.wait(CHECK_S)

    def _tick(self):
        if load_mode() != "auto" or self._user_stopped:
            self._last_note = None
            return
        if runner.status()["state"] not in ("idle", "error"):
            return                           # starting / running / reconnecting / stopped
        if camera_session.is_open():
            self._note("auto-start waiting: the Calibration page is using the camera")
            return
        try:
            runner.start()
            self._note("auto-start: monitoring started")
        except StartError as exc:            # no camera assigned / no ROI / no model yet
            self._note(f"auto-start waiting: {exc}")


autostarter = AutoStarter()
