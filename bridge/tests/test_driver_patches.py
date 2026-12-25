"""The bridge runs steps only on Dastyor's own driver, whose reset ends everything a call's code left running."""

from importlib.machinery import ModuleSpec

import pytest

from dastyor_bridge import driver_patches
from dastyor_bridge.failure import AgentFailed

pytestmark = pytest.mark.driver_patches


def installed(monkeypatch, *folders):
    spec = ModuleSpec("computer_use_mcp", None, is_package=True)
    spec.submodule_search_locations = [str(folder) for folder in folders]
    monkeypatch.setattr(driver_patches, "_find", lambda name: spec if name == "computer_use_mcp" else None)


def cleanup(folder, text):
    (folder / driver_patches.CLEANUP).write_text(text, encoding="utf-8")


@pytest.mark.parametrize(("text", "usable"), [
    (f"REVISION = {driver_patches.CLEANUP_REVISION}\n", True), (f"REVISION = {driver_patches.CLEANUP_REVISION + 1}\n", True),
    (f"REVISION = {driver_patches.CLEANUP_REVISION - 1}\n", False), ("", False), ("REVISION = new\n", False),
    ("# REVISION = 99\n", False),
])
def test_only_a_driver_with_the_cleanup_new_enough_is_used(monkeypatch, tmp_path, text, usable):
    cleanup(tmp_path, text)
    installed(monkeypatch, tmp_path)
    assert driver_patches.usable() is usable


def test_a_stock_driver_is_not_used_and_the_user_is_told_what_to_do(monkeypatch, tmp_path):
    installed(monkeypatch, tmp_path)
    with pytest.raises(AgentFailed, match="Install Dastyor again"):
        driver_patches.require()


@pytest.mark.parametrize("found", [None, ImportError("broken"), ValueError("no spec")])
def test_no_driver_at_all_is_not_used(monkeypatch, found):
    def find(name):
        if isinstance(found, Exception):
            raise found
        return found

    monkeypatch.setattr(driver_patches, "_find", find)
    assert not driver_patches.usable()


def test_a_usable_driver_raises_nothing(monkeypatch, tmp_path):
    cleanup(tmp_path, f"REVISION = {driver_patches.CLEANUP_REVISION}\n")
    installed(monkeypatch, tmp_path)
    driver_patches.require()


def test_the_driver_s_worker_is_known_by_its_command():
    assert driver_patches.runs_the_driver("/opt/python3 -m computer_use_mcp.runtime")
    assert not driver_patches.runs_the_driver("/Applications/Notes.app/Contents/MacOS/Notes")
