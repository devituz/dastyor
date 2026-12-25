"""What the app asks before the first task: does everything a task needs load in this Python?"""

import importlib
import json
import os
import subprocess
import sys
from collections.abc import Iterator
from pathlib import Path
from types import ModuleType

import pytest

from dastyor_bridge import doctor
from dastyor_bridge.driver_patches import NOT_OURS

BRIDGE = Path(__file__).parents[1]


TREE = {
    "__init__.py": "",
    "good.py": "VALUE = 1\n",
    "broken.py": "import a_module_this_runtime_lacks\n",
    "__main__.py": "raise SystemExit('the entry point ran')\n",
    "sub/__init__.py": "",
    "sub/deep.py": "raise ImportError('deep needs a library this runtime lacks')\n",
    "sub/fine.py": "",
    "lost/__init__.py": "raise ModuleNotFoundError(\"No module named 'gone'\")\n",
    "lost/child.py": "",
}


@pytest.fixture
def walked_tree(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    for name, text in TREE.items():
        path = tmp_path / "walked_tree" / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")
    monkeypatch.syspath_prepend(str(tmp_path))
    yield "walked_tree"
    for name in [name for name in sys.modules if name.split(".")[0] == "walked_tree"]:
        del sys.modules[name]


def backend(reason: str | None) -> ModuleType:
    module = ModuleType("computer_use.paths")
    module.installed_backend_unavailable_reason = lambda: reason
    return module


@pytest.fixture
def only_the_tree(walked_tree: str, monkeypatch: pytest.MonkeyPatch) -> str:
    monkeypatch.setattr(doctor, "WALKED", (walked_tree,))
    monkeypatch.setattr(doctor, "CONNECTION", ())
    return walked_tree


def loading(reason: str | None = None):
    return lambda name: backend(reason) if name == "computer_use.paths" else importlib.import_module(name)


def test_every_module_that_does_not_load_is_named_and_the_entry_point_is_not_run(only_the_tree: str) -> None:
    problem = doctor.runtime_problem(loading())
    assert "No module named 'a_module_this_runtime_lacks' (in walked_tree.broken)" in problem
    assert "deep needs a library this runtime lacks (in walked_tree.sub.deep)" in problem
    assert "No module named 'gone' (in walked_tree.lost)" in problem
    assert "entry point" not in problem and "good" not in problem and "\n" not in problem


def test_modules_that_fail_alike_share_one_line() -> None:
    assert doctor._describe({"a": "ImportError: x", "b": "ImportError: x", "c": "ImportError: y"}) == (
        "ImportError: x (in 2 modules: a, b); ImportError: y (in c)")


def test_a_folder_that_is_left_out_is_not_walked(only_the_tree: str, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(doctor, "NOT_WALKED", (f"{only_the_tree}.sub", f"{only_the_tree}.lost", f"{only_the_tree}.broken"))
    assert doctor.runtime_problem(loading()) is None


@pytest.fixture
def nothing_to_walk(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(doctor, "WALKED", ())
    monkeypatch.setattr(doctor, "CONNECTION", ())


@pytest.mark.usefixtures("nothing_to_walk")
def test_a_helper_that_cannot_run_here_is_the_problem() -> None:
    assert doctor.runtime_problem(loading("macOS 15 or later is needed")) == (
        "The helper that uses the screen is not usable: macOS 15 or later is needed")
    assert doctor.runtime_problem(loading()) is None


@pytest.mark.driver_patches
@pytest.mark.usefixtures("nothing_to_walk")
def test_a_driver_that_is_not_dastyor_s_own_is_the_problem(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(doctor.driver_patches, "_find", lambda name: None)
    assert doctor.runtime_problem(loading()) == NOT_OURS


def test_the_report_is_one_json_line_without_a_key(monkeypatch, capsys) -> None:
    monkeypatch.setenv("SOME_API_KEY", "c7-41d9e8b2f06a35")
    monkeypatch.setattr(doctor, "runtime_problem", lambda load: "refused c7-41d9e8b2f06a35 – ошибка")
    assert doctor.main() == 0
    assert capsys.readouterr().out == '{"runtime": "refused [redacted] – ошибка"}\n'
    monkeypatch.setattr(doctor, "runtime_problem", lambda load: None)
    doctor.main()
    assert capsys.readouterr().out == '{"runtime": null}\n'


def test_the_program_answers_with_one_line_and_leaves_nothing_behind(tmp_path: Path) -> None:
    # This checkout's bridge, whatever copy the environment has installed; the driver may be here or not.
    result = subprocess.run([sys.executable, "-m", "dastyor_bridge.doctor"], cwd=tmp_path, capture_output=True, text=True,
                            env={**os.environ, "PYTHONPATH": str(BRIDGE)}, timeout=60)
    assert result.returncode == 0, result.stderr
    assert result.stdout.count("\n") == 1 and list(json.loads(result.stdout)) == ["runtime"]
    assert os.listdir(tmp_path) == []
