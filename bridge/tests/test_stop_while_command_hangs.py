"""Stop and pause while an earlier command is still at work: they halt the task as they are read, not in their turn.

The real read loop and session run here; the earlier command is a ``set_mode`` that a stand-in holds up.
"""

import asyncio
import json
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, nullcontext
from types import SimpleNamespace

import pytest

from dastyor_bridge.scope import EveryApp
from dastyor_bridge.server import serve

from .agent_session import Session, command

STEP_S = 0.02
HALT_WITHIN_S = 0.2  # generous: a stop that is read halts the task before its next step
WATCH_S = 0.4
START = {"type": "start", "task": "t1", "text": "Select every row", "mode": "act"}
STOP = {"type": "stop", "task": "t1"}
PAUSE = {"type": "pause", "task": "t1"}
RESUME = {"type": "resume", "task": "t1"}
HANGS = {"type": "set_mode", "mode": "act"}


async def until(condition) -> None:
    async with asyncio.timeout(5):
        while not condition():
            await asyncio.sleep(0.005)


class Clicks:
    """Asks before each step, as an agent does, and notes when the step was let through."""

    def __init__(self) -> None:
        self.at: list[float] = []

    async def run(self, query, conversation_id, on_event, authorize):
        while True:
            if await authorize("Selecting the next row", "app.element(2).click()") is None:
                self.at.append(asyncio.get_running_loop().time())
            await asyncio.sleep(STEP_S)

    async def close(self) -> None: ...


class Bridge:
    def __init__(self) -> None:
        self.agent, self.events = Clicks(), []
        self.go = asyncio.Event()  # what the command that hangs waits for
        self.session = Session(self.agent, self.events.append, scope=EveryApp())

        async def hangs(command) -> None:
            await self.go.wait()

        self.session._commands["set_mode"] = hangs
        self._lines: asyncio.Queue[str] = asyncio.Queue()
        self._serving = asyncio.create_task(serve(self._lines.get, self.session))

    def send(self, *commands: dict) -> float:
        """Write the commands as the app does, one line each; the time they were sent."""
        for each in commands:
            self._lines.put_nowait(json.dumps({"dir": "command", **each}))
        return asyncio.get_running_loop().time()

    def steps_after(self, moment: float) -> int:
        return sum(at > moment for at in self.agent.at)

    async def end(self) -> None:
        self.go.set()
        self._lines.put_nowait("")
        await self._serving


@asynccontextmanager
async def bridge_at_work() -> AsyncIterator[Bridge]:
    bridge = Bridge()
    try:
        await bridge.session.handle(command(**{"kind" if k == "type" else k: v for k, v in START.items()}))
        await until(lambda: len(bridge.agent.at) >= 3)
        yield bridge
    finally:
        await bridge.end()


async def steps_too_late(bridge: Bridge, *commands: dict) -> int:
    sent = bridge.send(*commands)
    await asyncio.sleep(WATCH_S)
    return bridge.steps_after(sent + HALT_WITHIN_S)


@pytest.mark.parametrize("halt", [STOP, PAUSE], ids=["stop", "pause"])
async def test_the_task_halts_while_an_earlier_command_hangs(halt):
    async with bridge_at_work() as bridge:
        assert await steps_too_late(bridge, HANGS, halt) == 0


async def test_the_task_goes_on_without_a_stop():
    async with bridge_at_work() as bridge:
        assert await steps_too_late(bridge, HANGS) > 0  # so the steps counted above are the task's own


@pytest.mark.parametrize("commands", [
    pytest.param([RESUME, PAUSE], id="resume then pause"),
    pytest.param([PAUSE, RESUME, PAUSE], id="pause, resume, pause"),
    pytest.param([RESUME, STOP], id="resume then stop"),
])
async def test_an_earlier_resume_does_not_let_go_of_a_later_halt(commands):
    async with bridge_at_work() as bridge:
        assert await steps_too_late(bridge, PAUSE, HANGS, *commands) == 0
        bridge.go.set()  # the commands get their turn
        await until(lambda: not bridge.session._ahead)
        turn = asyncio.get_running_loop().time()
        await asyncio.sleep(4 * STEP_S)
        assert bridge.steps_after(turn) == 0


