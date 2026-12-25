# Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.

"""What the host's model last saw of each numbered element, checked just before an action on it by number.

A host's model plans an action on the element numbers of a read it got one model turn earlier. An app may rename the
control under that number in the meantime ("Beta" becomes "Pay"). With the host opted in (``VARIABLE`` set to 1 in the
server's environment), the role and name (and identifier, when both have one) of each numbered element are kept as
they were read, and an action on an element by number first reads that element alone again: a different role, name or
identifier, and the action is not sent. A value or a state (checked, selected, focused, a field's text) is never
compared.

What the element is compared with: only reads whose output went back to the host, in a call the host marked as one
whose output its model gets (``model``) or as its own read of the element that it judged (``judged``). Any other
read, including a read earlier in the same call (its output has not reached the model yet) and the reads of a call
that failed or was cancelled, leaves it as it was. A number with no such read runs as before; one with such a read
whose element cannot be read again just before the action is refused too. The log keeps the kind of action and a
count, never what the element shows.

Not covered: elements found by name (matched just before), a Target passed to ``computer.click``, coordinates and
visual handles.
"""

from __future__ import annotations

import logging
import os
from contextlib import contextmanager
from contextvars import ContextVar
from typing import Any, Mapping

from computer_use.diagnostics import local_failure

REVISION = 1
VARIABLE = "COMPUTER_USE_ELEMENT_BASELINE"
META_KEY = "computer-use-baseline"  # the request metadata a host marks a call with
ARGUMENT = "_baseline"  # how a host gives the mark to the client, which sends it as metadata, never as an argument
MARKS = frozenset({"model", "judged"})
FIELDS = ("role", "name", "identifier")
_LONGEST = 256

_LOG = logging.getLogger(__name__)

# In the MCP server: the mark of the call being sent to the worker.
CALL_MARK: ContextVar[str | None] = ContextVar("computer_use_baseline_mark", default=None)

_baseline: dict[tuple[str, str], dict[str, str]] = {}  # (driver session, number) -> identity
_pending: list[tuple[tuple[str, str], dict[str, str]]] = []  # reads of the call under way, in order
# Reads made while one public read looks several times: they count only when the one they belong to is shown.
_held: ContextVar[list[tuple[tuple[str, str], dict[str, str]]] | None] = ContextVar("held_reads", default=None)
_mark: str | None = None
_missing = 0


def enabled() -> bool:
    return os.environ.get(VARIABLE) == "1"


def mark_of(metadata: Mapping[str, Any] | None) -> str | None:
    """The host's mark in a request's metadata, if it is one of ``MARKS``."""
    mark = (metadata or {}).get(META_KEY)
    return mark if mark in MARKS else None


def message_fields() -> dict[str, str]:
    """What the server adds to the message that sends a call to the worker."""
    mark = CALL_MARK.get()
    return {"baseline": mark} if mark in MARKS else {}


def forget() -> None:
    global _mark, _missing
    _baseline.clear()
    _pending.clear()
    _mark, _missing = None, 0


def run_started(mark: object) -> None:
    """A call starts in the worker, with the host's mark (None: its reads set nothing)."""
    global _mark
    _pending.clear()
    _mark = mark if mark in MARKS else None


def run_delivered(complete: bool) -> None:
    """The call ended. When it finished and its output went back to the host (``complete``), a marked call's reads
    become what each number is compared with; a failed or cancelled call's reads set nothing."""
    global _mark
    if complete and _mark is not None:
        for key, identity in _pending:
            _baseline[key] = identity
    _pending.clear()
    _mark = None


@contextmanager
def hold():
    """Keep what the reads made here number apart from what the host's model saw."""
    token = _held.set([])
    try:
        yield
    finally:
        _held.reset(token)


def take_held() -> list[tuple[tuple[str, str], dict[str, str]]]:
    """What was numbered here since the last time this was asked."""
    held = _held.get()
    if held is None:
        return []
    taken, held[:] = list(held), []
    return taken


def keep(numbered: list[tuple[tuple[str, str], dict[str, str]]]) -> None:
    """The read that numbered these is shown after all."""
    _pending.extend(numbered)


def observed(snapshots: Mapping[str, Mapping[str, Any]], capture: Any) -> None:
    """A read numbered these elements (number -> snapshot); ``capture`` is the read's own record of them."""
    if not enabled():
        return
    view = getattr(capture, "node_view", None)
    if view is None:
        return
    for number, snapshot in snapshots.items():
        binding = snapshot["binding"]
        try:
            identity = _identity(view(binding.node, FIELDS))
        except (ValueError, RuntimeError, KeyError):
            continue
        if identity:
            held = _held.get()
            (_pending if held is None else held).append(((binding.session, str(number)), identity))


def baseline_of(snapshot: Mapping[str, Any]) -> dict[str, str] | None:
    number = (snapshot.get("source") or {}).get("ref")
    return _baseline.get((snapshot["binding"].session, str(number))) if number is not None else None


async def check(controller: Any, snapshot: Mapping[str, Any], intent: str) -> None:
    """Before an action on an element given by number: raise, with nothing sent, when it is not the element the
    host's model last saw under that number."""
    global _missing
    if not enabled():
        return
    before = baseline_of(snapshot)
    if before is None:
        _missing += 1
        _LOG.info("Element check: no baseline for a %s action (%d so far).", intent, _missing)
        return
    binding = snapshot["binding"]
    number = snapshot["source"]["ref"]
    try:
        tree = await controller.reader.reader.read(binding, scope_kind=snapshot.get("scope_kind"), max_nodes=1)
        capture = tree.capture
        now = (_identity(capture.node_view(binding.node, FIELDS))
               if binding.node is not None and capture.contains_observed(binding.node) else None)
    except Exception as error:  # pylint: disable=broad-exception-caught - a check that cannot be made refuses
        _LOG.info("Element check: a %s action's element could not be read (%s).", intent, type(error).__name__)
        now = None
    if now is None:
        _LOG.info("Element check: a %s action's element was not read again; the action is not sent.", intent)
        raise local_failure(
            f"Element {number} could not be read again before this action, so it could not be checked against what "
            "was last read of it. Nothing was done for this action; earlier actions in this call ran. Read the window "
            "again and decide from what it shows now.",
            "stale_target",
            f"Element {number}",
        )
    if not _same(before, now):
        raise local_failure(
            f"Element {number} changed since it was last read: it was {_said(before)}, it is now {_said(now)}. "
            "Nothing was done for this action; earlier actions in this call ran. Read the window again and decide "
            "from what it shows now.",
            "stale_target",
            f"Element {number}",
        )


def _identity(view: Mapping[str, Any] | None) -> dict[str, str]:
    return {key: value.strip() for key, value in (view or {}).items()
            if key in FIELDS and isinstance(value, str) and value.strip() and len(value) <= _LONGEST}


def _same(before: Mapping[str, str], now: Mapping[str, str]) -> bool:
    if before.get("role") != now.get("role") or before.get("name") != now.get("name"):
        return False
    return not (before.get("identifier") and now.get("identifier") and before["identifier"] != now["identifier"])


def _said(identity: Mapping[str, str]) -> str:
    role = identity.get("role") or "element"
    return f"{role} {identity['name']!r}" if identity.get("name") else f"{role} with no name"
