# Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.

"""Launch the macOS bundle as the app responsible for desktop permissions.

Changed for Dastyor: one permission guide at a time.
"""

import asyncio
import math
import os
import signal
import socket
import subprocess
from contextlib import ExitStack, suppress
from pathlib import Path
from tempfile import TemporaryDirectory, TemporaryFile

# Darwin <sys/un.h>. Python does not expose LOCAL_PEERPID on all versions.
_SOL_LOCAL, _LOCAL_PEERPID = 0, 2


def _launch(bundle):
    return ["/usr/bin/open", "-n", "-g", "-a", str(Path(bundle).resolve())]


def prepare_window_sharing(computer, windows, *, timeout=120):
    """Prepare exact host-chosen (WID, PID) pairs using the system picker on a fresh Computer."""
    if type(timeout) not in (int, float) or not math.isfinite(timeout) or timeout <= 0:
        raise ValueError("Picker timeout must be a positive finite number of seconds.")
    targets = {}
    for window, pid in windows:
        valid_window = type(window) is int and 0 < window <= 0xFFFFFFFF
        valid_pid = type(pid) is int and 1 < pid <= 0x7FFFFFFF
        if not valid_window or not valid_pid:
            raise ValueError("Picker targets must be valid WindowServer window IDs and application process IDs.")
        if window in targets and targets[window] != pid:
            raise ValueError("One picker window ID cannot have two requested owners.")
        targets[window] = pid
    if not targets:
        raise ValueError("Select at least one exact window to prepare with the picker.")
    # The host prepares the same long-lived connection that will serve the SDK.
    # pylint: disable=protected-access
    connection = computer._controller.transport
    computer._executor.run(lambda: connection._prepare_picker(tuple(targets.items()), timeout))


def read_permissions(bundle, *, timeout):
    """Run the permission command under the same identity as the SDK driver."""
    from computer_use.json import loads

    with TemporaryDirectory(prefix="dastyor-helper-permissions-") as directory:
        output = Path(directory) / "status.json"
        result = subprocess.run(
            [*_launch(bundle), "-W", "--stdout", str(output), "--args", "--check-permissions"],
            stdin=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
            text=True,
            timeout=timeout,
            check=False,
        )
        if result.returncode or not output.is_file():
            raise RuntimeError(result.stderr.strip() or f"Dastyor Helper permission check failed ({result.returncode}).")
        status = loads(output.read_bytes())
        if not isinstance(status, dict):
            raise TypeError("Invalid Dastyor Helper permission response")
        return status


def _close_open_guides(bundle):
    """End the guides opened before: a second press of the button moves on, it does not add a window."""
    guide = f"{Path(bundle).resolve() / 'Contents/MacOS/computer-use-driver'} --permission-guide"
    table = subprocess.run(["/bin/ps", "-axwwo", "pid=,uid=,args="], capture_output=True, text=True, errors="replace", check=False)
    for line in table.stdout.splitlines():
        pid, uid, command = (*line.split(None, 2), "", "", "")[:3]
        if command == guide and uid == str(os.getuid()):
            with suppress(ProcessLookupError, PermissionError):
                os.kill(int(pid), signal.SIGTERM)


def open_permission_guide(bundle, *, timeout):
    _close_open_guides(bundle)
    result = subprocess.run(
        [*_launch(bundle), "--args", "--permission-guide"],
        stdin=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        text=True,
        timeout=timeout,
        check=False,
    )
    if result.returncode:
        detail = result.stderr.strip() or f"Dastyor Helper permission guide failed to open ({result.returncode})."
        raise RuntimeError(detail)


def _pipe(read_owner, write_owner):
    read_fd, write_fd = os.pipe()
    return (
        read_owner.enter_context(os.fdopen(read_fd, "rb", buffering=0)),
        write_owner.enter_context(os.fdopen(write_fd, "wb", buffering=0)),
    )


async def _reader(loop, file, owner):
    reader = asyncio.StreamReader()
    transport, _ = await loop.connect_read_pipe(lambda: asyncio.StreamReaderProtocol(reader), file)
    owner.callback(transport.close)
    return reader


def _own_child(pid):
    """Tell the worker's leftover check (computer_use_mcp.leftover) that this process is the SDK's own."""
    try:
        from computer_use_mcp.leftover import own
    except ImportError:  # the engine without the MCP worker
        return
    own(pid)


