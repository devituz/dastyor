"""Which app is in front, and bringing an app forward (macOS).

A click through ``computer`` brings the app it clicks forward and leaves it there, and keys typed
through ``computer`` then go to that app. The Authorizer reads the front app to know where keys
go, brings that app forward before keys or a click at a point when another came in front, and
brings your app back at the edges of the task (see its docstring).

In Act mode a task's app is brought forward, so you can see the agent work (in Background mode it is not), by
the name computer-use gives it: ``MacShow`` opens the running app's bundle as the Dock does. That sends no key and
no click, so it is no input of anyone's for hands_off to count.
"""

import logging
import os
import re
import subprocess
import sys
from typing import Callable, Protocol

log = logging.getLogger(__name__)

# Each pattern reads "key"="value" lines (macOS 26 and before) and the record macOS 27 prints for -only queries.
_PID = re.compile(r'"pid"\s*=\s*(\d+)|^\s*pid = (\d+)', re.M)
_BUNDLE = re.compile(r'"LSBundlePath"\s*=\s*"([^"]+)"|^\s*bundle path="([^"]+)"', re.M)
_NAME = re.compile(r'"LSDisplayName"\s*=\s*"([^"]+)"|^"([^"]+)" ASN:', re.M)
_BUNDLE_ID = re.compile(r'"CFBundleIdentifier"\s*=\s*"([^"]+)"|^\s*bundleID="([^"]+)"', re.M)
# Dastyor's own bar: clicking it to answer a question brings it to the front, but it is
# never the app keys should go to or the one to bring back (src-tauri/tauri.conf.json).
OWN_BUNDLE_ID = "uz.delgo.dastyor"
_TIMEOUT = 2.0


def _value(match: re.Match[str] | None) -> str | None:
    return None if match is None else next(group for group in match.groups() if group is not None)


class Foreground(Protocol):
    def front(self) -> int | None:
        """The process id of the app in front, or None if that cannot be told."""

    def bring_back(self, app: int) -> bool:
        """Ask for this app to be in front again; whether the request was made."""

    def name(self, app: int) -> str | None:
        """The name the app shows, or None if that cannot be told."""


class MacForeground:
    """Reads the front app from Launch Services and brings one forward the way the Dock does.

    ``open -a`` goes through Launch Services, as clicking the app in the Dock would; an app with
    no window open may open one. ``NSRunningApplication activateWithOptions:`` was tried first:
    from the bridge, a background process, it returned YES and left the other app in front
    (macOS 26). Neither needs a permission: no Accessibility, no Automation and no Apple events.
    """

    def front(self) -> int | None:
        """The app in front; None for Dastyor's own bar, or if it cannot be read."""
        try:
            asn = _lsappinfo("front").strip()
            if not asn:
                return None
            info = _lsappinfo("info", "-only", "pid", "-only", "bundleid", asn)  # one call for both (2 before)
            pid, bundle = _value(_PID.search(info)), _value(_BUNDLE_ID.search(info))
        except (OSError, subprocess.SubprocessError):
            return None
        if bundle == OWN_BUNDLE_ID:
            return None
        return int(pid) if pid else None

    def bring_back(self, app: int) -> bool:
        try:
            asn = _lsappinfo("find", f"pid={app}").strip()
            path = _value(_BUNDLE.search(_lsappinfo("info", "-only", "bundlepath", asn))) if asn else None
            if path is None:
                return False  # it has quit, or has no bundle to open
            opened = subprocess.run(["/usr/bin/open", "-a", path], capture_output=True, timeout=_TIMEOUT)
        except (OSError, subprocess.SubprocessError):
            return False
        return opened.returncode == 0

    def name(self, app: int) -> str | None:
        try:
            asn = _lsappinfo("find", f"pid={app}").strip()
            return _value(_NAME.search(_lsappinfo("info", "-only", "name", asn))) if asn else None
        except (OSError, subprocess.SubprocessError):
            return None


def _lsappinfo(*args: str) -> str:
    return subprocess.run(
        ["/usr/bin/lsappinfo", *args], capture_output=True, text=True, timeout=_TIMEOUT, check=False
    ).stdout


def desktop_foreground() -> Foreground | None:
    """The front app of this desktop, or None where it cannot be brought back."""
    if sys.platform != "darwin":
        log.info("Cannot bring your app back to the front here after the agent uses the mouse and keyboard")
        return None
    return MacForeground()


# --- Bringing the app a task acts on forward, by its computer-use name ---------------------------------------------

Shower = Callable[[str, tuple[str, ...]], bool]
"""Bring the running app with this name (and, if known, these window titles) forward; whether it is in front."""

_ENTRY = re.compile(r'^\s*\d+\) "((?:[^"\\]|\\.)*)" ASN:', re.M)
_ENTRY_PATH = re.compile(r'^\s*bundle path="([^"]+)"', re.M)
_ENTRY_ID = re.compile(r'^\s*bundleID="([^"]+)"', re.M)


def running_bundle(listing: str, name: str) -> str | None:
    """The bundle of the running app ``lsappinfo list`` names ``name`` (case ignored), never Dastyor's own.

    computer-use names a running app as macOS shows it, in the person's language; a name the model wrote
    itself may be the bundle's own (Finder), so that is tried after."""
    wanted = name.strip().casefold()
    if not wanted:
        return None
    starts = list(_ENTRY.finditer(listing))
    apps = []
    for i, entry in enumerate(starts):
        block = listing[entry.end(): starts[i + 1].start() if i + 1 < len(starts) else len(listing)]
        bundle_id, path = _ENTRY_ID.search(block), _ENTRY_PATH.search(block)
        if 'type="Foreground"' not in block or path is None:
            continue  # a background agent has no window to show
        if bundle_id is not None and bundle_id.group(1) == OWN_BUNDLE_ID:
            continue
        apps.append((entry.group(1).casefold(), path.group(1)))
    for shown, path in apps:
        if shown == wanted:
            return path
    for _, path in apps:
        if os.path.splitext(os.path.basename(path))[0].casefold() == wanted:
            return path
    return None


class MacShow:
    """Brings a running app forward by opening its bundle, as clicking it in the Dock does: macOS switches to the
    Space its window is on and shows a minimized window again. An app that is not running is not started here."""

    def __call__(self, name: str, titles: tuple[str, ...] = ()) -> bool:
        try:
            path = running_bundle(_lsappinfo("list"), name)
            if path is None:
                return False
            opened = subprocess.run(["/usr/bin/open", "-a", path], capture_output=True, timeout=_TIMEOUT)
        except (OSError, subprocess.SubprocessError):
            return False
        return opened.returncode == 0


def app_shower() -> Shower | None:
    """What brings a task's app forward here, or None where nothing can."""
    if sys.platform != "darwin":
        log.info("Cannot bring a task's app forward on this desktop")
        return None
    return MacShow()
