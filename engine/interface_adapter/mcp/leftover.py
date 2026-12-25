"""What a call's code left running in the worker after it ended: threads and child processes that are not the
driver's own.

The SDK refuses commands once a call has ended, but a thread or a program the code started is not the SDK's: it
can go on acting (ctypes, osascript, xdotool) with nobody checking. The runtime reports what it finds with the
call's result, and the session resets the worker (its whole process group) when there is any.

What is the driver's own is told by what it is, never by where the code came from (text run through exec, a
Timer, a thread started with _thread are code too):

- threads: those running when the worker had started (``started``), the threads of the event loop's default
  executor (each call's code runs in one, which then waits for the next), the watcher waiting for a process
  the SDK started (asyncio on POSIX, _Driver on Windows), and the threads the driver starts later, by name
  (``DRIVER_THREADS``). Every other thread counts, with or without Python frames;
- processes: listed by the session (below), less those the SDK started (``own``: its native helper, an app
  launcher). Every other one counts, whenever it was started.

Threads can be seen only from inside the worker, so they are counted there. Processes are listed by the session,
from outside the worker (``posix_strays``, ``job_strays``): code that got past Dastyor's check could change
what the worker reports, but not the process table. The worker's report says only which processes the SDK started
(``owned``), and the session takes that only for a process whose place fits (a direct child of the worker that
leads its own session, as the native helper does; macOS's ``open`` launcher).

Not seen: native threads made through ctypes; a program that left both the worker's process group and its
descendants (setsid and a double fork, ``open -a``, ``launchctl``); on Windows one started outside the worker's job
(WMI, schtasks, COM). All need the code to reach the system past the SDK first.
"""

import _thread
import asyncio
import os
import sys
import threading

# Threads the driver starts in the worker by itself after it has started, by name (computer-use a42ba92): the
# SDK's session server (computer_use_engine/client/execution.py). The runtime's own work runs in the event loop's
# default executor (asyncio.to_thread), told apart by that executor.
DRIVER_THREADS = frozenset({"computer-use-session"})

# Dastyor's patch 0003, as its bridge checks for it (bridge/dastyor_bridge/driver_patches.py): raised with
# each change to the patch that the bridge relies on.
REVISION = 7

# Processes the SDK itself started from the worker (its native helper, an app launcher): not the code's.
OWNED: set[int] = set()
_STARTED_THREADS: set[int] = set()


def own(pid: int | None) -> None:
    """Record a process the SDK started, and tell the session at once (an ``owned`` diagnostic): a reset during
    the call that started it must not take it for the code's (review 12-18). The session still takes it only
    where it fits (``posix_strays``)."""
    if pid is not None:
        OWNED.add(pid)
        try:
            from computer_use.diagnostics import diagnostic

            diagnostic({"kind": "owned", "pid": pid})
        except Exception:  # noqa: BLE001 - the engine without the MCP worker; the call's end still reports it
            pass


def started() -> None:
    """What runs once the worker has started and set itself up, before its first call: the driver's."""
    _STARTED_THREADS.clear()
    _STARTED_THREADS.update(thread.ident for thread in threading.enumerate())


def _waits_for_owned(thread: threading.Thread) -> bool:
    """The SDK helper's exit watcher on Windows, or asyncio's ThreadedChildWatcher on POSIX."""
    target = getattr(thread, "_target", None)
    windows = sys.modules.get("computer_use.native.windows_process")  # absent on the older Linux pin
    if windows is not None and getattr(target, "__func__", None) is windows._Driver._wait_process:
        # The Windows driver blocks on its Popen handle across calls. A matching thread name alone is not enough.
        driver = getattr(target, "__self__", None)
        return isinstance(driver, windows._Driver) and driver.pid in OWNED
    arguments = getattr(thread, "_args", ())
    return (getattr(target, "__name__", None) == "_do_waitpid"
            and getattr(getattr(target, "__func__", None), "__module__", None) == "asyncio.unix_events"
            and len(arguments) > 1 and arguments[1] in OWNED)


def _drivers_threads() -> set[int]:
    idents = set(_STARTED_THREADS)
    idents.add(threading.main_thread().ident)
    idents.add(threading.get_ident())
    try:
        executor = getattr(asyncio.get_running_loop(), "_default_executor", None)
    except RuntimeError:
        executor = None
    idents.update(thread.ident for thread in getattr(executor, "_threads", ()))
    idents.update(thread.ident for thread in threading.enumerate()
                  if thread.name in DRIVER_THREADS or _waits_for_owned(thread))
    return idents


def threads() -> int:
    """Threads running now that are not the driver's: counted from the threads with Python frames, and from the
    interpreter's count of threads it started, which includes one that runs a built-in function and so has none
    (``_thread.start_new_thread(time.sleep, ...)``)."""
    drivers = _drivers_threads()
    framed = {ident for ident in sys._current_frames() if ident not in drivers}
    main = threading.main_thread()
    # _thread._count(): threads started by _thread (threading's too) still running, the main thread left out.
    started_drivers = sum(1 for thread in threading.enumerate()
                          if thread.ident in drivers and thread is not main and thread.is_alive()
                          and not isinstance(thread, threading._DummyThread))
    return max(len(framed), _thread._count() - started_drivers)


