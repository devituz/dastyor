import json
import os
import queue
import subprocess
import sys
import threading
import time
from pathlib import Path


def _command(kind, **fields):
    return json.dumps({"dir": "command", "type": kind, "task": "t1", **fields}) + "\n"


def test_the_fake_bridge_runs_a_driven_step_and_answers_it_apart_from_the_events():
    bridge = subprocess.Popen(
        [sys.executable, "-m", "dastyor_bridge", "--fake", "--step-delay", "0"],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
    )
    try:
        bridge.stdin.write(_command("drive", text="Export the report", mode="act"))
        bridge.stdin.write(_command("step", id="s1", title="Look at Numbers", code="computer.app('Numbers').read()"))
        bridge.stdin.write(_command("finish", summary="Exported it"))
        bridge.stdin.flush()
        lines = []
        while not lines or lines[-1].get("type") != "done":
            line = bridge.stdout.readline()
            assert line, "the bridge closed its output before finishing"
            lines.append(json.loads(line))
        bridge.stdin.close()
        assert bridge.wait(timeout=5) == 0
    finally:
        bridge.kill()
        bridge.stdout.close()
        bridge.stderr.close()
    replies = [line for line in lines if line["dir"] == "reply"]
    assert [(r["type"], r["id"], r["outcome"]) for r in replies] == [("step_result", "s1", "ran")]
    assert "nothing was clicked" in replies[0]["content"][0]["text"]
    events = [line for line in lines if line["dir"] == "event"]
    assert [e["type"] for e in events] == ["thinking", "step", "thinking", "done"]
    assert events[-1]["summary"] == "Exported it"


def test_a_driven_step_is_answered_while_the_drive_is_still_open():
    """The calling agent waits for this reply before it sends anything else, so it must not sit in a buffer."""
    bridge = subprocess.Popen(
        [sys.executable, "-m", "dastyor_bridge", "--fake", "--step-delay", "0"],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True,
    )
    lines: queue.Queue[str] = queue.Queue()
    threading.Thread(target=lambda: [lines.put(line) for line in bridge.stdout], daemon=True).start()
    try:
        bridge.stdin.write(_command("drive", text="Export the report", mode="act"))
        bridge.stdin.write(_command("step", id="s1", title="Look at Numbers", code="computer.app('Numbers').read()"))
        bridge.stdin.flush()
        reply = {"dir": None}
        while reply["dir"] != "reply":
            reply = json.loads(lines.get(timeout=10))
    finally:
        bridge.kill()
        bridge.wait(timeout=5)
    assert (reply["type"], reply["id"]) == ("step_result", "s1")


READS_WITHIN = 30  # seconds for the whole task: a hung bridge fails the test, not the CI job's time limit


def _lines_until(bridge, last_type: str, within: float, stderr: Path) -> list[dict]:
    """The bridge's output lines, read by a thread, up to the one of type ``last_type``. Fails when the bridge
    closes its output first or when ``within`` seconds pass; the caller kills the bridge."""
    lines: queue.Queue[bytes] = queue.Queue()
    threading.Thread(target=lambda: [lines.put(line) for line in iter(bridge.stdout.readline, b"")] + [lines.put(b"")],
                     daemon=True).start()
    deadline = time.monotonic() + within
    out: list[dict] = []
    while not out or out[-1].get("type") != last_type:
        try:
            line = lines.get(timeout=max(0.0, deadline - time.monotonic()))
        except queue.Empty:
            raise AssertionError(f"no {last_type!r} from the bridge within {within:g} s: "
                                 f"{stderr.read_text(errors='replace')[-2000:]}") from None
        assert line, f"the bridge closed its output before {last_type!r}: {stderr.read_text(errors='replace')[-2000:]}"
        out.append(json.loads(line.decode("utf-8")))
    return out


def test_uzbek_and_russian_text_comes_back_whole_without_pythonioencoding(tmp_path):
    """The app starts the bridge with nothing that sets Python's encoding. Task text, step titles and summaries are
    in the user's own language, and paths carry the name of a folder."""
    env = {k: v for k, v in os.environ.items() if k not in ("PYTHONIOENCODING", "PYTHONUTF8")}
    title = "Hisobotni och: ~/Hujjatlar/Oʻzbekcha hisobot.xlsx"
    summary = "Готово: ~/Документы/Отчёт.pdf ✓"

    def command(kind, **fields):
        return json.dumps({"dir": "command", "type": kind, "task": "t1", **fields}, ensure_ascii=False) + "\n"

    log = tmp_path / "bridge.log"
    with open(log, "wb") as stderr:
        bridge = subprocess.Popen(
            [sys.executable, "-m", "dastyor_bridge", "--fake", "--step-delay", "0"],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=stderr, env=env,
        )
    try:
        for line in (command("drive", text="Hisobotni PDF qilib saqla", mode="act"),
                     command("step", id="s1", title=title, code="computer.app('Заметки').read()"),
                     command("finish", summary=summary)):
            bridge.stdin.write(line.encode("utf-8"))  # as the app writes them
        bridge.stdin.flush()
        lines = _lines_until(bridge, "done", READS_WITHIN, log)
        bridge.stdin.close()
        assert bridge.wait(timeout=5) == 0
    finally:
        bridge.kill()
        bridge.wait()
        bridge.stdout.close()
    events = [line for line in lines if line["dir"] == "event"]
    replies = [line for line in lines if line["dir"] == "reply"]
    assert [e.get("title") for e in events if e["type"] == "step"] == [title]
    assert [(r["id"], r["outcome"]) for r in replies] == [("s1", "ran")]
    assert "Заметки" in replies[0]["content"][0]["text"]
    assert events[-1]["summary"] == summary
