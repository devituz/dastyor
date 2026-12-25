# coding: utf-8
# Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.

"""Start the native helper in the MCP session process instead of in the worker that runs model code.

The session gives each worker one end of a Unix socket pair (``COMPUTER_USE_HELPER_BROKER_FD``). When the worker's
connection needs a native helper, it sends the session a new socket of its own for that helper, with the driver it
would start. The session starts its own default driver, exactly as the worker would have, and sends back the host's
ends of the helper's pipes; the worker then reads and writes them directly, so requests take the same path as
before. Later the worker asks for SIGTERM or SIGKILL on that socket, and the session reports the helper's exit on it.

The session starts only its own default driver (``native_driver()``), for the worker's choice of the preview pipe
and the exact picker windows. A worker that asks for another program (a test or an SDK user that replaced
``native_driver``) is refused and starts it itself, as before. So the broker gives code in the worker nothing that
it did not have: it could already talk to the helper. What it allows is to keep the worker from starting programs
at all, which an operating-system sandbox around the worker needs: helpers need permissions and system access that
such a sandbox takes away, and every system's sandbox is inherited by child processes.

POSIX only: Windows passes handles, not descriptors, and keeps starting the helper in the worker.
"""

import asyncio
import contextlib
import json
import logging
import os
import signal
import socket
import sys
from collections import deque
from pathlib import Path

BROKER_ENV = "COMPUTER_USE_HELPER_BROKER_FD"
_MAX_LINE = 64 * 1024
_MAX_FDS = 4
# Windows has no SIGKILL; it never brokers, but the session and the connection import this module there too.
_SIGNALS = {"term": signal.SIGTERM, "kill": getattr(signal, "SIGKILL", signal.SIGTERM)}

_LOG = logging.getLogger(__name__)


def _encode(message):
    return (json.dumps(message, separators=(",", ":"), allow_nan=False) + "\n").encode("utf-8")


async def _ready(sock, writer=False):
    loop = asyncio.get_running_loop()
    future = loop.create_future()
    add, remove = (loop.add_writer, loop.remove_writer) if writer else (loop.add_reader, loop.remove_reader)
    add(sock.fileno(), lambda: future.done() or future.set_result(None))
    try:
        await future
    finally:
        remove(sock.fileno())


async def _send(sock, message, fds=()):
    "One message on a non-blocking socket; its descriptors go with its first byte."
    await _send_data(sock, _encode(message), fds)


async def _send_data(sock, data, fds=()):
    while True:
        try:
            sent = socket.send_fds(sock, [data], list(fds)) if fds else sock.send(data)
            break
        except (BlockingIOError, InterruptedError):
            await _ready(sock, writer=True)
    data = data[sent:]
    while data:
        try:
            data = data[sock.send(data):]
        except (BlockingIOError, InterruptedError):
            await _ready(sock, writer=True)


class _Lines:
    """JSON-line messages, and the descriptors sent with them, from a non-blocking Unix stream socket.

    A message names how many descriptors belong to it; they arrive with its first byte, so in order before its end.
    """

    def __init__(self, sock):
        self.sock, self.buffer, self.fds = sock, bytearray(), deque()

    async def next(self):
        "The next message, or None at the end of the stream."
        while True:
            newline = self.buffer.find(b"\n")
            if newline >= 0:
                line = bytes(self.buffer[:newline])
                del self.buffer[: newline + 1]
                message = json.loads(line.decode("utf-8"))
                if not isinstance(message, dict):
                    raise ValueError("helper broker: a message is not an object")
                return message
            if len(self.buffer) > _MAX_LINE:
                raise ValueError("helper broker: message too long")
            try:
                data, fds, flags, _ = socket.recv_fds(self.sock, 65536, _MAX_FDS)
            except (BlockingIOError, InterruptedError):
                await _ready(self.sock)
                continue
            for fd in fds:
                os.set_inheritable(fd, False)
                self.fds.append(fd)
            if flags & getattr(socket, "MSG_CTRUNC", 0):
                raise ValueError("helper broker: too many descriptors")
            if not data:
                return None
            self.buffer += data

    def take(self, count):
        if type(count) is not int or not 0 <= count <= _MAX_FDS or len(self.fds) < count:
            raise ValueError("helper broker: descriptors missing")
        return [self.fds.popleft() for _ in range(count)]

    def close(self):
        while self.fds:
            os.close(self.fds.popleft())


def _driver_value(driver):
    return {"command": str(driver["command"]), "args": [str(value) for value in driver.get("args", [])]}