class MacAppProcess:
    """The driver's streams and PID, with Launch Services waiting for its exit."""

    def __init__(self, launcher, pid, stdin, stdout, stderr):
        self._launcher = launcher
        self.pid, self.stdin, self.stdout, self.stderr = pid, stdin, stdout, stderr

    @property
    def returncode(self):
        return self._launcher.returncode

    async def wait(self):
        return await self._launcher.wait()

    def kill(self):
        if self.returncode is None:
            os.kill(self.pid, signal.SIGKILL)


async def start_app(bundle, *, lifetime_fd, picker_windows=None):
    """Hand the existing protocol pipes to a fresh Launch Services app instance."""
    loop = asyncio.get_running_loop()
    launcher, pid, descriptors = await launch_app(bundle, lifetime_fd=lifetime_fd, picker_windows=picker_windows)
    with ExitStack() as host:
        input_write, output_read, error_read = (
            host.enter_context(os.fdopen(fd, mode, buffering=0)) for fd, mode in zip(descriptors, ("wb", "rb", "rb"))
        )
        stdin, _ = await loop.connect_write_pipe(asyncio.Protocol, input_write)
        host.callback(stdin.close)
        stdout = await _reader(loop, output_read, host)
        stderr = await _reader(loop, error_read, host)
        host.pop_all()  # The asyncio transports now own their end of each pipe.
    return MacAppProcess(launcher, pid, stdin, stdout, stderr)


async def launch_app(bundle, *, lifetime_fd, picker_windows=None):
    """Start a fresh Launch Services app instance on new protocol pipes.

    Returns the ``open -W`` launcher, the app's pid and the host's ends of its stdin, stdout and stderr pipes, as
    descriptors the caller owns. The MCP session starts the app this way for its worker (helper_broker).
    """
    loop = asyncio.get_running_loop()
    # Darwin Unix socket paths are limited to 103 bytes. Use a private directory
    # on a short path independent of the installation and TMPDIR.
    with (
        TemporaryDirectory(prefix="dastyor-helper-", dir="/tmp") as directory,
        TemporaryFile() as launch_log,
        socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as listener,
        ExitStack() as host,
        ExitStack() as app,
    ):
        endpoint = str(Path(directory) / "stdio")
        listener.bind(endpoint)
        listener.listen(1)
        listener.setblocking(False)
        input_read, input_write = _pipe(app, host)
        output_read, output_write = _pipe(host, app)
        error_read, error_write = _pipe(host, app)
        arguments = ["--connect-stdio", endpoint]
        if picker_windows is not None:
            arguments.append("--capture-picker-only")
            for window, pid in picker_windows:
                arguments.extend(("--capture-picker-window", f"{window}:{pid}"))
        launcher = await asyncio.create_subprocess_exec(
            *_launch(bundle),
            "-W", "--args", *arguments,
            stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.DEVNULL,
            stderr=launch_log,
        )
        _own_child(launcher.pid)
        accepted = asyncio.create_task(loop.sock_accept(listener))
        exited = asyncio.create_task(launcher.wait())
        try:
            await asyncio.wait((accepted, exited), return_when=asyncio.FIRST_COMPLETED)
            if not accepted.done():
                launch_log.seek(0)
                detail = launch_log.read().decode(errors="replace").strip()
                raise RuntimeError(detail or "Dastyor Helper exited before connecting to the SDK.")
            peer, _ = accepted.result()
            pid = peer.getsockopt(_SOL_LOCAL, _LOCAL_PEERPID)
            if pid <= 1:
                raise RuntimeError("Dastyor Helper connected without a process identity.")
            files = [input_read.fileno(), output_write.fileno(), error_write.fileno()]
            if lifetime_fd >= 0:
                files.append(lifetime_fd)
            socket.send_fds(peer, [b"J"], files)
            with ExitStack() as copies:
                descriptors = []
                for file in (input_write, output_read, error_read):
                    descriptors.append(os.dup(file.fileno()))
                    copies.callback(os.close, descriptors[-1])
                copies.pop_all()  # Each copy is the caller's now; a failed copy closes the earlier ones.
        except BaseException:
            # Closing the broker and the pipes also lets a late app exit.
            if launcher.returncode is None:
                with suppress(ProcessLookupError):
                    launcher.kill()
            await launcher.wait()
            raise
        finally:
            accepted.cancel()
            exited.cancel()
            connection, _ = await asyncio.gather(accepted, exited, return_exceptions=True)
            if isinstance(connection, tuple):
                connection[0].close()
        return launcher, pid, tuple(descriptors)