async def test_a_resume_after_the_pause_lets_the_task_go_on():
    async with bridge_at_work() as bridge:
        assert await steps_too_late(bridge, PAUSE, RESUME) > 0


async def test_a_stop_for_another_task_halts_nothing():
    async with bridge_at_work() as bridge:
        assert await steps_too_late(bridge, {"type": "stop", "task": "t0"}) > 0
        assert bridge.session._running() and not [e for e in bridge.events if e.type == "stopped"]


def told(**fields):
    return command(fields.pop("type"), **fields)


class Asks(Clicks):
    """Asks the user about one step, and notes whether it was let through."""

    def __init__(self) -> None:
        self.answers: list[str | None] = []

    async def run(self, query, conversation_id, on_event, authorize):
        self.answers.append(await authorize("Send the reply", "app.element(2).click()"))
        await asyncio.sleep(30)


@pytest.mark.parametrize("halt", [None, STOP, PAUSE], ids=["nothing", "stop", "pause"])
async def test_a_yes_before_a_late_read_halt_runs_nothing(halt):
    agent, events = Asks(), []
    session = Session(agent, events.append, scope=EveryApp())
    await session.handle(told(**START))
    await until(lambda: any(event.type == "confirm" for event in events))
    question = next(event for event in events if event.type == "confirm").fields["id"]
    if halt is not None:
        session.arrived(told(**halt))
    await session.handle(told(type="answer", task="t1", id=question, allow=True))
    await asyncio.sleep(4 * STEP_S)
    assert (None in agent.answers) == (halt is None)
    await session.close()


class EndsWhenHalted(Clicks):
    """Ends by itself once its call is cut, as an agent does that answers the note of the cut call."""

    def __init__(self, fails: bool) -> None:
        self.fails, self.over = fails, False

    async def run(self, query, conversation_id, on_event, authorize):
        await authorize.held()
        self.over = True
        if self.fails:
            raise RuntimeError("the call was cut")
        return "Finished."


@pytest.mark.parametrize("fails", [False, True], ids=["answers", "fails"])
async def test_a_task_that_ends_before_the_stop_s_turn_was_stopped(fails):
    agent, events = EndsWhenHalted(fails), []
    session = Session(agent, events.append, scope=EveryApp())
    await session.handle(told(**START))
    await asyncio.sleep(0)
    session.arrived(halt := told(**STOP))
    await until(lambda: agent.over)
    await asyncio.sleep(0.02)
    ends = ("done", "failed", "stopped")
    assert not [event for event in events if event.type in ends]
    await session.handle(halt)
    assert [event.type for event in events if event.type in ends] == ["stopped"]
    await session.close()


@pytest.mark.parametrize("telling_fails", [False, True])
async def test_a_step_sent_before_a_pause_counts_as_sent_before_it(telling_fails):
    """The step is refused after Resume, as when the pause was read after it (``Driver._carry_out``)."""
    session = Session(Clicks(), lambda event: None, scope=EveryApp())
    step = {"type": "step", "task": "t1", "title": "Click", "code": "app.element(2).click()"}
    sent = [told(**step, id="s1"), told(**PAUSE), told(**step, id="s2")]
    await session.handle(told(**START))
    holds = []
    session._driver_of = lambda task: SimpleNamespace(step=lambda *args, holds: seen.append(holds))
    if telling_fails:
        def paused(**_):
            raise RuntimeError("the question could not be taken back")
        session._authorize.paused = paused
    seen, before = holds, session._arbiter.epoch
    for each in sent:
        with pytest.raises(RuntimeError) if telling_fails and each.type == "pause" else nullcontext():
            session.arrived(each)
    for each in sent:
        await session.handle(each)
    assert holds == [before, before + 1] and session._arbiter.epoch == before + 1
    await session.close()
