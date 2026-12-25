"""What `dastyor --doctor` and the setup window ask the bridge's Python: does everything a task needs load here?

Prints one JSON line, ``{"runtime": null}`` or ``{"runtime": "<what is wrong>"}``; the app turns it into the report.
"""

import importlib
import json
import os
import pkgutil
import sys
from types import ModuleType
from typing import Callable

from dastyor_bridge import driver_patches
from dastyor_bridge.failure import AgentFailed
from dastyor_bridge.redact import Redactor

Importer = Callable[[str], ModuleType]

# The code the app runs, walked module by module: importing a package alone proves nothing about the modules in it.
# Of computer_use_native_tools the app loads only .native; its other modules are build-time tools.
WALKED = ("dastyor_bridge", "computer_use_mcp", "computer_use", "computer_use_native_tools.native")
# What the bridge takes from computer_use_agent: its connection to the driver, and the config that starts it.
CONNECTION = ("computer_use_agent.config", "computer_use_agent.connection")
# computer_use.devices holds optional phone adapters, each needing a package that Dastyor does not carry.
NOT_WALKED = ("computer_use.devices",)
# A package's __main__ is its program: importing computer_use_mcp.__main__ starts the MCP server on stdin.
ENTRY_POINT = "__main__"


def runtime_problem(load: Importer) -> str | None:
    """Why this Python cannot carry out a task, or None."""
    failures: dict[str, str] = {}
    for package in WALKED:
        _walk(package, load, failures)
    for name in CONNECTION:
        _load(name, load, failures)
    if failures:
        return _describe(failures)
    try:
        driver_patches.require()
    except AgentFailed as error:
        return str(error)
    reason = load("computer_use.paths").installed_backend_unavailable_reason()
    return f"The helper that uses the screen is not usable: {reason}" if reason else None


def _walk(name: str, load: Importer, failures: dict[str, str]) -> None:
    if name in NOT_WALKED:
        return
    module = _load(name, load, failures)
    # A plain module has no search locations; a package's modules are walked below it. A folder without
    # __init__.py is not listed, so it is not walked.
    folders = module.__spec__.submodule_search_locations if module is not None and module.__spec__ is not None else None
    for found in pkgutil.iter_modules(folders or [], f"{name}."):
        if found.name.rpartition(".")[2] != ENTRY_POINT:
            _walk(found.name, load, failures)


def _load(name: str, load: Importer, failures: dict[str, str]) -> ModuleType | None:
    try:
        return load(name)
    # Any error stops the module from loading; it is reported, with its type, not raised.
    except Exception as error:
        failures[name] = f"{type(error).__name__}: {error}"
        return None


def _describe(failures: dict[str, str]) -> str:
    # One line for the report, the cause first: modules that fail with the same error share it.
    names_by_error: dict[str, list[str]] = {}
    for name, error in failures.items():
        names_by_error.setdefault(error, []).append(name)
    return "; ".join(
        f"{error} (in {names[0]})" if len(names) == 1 else f"{error} (in {len(names)} modules: {', '.join(names)})"
        for error, names in names_by_error.items()
    )


def main() -> int:
    problem = runtime_problem(importlib.import_module)
    scrub = Redactor.from_env(os.environ).scrub
    print(json.dumps({"runtime": None if problem is None else scrub(problem)}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