def job_strays(members, processes, spawned, reported, helpers, helper_image=None):
    """Windows: the processes in the worker's job that are not the driver's, from a listing of the job (``members``)
    and of all processes (``processes``: {pid: (parent, image name)}).

    The driver's: the process spawned as the worker and the worker as it reported itself before any code ran
    (``reported``; a virtual environment's python.exe is a launcher that starts the real interpreter as its child),
    taken only as that launcher's child; the native helpers (``helpers``, from the SDK's connection diagnostic),
    taken only as a direct child of the worker with the helper's image name (``helper_image``), and what they
    started, as an app opened; and the console host Windows attaches to any of those."""
    def parent(pid):
        entry = processes.get(pid)
        return entry[0] if entry else None

    def image(pid):
        entry = processes.get(pid)
        return entry[1] if entry else ""

    def chain(pid):
        seen = []
        while pid is not None and pid not in seen:
            seen.append(pid)
            pid = parent(pid)
        return seen

    worker = reported if reported is not None and parent(reported) == spawned else spawned
    drivers = {spawned, worker}
    helpers = {pid for pid in helpers if parent(pid) == worker
               and (helper_image is None or image(pid) == helper_image.lower())}
    stray = set()
    for pid in set(members) - drivers - helpers:
        if any(at in helpers for at in chain(pid)[1:]):
            continue  # a helper's (it unwinds held input once the worker ends; what it opened stays)
        if image(pid) == "conhost.exe" and parent(pid) in drivers | helpers:
            continue
        stray.add(pid)
    return stray


def _libproc():
    import ctypes

    return ctypes, ctypes.CDLL("/usr/lib/libproc.dylib", use_errno=True)


def _macos_list(function, argument) -> set[int]:
    ctypes, libproc = _libproc()
    size = 256
    while True:
        buffer = (ctypes.c_int * size)()
        count = getattr(libproc, function)(argument, buffer, ctypes.sizeof(buffer))
        if count < 0:
            raise OSError(ctypes.get_errno(), f"{function} failed")
        # The calls return the number of pids on macOS 14+; older systems returned bytes.
        pids = count if count <= size else count // ctypes.sizeof(ctypes.c_int)
        if pids < size:
            return {buffer[i] for i in range(pids) if buffer[i] > 0}
        size *= 4


def _macos_path(pid: int) -> str:
    ctypes, libproc = _libproc()
    buffer = ctypes.create_string_buffer(4096)
    return buffer.value.decode(errors="replace") if libproc.proc_pidpath(pid, buffer, 4096) > 0 else ""


def _macos_table(worker: int) -> tuple[set[int], set[int]]:
    """The worker's process group and its descendants; and its direct children."""
    found = _macos_list("proc_listpgrppids", worker)
    direct = _macos_list("proc_listchildpids", worker)
    todo = list(direct)
    found |= direct
    while todo:
        for child in _macos_list("proc_listchildpids", todo.pop()):
            if child not in found:
                found.add(child)
                todo.append(child)
    return found, direct


def _linux_table(worker: int) -> tuple[set[int], set[int]]:
    parents: dict[int, int] = {}
    group = set()
    for name in os.listdir("/proc"):
        if not name.isdigit():
            continue
        try:
            with open(f"/proc/{name}/stat", "rb") as stat:
                fields = stat.read().rsplit(b")", 1)[1].split()
        except OSError:
            continue  # it ended meanwhile
        pid, parent, pgid = int(name), int(fields[1]), int(fields[2])
        parents[pid] = parent
        if pgid == worker:
            group.add(pid)
    children: dict[int, set[int]] = {}
    for pid, parent in parents.items():
        children.setdefault(parent, set()).add(pid)
    found, todo = set(group), [worker]
    while todo:
        for child in children.get(todo.pop(), ()):
            if child not in found:
                found.add(child)
                todo.append(child)
    return found, children.get(worker, set())


def posix_strays(worker: int, owned) -> set[int]:
    """POSIX, from outside the worker: what its code left running. The worker's process group (its pid: it leads a
    session of its own) with what left it but is still a descendant (setsid), and what left the descendants but not
    the group (a grandchild orphaned by ``sh -c "x &"``); less the worker and the processes the SDK started
    (``owned``, as the worker reports them, taken only for a direct child of the worker that leads its own session,
    as the native helper does, or is macOS's ``open`` launcher of it), with what they started. Raises OSError when
    the processes cannot be listed."""
    found, direct = _macos_table(worker) if sys.platform == "darwin" else _linux_table(worker)
    found.discard(worker)
    sdk = set()
    for pid in set(owned) & direct:
        try:
            leads = os.getsid(pid) == pid
        except OSError:
            continue
        if leads or (sys.platform == "darwin" and _macos_path(pid) == "/usr/bin/open"):
            sdk.add(pid)
    if not sdk:
        return found
    table = _macos_table if sys.platform == "darwin" else _linux_table
    for pid in list(sdk):
        try:
            under, _ = table(pid)
        except OSError:
            continue
        sdk |= under
    return found - sdk