def _picker(value):
    """The worker's picker windows: None (no window sharing), or the windows shared, which are none on a reconnect
    after sharing (``()``: the helper stays limited to sharing and shows no picker again)."""
    if value is None:
        return None
    if not isinstance(value, list):
        raise ValueError("helper broker: invalid picker windows")
    pairs = []
    for pair in value:
        window, pid = pair if isinstance(pair, list) and len(pair) == 2 else (None, None)
        if not (type(window) is int and 0 < window <= 0xFFFFFFFF and type(pid) is int and 1 < pid <= 0x7FFFFFFF):
            raise ValueError("helper broker: invalid picker window")
        pairs.append((window, pid))
    return tuple(pairs)


# The worker's side.


def _take_broker():
    "The worker's end of its session's broker, taken from the environment so that no program started later sees it."
    value = os.environ.pop(BROKER_ENV, None)
    if not value or os.name == "nt":
        return None
    try:
        fd = int(value)
        os.set_inheritable(fd, False)
        return socket.socket(fileno=fd)
    except (ValueError, OSError):
        _LOG.warning("The helper broker descriptor is unusable.")
        return False


_BROKER = _take_broker()


def has_broker():
    return _BROKER is not None


class BrokeredHelper:
    """The native helper the session started, as the connection uses a child process: pid, returncode, the host's
    ends of its pipes (stdin, stdout, stderr), wait, terminate and kill."""

    def __init__(self, lines, pid, uses_eof, stdin, stdout, stderr, preview_fd):
        self._lines = lines
        self.pid, self.uses_eof, self.preview_fd = pid, uses_eof, preview_fd
        self.stdin, self.stdout, self.stderr = stdin, stdout, stderr
        self.returncode = None
        self._exited = asyncio.get_running_loop().create_future()
        self._follow_task = asyncio.get_running_loop().create_task(self._follow())

    async def _follow(self):
        code = None
        try:
            while True:
                message = await self._lines.next()
                if message is None:
                    break
                if type(message.get("exited")) is int:
                    code = message["exited"]
                    break
        except (OSError, ValueError):
            _LOG.debug("The helper broker channel failed.", exc_info=True)
        finally:
            self._lines.close()
            self._lines.sock.close()
            # Without the session's word the helper's fate is unknown; the session is gone, and the worker with it.
            self.returncode = code if code is not None else -1
            if not self._exited.done():
                self._exited.set_result(self.returncode)

    async def wait(self):
        return await asyncio.shield(self._exited)

    def _signal(self, name):
        if self.returncode is not None:
            raise ProcessLookupError(self.pid)
        data = _encode({"op": "signal", "signal": name})
        try:
            data = data[self._lines.sock.send(data):]
        except (BlockingIOError, InterruptedError):
            pass
        except OSError as error:
            raise ProcessLookupError(self.pid) from error
        if not data:
            return
        try:
            asyncio.get_running_loop().create_task(_send_data(self._lines.sock, data))
        except RuntimeError:  # at interpreter exit: closing stdin lets the helper finish
            _LOG.debug("The helper signal could not be sent.")

    def terminate(self):
        self._signal("term")

    def kill(self):
        self._signal("kill")


async def start_helper(driver, *, preview, picker_windows):
    """Ask the session to start ``driver``: a BrokeredHelper, or None when the worker has no broker or the session
    starts only another driver (the caller then starts it itself)."""
    if _BROKER is None:
        return None
    if _BROKER is False:
        raise RuntimeError("The session's helper broker is unusable.")
    loop = asyncio.get_running_loop()
    ours, theirs = socket.socketpair()
    try:
        request = {
            "op": "start",
            "driver": _driver_value(driver),
            "preview": bool(preview),
            "picker": [list(pair) for pair in picker_windows] if picker_windows is not None else None,
            "fds": 1,
        }
        # A few hundred bytes to a socket the session always reads: sent whole, without waiting on the loop.
        socket.send_fds(_BROKER, [_encode(request)], [theirs.fileno()])
    except OSError as error:
        ours.close()
        raise RuntimeError("The session's helper broker is unavailable.") from error
    finally:
        theirs.close()
    ours.setblocking(False)
    lines = _Lines(ours)
    owned, files, transports = [], [], []
    try:
        reply = await lines.next()
        if reply is None:
            raise RuntimeError("The session's helper broker closed before starting the helper.")
        if reply.get("ok") is not True:
            if reply.get("refused") == "not_default":
                lines.close()
                ours.close()
                return None
            raise RuntimeError(str(reply.get("error") or "The session could not start the helper."))
        pid, count = reply.get("pid"), reply.get("fds")
        if type(pid) is not int or pid <= 1 or count not in (3, 4):
            raise ValueError("helper broker: invalid reply")
        owned = lines.take(count)
        stdin_fd, stdout_fd, stderr_fd = owned[:3]
        preview_fd = owned[3] if count == 4 else None
        # Every pipe handed over so far is closed if a later one fails or the call is cancelled: a stdin left open
        # would keep the helper waiting for an EOF for as long as the worker lives.
        stdin_file = os.fdopen(stdin_fd, "wb", buffering=0)
        owned[0] = None
        files.append(stdin_file)
        stdin, _ = await loop.connect_write_pipe(asyncio.Protocol, stdin_file)
        transports.append(stdin)
        readers = []
        for index in (1, 2):
            reader = asyncio.StreamReader()
            file = os.fdopen(owned[index], "rb", buffering=0)
            owned[index] = None
            files.append(file)
            transport, _ = await loop.connect_read_pipe(
                lambda reader=reader: asyncio.StreamReaderProtocol(reader), file
            )
            transports.append(transport)
            readers.append(reader)
        helper = BrokeredHelper(lines, pid, reply.get("usesEof") is True, stdin, readers[0], readers[1], preview_fd)
        owned, files, transports = [], [], []
        return helper
    except BaseException:
        # Each one on its own: one that fails to close must not keep the rest open or replace the original error.
        for transport in transports:
            with contextlib.suppress(Exception):
                transport.close()
        for file in files:
            with contextlib.suppress(OSError):
                file.close()
        for fd in owned:
            if fd is not None:
                with contextlib.suppress(OSError):
                    os.close(fd)
        for close in (lines.close, ours.close):
            with contextlib.suppress(OSError):
                close()
        raise


