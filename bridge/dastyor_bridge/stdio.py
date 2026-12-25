"""Keeps stdout for protocol events alone."""

import asyncio
import codecs
import os
import queue
import sys
import threading
from typing import Awaitable, Callable, TextIO


def claim_stdout() -> TextIO:
    """Return the only stream that reaches the real stdout.

    Everything else that writes to stdout afterwards, including libraries and
    child processes, lands on stderr, so stray text cannot corrupt the events.
    """
    sys.stdout.flush()
    events = os.fdopen(os.dup(sys.stdout.fileno()), "w", encoding="utf-8", newline="\n")
    os.dup2(sys.stderr.fileno(), sys.stdout.fileno())
    sys.stdout = sys.stderr
    return events


def stdin_reader(on_end: Callable[[], object] = lambda: None) -> Callable[[], Awaitable[str]]:
    """Return the coroutine that reads the next command line from stdin; ``""`` is the end of input.

    A thread reads all the time and calls ``on_end`` itself at the end of input, so that it is noticed also while a
    command does not return or the event loop is blocked.

    Commands are UTF-8, as the app writes them, whatever code page or locale this process started with.
    """
    lines: queue.SimpleQueue[str | Exception] = queue.SimpleQueue()
    next_line = _line_source()

    def pump() -> None:
        end: str | Exception = ""
        try:
            while line := next_line():
                lines.put(line)
        except Exception as error:  # noqa: BLE001 - raised where the lines are read
            end = error
        on_end()
        lines.put(end)

    async def read_line() -> str:
        # Through a thread also when a line waits: a burst of commands must leave the event loop its turns.
        item = await asyncio.to_thread(lines.get)
        if isinstance(item, Exception):
            raise item
        return item

    threading.Thread(target=pump, name="stdin", daemon=True).start()
    return read_line


def _line_source() -> Callable[[], str]:
    """What waits for the next line of stdin."""
    sys.stdin.reconfigure(encoding="utf-8", errors="strict")
    # Not sys.stdin: Python aborts when it exits while a thread waits in there.
    return _Lines(sys.stdin.fileno(), _utf8()).read_line


def _utf8() -> codecs.IncrementalDecoder:
    return codecs.getincrementaldecoder("utf-8")("strict")


class _Lines:
    """Lines of a file descriptor, each returned with its end; ``""`` once it has ended."""

    def __init__(self, fd: int, decoder) -> None:
        self._fd = fd
        self._decoder = decoder
        self._text = ""

    def read_line(self) -> str:
        while "\n" not in self._text:
            data = self._read()
            self._text += self._decoder.decode(data, final=not data)
            if not data:
                line, self._text = self._text, ""
                return line
        line, end, self._text = self._text.partition("\n")
        return line + end

    def _read(self) -> bytes:
        """Wait for bytes; none is the end."""
        return os.read(self._fd, 65536)
