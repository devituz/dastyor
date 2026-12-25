"""The app ended by force while a step waits for a confirmation: the real bridge process must end on its own within a
few seconds, and no input may be sent after the app is gone.

Ending the app by force closes its ends of the bridge's pipes, and nothing else reaches the bridge; the test closes
the same two ends itself, without killing a process of its own.
"""

import json
import os
import queue
import subprocess
import sys
import threading
import time
from pathlib import Path

from dastyor_bridge.server import CLOSE_SECONDS

HERE = Path(__file__).parent
# The task as the app passes it on: a step the gate always asks about, and one more that waits behind it.
COMMANDS = [
    {"type": "drive", "task": "t1", "text": "Pay the invoice", "mode": "act"},
    {"type": "step", "task": "t1", "id": "s1", "title": "Pay the invoice",
     "code": "computer.app('Bank').element(9).click()"},
    {"type": "step", "task": "t1", "id": "s2", "title": "Click Next", "code": "computer.app('Bank').element(3).click()"},
]
# The bridge's own limit, and time for Python to start and to end.
ENDS_WITHIN = CLOSE_SECONDS + 4
ASKS_WITHIN = 30  # seconds to the question: a hung bridge fails the test, not the CI job's time limit


def _calls(path: Path) -> list[tuple[str, float]]:
    if not path.exists():
        return []
    return [(kind, float(at)) for kind, at in (line.split() for line in path.read_text(encoding="utf-8").splitlines())]


def _events_until_confirm(bridge, log: Path) -> list[dict]:
    """The bridge's events, read by a thread, up to its question. Fails when it closes its output first or when
    ASKS_WITHIN seconds pass; the caller kills the bridge. The thread reads nothing after the question: the test
    then closes the pipe itself."""
    lines: queue.Queue[dict | Exception | None] = queue.Queue()

    def read():
        for line in iter(bridge.stdout.readline, b""):
            try:
                event = json.loads(line)
            except ValueError as error:
                lines.put(error)
                return
            lines.put(event)
            if event.get("type") == "confirm":
                return
        lines.put(None)

    threading.Thread(target=read, daemon=True).start()
    deadline = time.monotonic() + ASKS_WITHIN
    events: list[dict] = []
    while not events or events[-1]["type"] != "confirm":
        try:
            line = lines.get(timeout=max(0.0, deadline - time.monotonic()))
        except queue.Empty:
            raise AssertionError(f"no question from the bridge within {ASKS_WITHIN} s: "
                                 f"{log.read_text(errors='replace')[-2000:]}") from None
        assert line is not None, f"the bridge closed its output before asking: {log.read_text(errors='replace')[-2000:]}"
        assert not isinstance(line, Exception), f"the bridge wrote a line that is not JSON: {line}"
        events.append(line)
    return events


def test_the_bridge_ends_and_sends_no_input_when_the_app_is_ended_during_a_confirmation(tmp_path):
    calls, log = tmp_path / "calls.txt", tmp_path / "bridge.log"
    with open(log, "wb") as stderr:
        bridge = subprocess.Popen(
            [sys.executable, str(HERE / "forced_end_bridge.py")],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=stderr,
            env={**_environment(), "FORCED_END_CALLS": str(calls), "PYTHONPATH": str(HERE.parent)},
        )
    try:
        bridge.stdin.write("".join(json.dumps({"dir": "command", **c}) + "\n" for c in COMMANDS).encode())
        bridge.stdin.flush()
        _events_until_confirm(bridge, log)

        gone = time.time()
        before = len(_calls(calls))
        bridge.stdout.close()  # nobody reads the bridge any more
        bridge.stdin.close()  # and its input ends
        try:
            bridge.wait(timeout=ENDS_WITHIN)
            outlived = False
        except subprocess.TimeoutExpired:
            outlived = True
    finally:
        bridge.kill()
        bridge.wait()

    made = _calls(calls)
    after = [(kind, round(at - gone, 2)) for kind, at in made[before:]]
    assert not outlived and after == [], (
        f"outlived the app by {ENDS_WITHIN} s: {outlived}; calls after it was gone (kind, s): {after}")
    assert made == [], "the question was never answered, so nothing ran"


def _environment() -> dict:
    return {k: v for k, v in os.environ.items() if "KEY" not in k.upper() and "TOKEN" not in k.upper()}
