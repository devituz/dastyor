"""The ids the reader of command apps (runs_commands_mac.py) knows by heart, and why each has to be.

An app counts by what it does or declares (runs_commands.py). This is what neither can tell. Each entry only makes
Dastyor ask more. A name that belongs to no app the reader found is asked about too, but an app it found with no
sign is an ordinary one: one that runs its input inside its own window, and is missing here, is not asked about. Keep
them here, each with its reason.
"""

from .runs_commands import chord

# What VS Code and the editors made from it, and JetBrains' ones, open their terminal pane with. An app says nowhere
# which shortcut that is, and one step may open the pane and type into it.
PANE_KEYS = frozenset(map(chord, ("ctrl+`", "ctrl+shift+`", "alt+f12")))

# They run AppleScript and shell lines inside their own process: no session appears under them, and their Info.plist
# declares document types only. Missing here, they would count as ordinary apps.
MAC_RUNS_SCRIPTS = frozenset({"com.apple.scripteditor2", "com.apple.automator"})
# Spotlight opens apps. The same step may open a terminal there and type into it, before anything is read again. A
# shortcut belongs to the system, not to an app, so there is no app to look at.
MAC_RUN_KEYS = frozenset({chord("cmd+space")}) | PANE_KEYS
# What the same step types after one of these goes to an app its code does not name. They are the system's (Cmd+Tab,
# spaces, Mission Control, the Dock) or leave another app in front (hide, quit), so no app can be asked for them.
MAC_SWITCH_KEYS = frozenset(map(chord, (
    "cmd+tab", "cmd+shift+tab", "cmd+`", "cmd+h", "cmd+option+h", "cmd+q", "cmd+m", "ctrl+up", "ctrl+down",
    "ctrl+left", "ctrl+right", "ctrl+f2", "ctrl+f3", "ctrl+f4", "ctrl+f8", "f3", "f4", "f11", "cmd+option+esc",
    "cmd+o", "cmd+down", "cmd+option+o", "cmd+option+down",  # Finder: opens what is selected, an app too
    *(f"ctrl+{n}" for n in range(1, 10)))))
