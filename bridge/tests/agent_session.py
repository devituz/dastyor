"""What the tests of the session need: a scripted agent, and a session that starts one.

The app only ever starts a driven task, whose steps come from another agent. Most rules of the session and of the
approval code are easier to test with an agent that plays a script: ``Session`` here adds a ``start`` command that runs
one through the same ``_begin`` that a driven task goes through.
"""

import asyncio
import json
from types import MappingProxyType
from typing import Any, Sequence

from dastyor_bridge import session as session_module
from dastyor_bridge.agent_port import Authorize, OnEvent
from dastyor_bridge.protocol import Command, parse_command

TOOL = "computer_use"


class FakeAgent:
    """Makes each scripted (title, code) call that is authorized, in order."""

    def __init__(self, script: Sequence[tuple[str, str]], step_delay: float = 0.0):
        self._script = tuple(script)
        self._step_delay = step_delay

    async def run(self, query: str, conversation_id: str, on_event: OnEvent, authorize: Authorize) -> str:
        made = 0
        for title, code in self._script:
            if await authorize(title, code) is not None:
                continue
            on_event("tool_call", {"name": TOOL, "arguments": {"code": code, "title": title}})
            await asyncio.sleep(self._step_delay)
            on_event("tool_result", {"name": TOOL, "result": {}})
            made += 1
        total = len(self._script)
        return f"Finished all {total} steps" if made == total else f"Finished {made} of {total} steps"

    async def close(self) -> None:
        """Nothing to let go of."""


class Session(session_module.Session):
    def __init__(self, agent: Any, emit, **options: Any):
        super().__init__(emit, **options)
        self._agent = agent
        self._commands["start"] = self._start

    async def _start(self, command: Command) -> None:
        self._take_mode(command)
        await self._begin(command.task, command.text, self._agent)


def command(kind: str, **fields: Any) -> Command:
    """The command the bridge reads from a line with these fields; ``start`` is the tests' own."""
    if kind == "start":
        return Command(kind, MappingProxyType(fields))
    parsed = parse_command(json.dumps({"dir": "command", "type": kind, **fields}))
    assert parsed is not None
    return parsed
