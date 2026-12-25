"""The bridge reads commands from a stdin pipe, whole and as UTF-8. These tests run the bridge's reader in a child
process whose stdin is a pipe, as the app starts it.
"""

import json
import os
import subprocess
import sys
import time

import pytest

# Reads lines with the bridge's reader and echoes each one back as repr(), then "EOF" at the end of input.
# The echo is UTF-8, as the tests decode it.
ECHO = """
import asyncio, sys
from dastyor_bridge.stdio import stdin_reader

sys.stdout.reconfigure(encoding="utf-8")

async def main():
    read_line = stdin_reader()
    while line := await read_line():
        print(repr(line), flush=True)
    print("EOF", flush=True)

asyncio.run(main())
"""

# Turns one finish command from stdin into the done event the bridge writes back.
FINISH_UTF8 = """
import asyncio
from dastyor_bridge.protocol import Event, encode_event, parse_command
from dastyor_bridge.stdio import claim_stdout, stdin_reader

async def main():
    events = claim_stdout()
    read_line = stdin_reader()
    command = parse_command(await read_line())
    done = Event("done", {"task": command.task, "summary": command.summary, "steps": 0})
    print(encode_event(done, lambda text: text), file=events, flush=True)

asyncio.run(main())
"""


def _child(program, **env):
    return subprocess.Popen(
        [sys.executable, "-c", program],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        env={**os.environ, "PYTHONUTF8": "0", **env},
    )


def test_lines_come_through_whole_and_the_end_of_input_is_empty():
    child = _child(ECHO)
    out, err = child.communicate("start ✓\r\nsecond\nlast without newline".encode(), timeout=30)
    assert child.returncode == 0, err.decode(errors="replace")
    assert out.decode().splitlines() == ["'start ✓\\r\\n'", "'second\\n'", "'last without newline'", "EOF"]


def test_commands_are_read_as_utf8_whatever_the_process_encoding():
    # The app writes commands as UTF-8. A surrogate left by decoding it as anything else also fails to write the done
    # event, leaving the task in working.
    summary = "Xabar yuborildi: «Oʻzbekcha» → «Русский»"
    command = {"dir": "command", "type": "finish", "task": "t1", "summary": summary}
    # Raw UTF-8, as the app sends it: escaped to ASCII the line reads the same in every encoding.
    line = json.dumps(command, ensure_ascii=False) + "\n"
    child = _child(FINISH_UTF8, PYTHONIOENCODING="cp1251:surrogateescape")
    out, err = child.communicate(line.encode("utf-8"), timeout=30)
    assert child.returncode == 0, err.decode(errors="replace")
    assert json.loads(out.decode("utf-8")) == {
        "dir": "event", "type": "done", "task": "t1", "summary": summary, "steps": 0,
    }


def test_a_line_written_in_pieces_is_read_once_it_is_complete():
    child = _child(ECHO)
    try:
        for piece in (b'{"type": ', "\"stop\"}\n".encode()[:3], "\"stop\"}\n".encode()[3:]):
            child.stdin.write(piece)
            child.stdin.flush()
        assert child.stdout.readline().decode().strip() == repr('{"type": "stop"}\n')
    finally:
        child.stdin.close()
        child.wait(timeout=30)


def test_a_character_that_arrives_in_two_pieces_is_read_whole():
    child = _child(ECHO)
    try:
        for piece in ("✓\n".encode()[:2], "✓\n".encode()[2:]):
            child.stdin.write(piece)
            child.stdin.flush()
            time.sleep(0.2)  # so that the reader gets each piece by itself
        assert _read_line_within(child, seconds=30) == repr("✓\n")
    finally:
        child.stdin.close()
        child.wait(timeout=30)


def test_the_process_can_end_by_itself_while_its_input_is_open():
    child = _child(FINISH_UTF8)
    try:
        child.stdin.write(b'{"dir":"command","type":"finish","task":"t1","summary":"ok"}\n')
        child.stdin.flush()
        assert child.wait(timeout=20) == 0
    finally:
        child.kill()
        child.wait(timeout=30)
        child.stdin.close()


def _read_line_within(child, seconds):
    """One line of the child's output, or "" when none comes in time."""
    import threading

    got = []
    reader = threading.Thread(target=lambda: got.append(child.stdout.readline()), daemon=True)
    reader.start()
    reader.join(seconds)
    return got[0].decode().strip() if got else ""


# The bridge's loop around a session whose stop lasts 8 s and then lets go. The timer ends the process in any case.
STUCK_STOP = """
import asyncio, os, sys, threading, time
from dastyor_bridge.server import end_within, serve
from dastyor_bridge.stdio import stdin_reader

threading.Timer(15, os._exit, (9,)).start()

class Session:
    def arrived(self, command):
        pass

    async def handle(self, command):
        print("handling", flush=True)
        if sys.argv[1] == "waits":
            await asyncio.sleep(8)
        else:
            time.sleep(8)

    async def close(self):
        pass

async def main():
    ended = lambda: end_within(0.5)
    await serve(stdin_reader(ended), Session(), on_input_end=ended)

asyncio.run(main())
"""


@pytest.mark.parametrize("how", ["waits", "blocks the loop"])
def test_the_bridge_ends_with_its_input_while_a_stop_does_not_return(how):
    child = subprocess.Popen(
        [sys.executable, "-c", STUCK_STOP, how],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
    )
    try:
        child.stdin.write(b'{"dir":"command","type":"stop","task":"t1"}\n')
        child.stdin.flush()
        assert _read_line_within(child, seconds=30) == "handling"
        child.stdin.close()
        started = time.monotonic()
        assert child.wait(timeout=20) == 1  # ended by end_within
        assert time.monotonic() - started < 5
    finally:
        child.kill()
        child.wait(timeout=30)
