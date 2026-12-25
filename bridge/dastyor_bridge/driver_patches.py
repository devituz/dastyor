"""Whether the driver beside the bridge is Dastyor's own (``engine/``), read from its files, not by importing it.

The bridge relies on one thing a stock driver lacks: that a reset ends what a call's code left running (a thread,
another program), not the driver's worker alone. Without it such code would go on acting with nobody checking, so
the bridge says so and runs nothing instead.
"""

import importlib.util
import re
from pathlib import Path

from .failure import AgentFailed

# The file of the driver's MCP package that ends what a call left running, and the lowest REVISION written in it that
# the bridge can rely on.
CLEANUP, CLEANUP_REVISION = "leftover.py", 7
_REVISION = re.compile(r"^REVISION = (\d+)$", re.MULTILINE)
_find = importlib.util.find_spec  # where the driver's package is, without importing it (tests stand in for it)
_WORKER = " -m computer_use_mcp"

NOT_OURS = "The part that uses the screen is missing or is not Dastyor's own. Install Dastyor again."

# The driver's own switch for its library of saved app methods, which the bridge does not use. Always off, whatever
# the environment the bridge starts in says.
NO_SAVED_METHODS_ENV = {"COMPUTER_USE_EXPERIENCE_DISABLED": "1"}


def runs_the_driver(command: str) -> bool:
    return _WORKER in command


def usable() -> bool:
    """Whether the installed driver has the cleanup, new enough."""
    try:
        spec = _find("computer_use_mcp")
    except (ImportError, ValueError):
        spec = None
    folders = (spec.submodule_search_locations or ()) if spec is not None else ()
    return any(_revision(Path(folder) / CLEANUP) >= CLEANUP_REVISION for folder in folders)


def _revision(path: Path) -> int:
    """The REVISION written in the file; 0 when the file or the line is not there."""
    try:
        found = _REVISION.search(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError):
        return 0
    return int(found.group(1)) if found else 0


def require() -> None:
    """Raise AgentFailed, saying what to do, when the installed driver cannot be relied on."""
    if not usable():
        raise AgentFailed(NOT_OURS)