# The session's side.


class _Started:
    def __init__(self, pid, uses_eof, fds, wait, send_signal):
        self.pid, self.uses_eof, self.fds, self.wait, self.send_signal = pid, uses_eof, fds, wait, send_signal


class HelperBroker:
    """Starts the session's default native helper for one worker, on the worker's request.

    It owns ``sock`` (the session's end of the pair) and ``lifetime_fd`` (a copy of the worker's lifetime pipe,
    which each helper holds as the worker's helpers did, so that the session still waits for their cleanup).
    ``env`` is the environment the worker was started with.
    """

    def __init__(self, sock, *, env, lifetime_fd=-1, driver=None):
        sock.setblocking(False)
        self._sock, self._env, self._lifetime = sock, dict(env), lifetime_fd
        self._env.pop(BROKER_ENV, None)
        self._driver = driver
        self._serving = None
        self._starting = 0
        self._tasks = set()
        self.helpers = set()

    def start(self):
        self._serving = asyncio.get_running_loop().create_task(self._serve())
        return self

    def default_driver(self):
        if self._driver is None:
            from computer_use.paths import native_driver

            self._driver = _driver_value(native_driver())
        return self._driver

    def _track(self, coroutine):
        task = asyncio.get_running_loop().create_task(coroutine)
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)
        return task

    def _release_lifetime(self):
        if self._lifetime >= 0 and self._starting == 0 and (self._serving is None or self._serving.done()):
            os.close(self._lifetime)
            self._lifetime = -1

    async def _serve(self):
        lines = _Lines(self._sock)
        try:
            while True:
                message = await lines.next()
                if message is None:
                    break
                if message.get("op") != "start" or message.get("fds") != 1:
                    raise ValueError("helper broker: unexpected request")
                (fd,) = lines.take(1)
                channel = socket.socket(fileno=fd)
                channel.setblocking(False)
                self._starting += 1
                self._track(self._helper(channel, message))
        except (OSError, ValueError):
            _LOG.debug("The worker's helper broker requests ended.", exc_info=True)
        finally:
            lines.close()
            self._sock.close()
            asyncio.get_running_loop().call_soon(self._release_lifetime)

    async def close(self):
        "Stop serving; helpers already started stay with the worker that holds their pipes."
        if self._serving is not None:
            self._serving.cancel()
            await asyncio.gather(self._serving, return_exceptions=True)
        else:
            self._sock.close()
        self._release_lifetime()

    async def _helper(self, channel, request):
        started = None
        try:
            launch = asyncio.get_running_loop().create_task(self._launch(request))
            closed = asyncio.get_running_loop().create_task(_closed(channel))
            try:
                await asyncio.wait((launch, closed), return_when=asyncio.FIRST_COMPLETED)
            finally:
                closed.cancel()  # and wait: its reader on the channel must be gone before the signal reader's
                await asyncio.gather(closed, return_exceptions=True)
                if not launch.done():  # the worker gave up waiting: do not leave a launch behind
                    launch.cancel()
                    await asyncio.gather(launch, return_exceptions=True)
            self._starting -= 1
            self._release_lifetime()
            try:
                started = launch.result()
            except (asyncio.CancelledError, Exception) as error:  # noqa: BLE001 - reported to the worker, by type only
                if not isinstance(error, asyncio.CancelledError):
                    await _send(channel, {"ok": False, "error": _launch_error(error)})
                return
            if started is None:
                await _send(channel, {"ok": False, "refused": "not_default"})
                return
            self.helpers.add(started.pid)
            try:
                await _send(
                    channel,
                    {"ok": True, "pid": started.pid, "usesEof": started.uses_eof, "fds": len(started.fds)},
                    started.fds,
                )
            finally:
                for fd in started.fds:
                    os.close(fd)
            signals = asyncio.get_running_loop().create_task(_signals(channel, started))
            code = await started.wait()
            signals.cancel()
            await asyncio.gather(signals, return_exceptions=True)
            try:
                await _send(channel, {"exited": code if type(code) is int else -1})
            except OSError:
                pass  # the worker is gone
        except OSError:
            _LOG.debug("The worker's helper channel failed.", exc_info=True)
            if started is not None and started.pid in self.helpers:
                await started.wait()
        finally:
            channel.close()

    async def _launch(self, request):
        driver = request.get("driver")
        if not isinstance(driver, dict) or _driver_value(driver) != self.default_driver():
            return None
        if sys.platform not in ("darwin", "linux"):
            return None
        picker = _picker(request.get("picker"))
        command = Path(self.default_driver()["command"])
        if sys.platform == "darwin" and command.match("*.app/Contents/MacOS/*"):
            from computer_use.native.macos_app import launch_app

            launcher, pid, fds = await launch_app(command.parents[2], lifetime_fd=self._lifetime, picker_windows=picker)

            def send_signal(number):
                if launcher.returncode is None:
                    os.kill(pid, number)

            return _Started(pid, True, list(fds), launcher.wait, send_signal)
        if picker is not None:
            raise RuntimeError("Window picker setup requires the macOS app bundle.")
        return await self._spawn(request.get("preview") is True)

    async def _spawn(self, preview):
        from computer_use.native import driver_exec

        driver = self.default_driver()
        env = dict(self._env)
        made, give = [], []
        try:
            for _ in range(3):
                made.extend(os.pipe())
            stdin_read, stdin_write, stdout_read, stdout_write, stderr_read, stderr_write = made
            preview_read = preview_write = -1
            if preview:
                preview_read, preview_write = os.pipe()
                made.extend((preview_read, preview_write))
            env["COMPUTER_USE_PREVIEW_FD"] = "3" if preview else ""
            program = [
                sys.executable,
                driver_exec.__file__,
                str(preview_write),
                str(self._lifetime),
                driver["command"],
                *driver["args"],
            ]
            child = await asyncio.create_subprocess_exec(
                *program,
                stdin=stdin_read,
                stdout=stdout_write,
                stderr=stderr_write,
                env=env,
                pass_fds=tuple(fd for fd in (preview_write, self._lifetime) if fd >= 0),
                # Its own process group: a reset of the worker's group does not cut its cleanup short.
                start_new_session=True,
            )
            give = [stdin_write, stdout_read, stderr_read] + ([preview_read] if preview else [])
        finally:
            for fd in made:
                if fd not in give:
                    os.close(fd)

        def send_signal(number):
            if child.returncode is None:
                child.send_signal(number)

        return _Started(child.pid, False, give, child.wait, send_signal)


def _launch_error(error):
    # A launch failure's text is Launch Services' or the session's own (macos_app.start_app); anything else is
    # named by type only, as the session does for other unexpected failures.
    if isinstance(error, (RuntimeError, ValueError)):
        return str(error)
    return f"The helper could not start ({type(error).__name__})."


async def _closed(channel):
    "Returns when the worker closes the channel."
    while True:
        await _ready(channel)
        try:
            if not channel.recv(1, socket.MSG_PEEK):
                return
        except (BlockingIOError, InterruptedError):
            continue
        except OSError:
            return
        # A request before the reply is not part of the protocol; leave it for the signal reader.
        await asyncio.sleep(0.05)


async def _signals(channel, started):
    lines = _Lines(channel)
    try:
        while True:
            message = await lines.next()
            if message is None:
                return
            number = _SIGNALS.get(message.get("signal")) if message.get("op") == "signal" else None
            if number is None:
                raise ValueError("helper broker: unexpected message")
            try:
                started.send_signal(number)
            except ProcessLookupError:
                pass
    except (OSError, ValueError):
        _LOG.debug("The worker's helper channel ended.", exc_info=True)
    finally:
        lines.close()
