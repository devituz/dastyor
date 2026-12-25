"""Why a task failed, in one line a person can act on."""

import re
from collections.abc import Iterator

PLAIN_FAILURE = "The task stopped unexpectedly"


class AgentFailed(RuntimeError):
    """Why the task ends, in words for the user."""


def _causes(error: BaseException) -> Iterator[BaseException]:
    """The error and everything that caused it, outermost first."""
    seen = set()
    current: BaseException | None = error
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        yield current
        current = current.__cause__ or current.__context__


def _first_line(text: str) -> str:
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    return lines[0] if lines else ""


def reason_for(error: BaseException) -> str:
    """The first line of the innermost message that says more than its class."""
    lines = (_first_line(str(cause)) for cause in reversed(list(_causes(error))))
    return next((line for line in lines if line and not re.fullmatch(r"\w*(Error|Exception)", line)), PLAIN_FAILURE)
