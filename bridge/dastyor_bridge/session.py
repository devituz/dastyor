"""Carries out the app's commands: one driven task at a time, whose steps come from another agent."""

import asyncio
import logging
from dataclasses import dataclass
from typing import Callable

from .arbiter import Arbiter, pause_button, resume_button, stop, user_input
from .authorizer import YOU_MOVED, Authorizer
from .confirmation import Confirmations
from .driver import NO_TASK, Driver, Driving
from .foreground import Foreground, Shower
from .gate import Gate
from .keys import READY_TIMEOUT
from .protocol import Command, Event, StepAnswer
from .scope import Scope
from .hands_off import POINTER_EVERY, HandsOff
from .pointer import Box
from .run import CALL_ENDED, Run
from .runs_commands import Reader

log = logging.getLogger(__name__)

WATCH_EVERY = 0.25  # how often to look for your mouse and keyboard while the agent works

DEFAULT_MODE = "act"
PAUSED_BY_USER = "Paused"
DRIVING_OFF = "This bridge cannot be driven by another agent"


def _shown_when_refused(mode: str, run: Run) -> Callable[[str, str], None]:
    """How a step the gate refuses still reaches the user: as the plan, as guidance, or not at all."""
    if mode == "dry":
        return lambda title, code: run.planned(title)
    if mode == "guide":
        return run.guided
    return lambda title, code: None


@dataclass
class _Ahead:
    """A halting command that took effect as it was read, before its turn."""

    command: Command
    holds: int = 0  # how many holds it made (``Arbiter.epoch``)


class Session:
    def __init__(
        self,
        emit: Callable[[Event], None],
        confirm: bool = True,
        confirm_all: bool = False,
        keys_timeout: float = READY_TIMEOUT,
        hands_off: HandsOff | None = None,
        watch_every: float = WATCH_EVERY,
        screen: tuple[float, float] | None = None,
        desktop_bounds: Callable[[], Box | None] = lambda: None,
        driving: Driving | None = None,
        *,
        scope: Scope,
        foreground: Foreground | None = None,
        runs_commands: Reader | None = None,
        show: Shower | None = None,
        on_app_gone: Callable[[], None] = lambda: None,
        on_run_ending: Callable[[], Callable[[], None]] = lambda: lambda: None,
        bar: bool = False,
    ):
        self._scope = scope
        self._app_is_gone = False
        self._input_has_ended = False
        self._on_app_gone = on_app_gone
        self._on_run_ending = on_run_ending  # as a run is ended; what it returns is called once the agent has let go
        self._emit = self._to_the_app(emit)
        self._confirm = confirm
        self._confirm_all = confirm_all
        self._keys_timeout = keys_timeout
        self._bar = bar  # whether the app's bar is over the screen, where a click could land on it
        self._hands_off = hands_off
        self._pointer_watch = hands_off if isinstance(hands_off, HandsOff) and hands_off.sees_pointer else None
        self._watch_every = watch_every
        self._screen = screen
        self._desktop_bounds = desktop_bounds
        self._driving = driving
        self._foreground = foreground
        self._runs_commands = runs_commands  # which apps run their input as commands; None: not read (tests, --fake)
        self._show = show  # brings the app a task acts on forward in Act mode; None in the demo
        self._driver: Driver | None = None
        self._mode = DEFAULT_MODE
        # The overlay's Background mode: Act in every way (gate, questions), except that the app a task acts on is not
        # brought forward and your mouse and keyboard never pause it: you go on using the computer while it works. Steps
        # that take over the real mouse and keyboard still ask first (the gate). Sent with drive and set_mode;
        # absent means Act.
        self._background = False
        # The current task's pause on your input (``hands_off``); in Background it counts only during a takeover step.
        self._task_hands_off: HandsOff | None = None
        self._confirmations = Confirmations()
        self._arbiter = Arbiter(confirming=lambda: self._confirmations.waiting)
        self._run: Run | None = None
        self._authorize: Authorizer | None = None
        self._worker: asyncio.Task | None = None
        self._ahead: list[_Ahead] = []  # halting commands that were read and wait for their turn (``arrived``)
        self._commands = {
            "stop": self._stop,
            "pause": self._pause,
            "resume": self._resume,
            "answer": self._answer,
            "set_mode": self._set_mode,
            "keys_ready": self._keys_ready,
            "pointer_ready": self._pointer_ready,
            "drive": self._drive_task,
            "step": self._step,
            "finish": self._finish,
        }

    def arrived(self, command: Command) -> None:
        """A command was read; ``handle`` gets it once those before it are done, which can take seconds. What halts the
        task works now: no next step, and the call under way is cut. ``handle`` does the rest in its turn.

        Only the task that runs now and that the command names is halted. The commands before this one do not undo it:
        a yes given before a pause is void as ever (Authorizer), and see ``_resume`` and ``_step``."""
        halts = command.type in ("stop", "pause")
        if not halts:
            return
        before = self._arbiter.epoch
        self._ahead.append(ahead := _Ahead(command))
        try:
            if self._running() and self._run.task == command.task:
                if command.type == "stop":
                    self._arbiter.signal(stop())
                else:
                    self._pause_by_button()
        finally:  # also when telling others of it fails: a step sent before it must still count as sent before it
            ahead.holds = self._arbiter.epoch - before

    async def handle(self, command: Command) -> None:
        self._ahead = [ahead for ahead in self._ahead if ahead.command is not command]
        await self._commands[command.type](command)

    def _to_the_app(self, emit: Callable[[Event], None]) -> Callable[[Event], None]:
        """``emit``, for as long as the app reads what it writes.

        When writing fails the app is gone (ended by force, say): the current run is stopped there and then, before
        its agent can make another call, and nothing more is written. Raising instead would reach code that is
        handling the stop itself, and turn the cancellation into an error the agent takes as one failed call.
        No run begins after that either (``_begin``)."""

        def send(event: Event) -> None:
            if self._app_is_gone:
                return
            try:
                emit(event)
            except OSError as error:
                self._app_is_gone = True
                log.warning("The app no longer reads the bridge (%s): stopping the task", type(error).__name__)
                self._app_gone()
                return

        return send

    def input_ended(self) -> None:
        """Called from any thread once the app sends nothing more: a request that waits for a run to end does not begin."""
        self._input_has_ended = True

    @property
    def _nobody_sees_it(self) -> bool:
        return self._app_is_gone or self._input_has_ended

    def _app_gone(self) -> None:
        if self._run is not None and not self._run.ended:
            self._arbiter.signal(stop())
        if self._worker is not None:
            self._worker.cancel()
        self._on_app_gone()

    async def close(self) -> None:
        """Stop whatever is running; call when the app goes away.

        The app may be gone already (ended by force): then telling it fails, and the run is stopped all the same.
        """
        try:
            await self._halt()
        except OSError as error:
            log.info("Stopped the task; the app could not be told (%s)", type(error).__name__)
        if self._driver is not None:
            await self._driver.close()

    def _take_mode(self, command: Command) -> None:
        self._mode = command.mode
        self._background = command.fields.get("background") is True

    async def _drive_task(self, command: Command) -> None:
        """Start a task whose steps come from another agent, one step command at a time."""
        if self._driving is None:
            self._emit(Event("failed", {"task": command.task, "reason": DRIVING_OFF, "detail": "nothing changed"}))
            return
        self._take_mode(command)
        await self._begin(command.task, command.text, Driver(self._driving))

    async def _step(self, command: Command) -> None:
        driver = self._driver_of(command.task)
        if driver is None:
            if self._driving is not None:
                self._driving.answer(StepAnswer(command.id, "no_task", note=NO_TASK))
            return
        # As if the holds of commands sent after this step were still to come: the step was asked for before them.
        holds = self._arbiter.epoch - sum(ahead.holds for ahead in self._ahead)
        driver.step(command.id, command.title, command.code, holds=holds)

    async def _finish(self, command: Command) -> None:
        driver = self._driver_of(command.task)
        if driver is not None:
            driver.finish(command.summary)

    def _driver_of(self, task: str) -> Driver | None:
        """The driver of this task while it runs, or None."""
        if not self._running() or self._run.task != task:
            return None
        return self._driver

    async def _stop(self, command: Command) -> None:
        # The active task may have changed since arrived() checked this command.
        # Internal stops without a target still cancel the current run.
        if "task" in command.fields and self._running() and self._run.task != command.task:
            return
        reason = command.fields.get("reason")
        await self._end_run(Run.stopped if reason is None else lambda run: run.incomplete(reason))
        # With no task going too: what an earlier task's code left running in the driver's worker ends.
        if self._driving is not None:
            self._driving.worker.clear_soon()

    async def _pause(self, command: Command) -> None:
        self._pause_by_button()

    def _pause_by_button(self) -> None:
        if self._arbiter.signal(pause_button(PAUSED_BY_USER), running=self._running()) and self._authorize is not None:
            self._authorize.paused(by_your_input=False)

    async def _resume(self, command: Command) -> None:
        self._resume_run()

    def _resume_run(self) -> None:
        if not self._arbiter.signal(resume_button(), running=self._running()):
            return
        if self._authorize is not None:
            self._authorize.resumed()
        # A pause pressed after this Resume was read already: it holds again before any step could wake.
        for ahead in self._ahead:
            if ahead.command.type == "pause" and ahead.command.task == self._run.task:
                before = self._arbiter.epoch
                self._pause_by_button()
                ahead.holds += self._arbiter.epoch - before
                break

    async def _answer(self, command: Command) -> None:
        if self._hands_off is not None:
            self._hands_off.started()
        self._confirmations.answer(command.id, command.allow)

    async def _set_mode(self, command: Command) -> None:
        self._take_mode(command)

    async def _keys_ready(self, command: Command) -> None:
        if self._running() and self._run.task == command.task:
            self._run.keys.ready()

    async def _pointer_ready(self, command: Command) -> None:
        if self._running() and self._run.task == command.task:
            self._run.bar.ready()

    def _note_own_input(self, run: Run, kind: str, data: dict) -> None:
        """The agent's own clicks and keys are not yours: they must not pause it."""
        if self._hands_off is None:
            return
        if kind == "tool_call" and run.sends_input(data):
            self._hands_off.acting()
            if self._pointer_watch is not None and run.may_drag(data):
                self._pointer_watch.may_drag()
        elif kind in CALL_ENDED:
            self._hands_off.acted()

    async def _watch(self, run: Run) -> None:
        """Pause the moment you use the mouse or keyboard, not only just before a step."""
        while not run.ended:
            await asyncio.sleep(self._watch_every)
            self._hands_off.observe()  # busy or not: input that follows on from a start is traced through
            if self._hands_count(run) and self._hands_off.user_active():
                source = self._hands_off.activity_source() if isinstance(self._hands_off, HandsOff) else "activity"
                self._pause_for_hands(source)

    async def _watch_pointer(self, run: Run) -> None:
        """Pause when you keep moving the mouse, also in the middle of one of the agent's own steps, where the time of
        the last input cannot tell you from the agent."""
        while not run.ended:
            await asyncio.sleep(POINTER_EVERY)
            if not self._hands_count(run):
                self._pointer_watch.look_away()
            elif self._pointer_watch.waving():
                self._pause_for_hands("pointer_motion")

    def _hands_count(self, run: Run) -> bool:
        free = self._arbiter.free and not self._confirmations.waiting and not run.ended
        return free and self._hands_pause()

    def _pause_for_hands(self, source: str) -> bool:
        if not self._arbiter.signal(user_input(YOU_MOVED)):
            return False
        if self._authorize is not None:
            self._authorize.paused(by_your_input=True)
        return True

    def _hands_pause(self) -> bool:
        """Whether your mouse and keyboard pause the task now: always in Act; in Background only while a step that
        took them over runs; never in Guide or Dry run, where your hands do the work."""
        if self._mode != "act" or self._task_hands_off is None:
            return False
        return not self._background or (self._authorize is not None and self._authorize.taking_over_now)

    def _running(self) -> bool:
        return self._run is not None and not self._run.ended

    async def _begin(self, task: str, goal: str, driver: Driver) -> None:
        await self._make_way()
        if self._nobody_sees_it:
            return  # nobody would see the run: it does not begin
        self._driver = driver
        run = Run(task, self._emit, self._keys_timeout, screen=self._screen, desktop=self._desktop_bounds)
        self._task_hands_off = self._hands_off
        self._arbiter.begin(run.say, on_resume=self._resumed)
        authorize = Authorizer(
            run,
            Gate(self._mode, self._scope, self._confirm, self._confirm_all),
            self._confirmations,
            self._arbiter,
            on_refused=_shown_when_refused(self._mode, run),
            on_allowed=run.pointed if self._mode == "guide" else lambda title, code: None,
            hands_off=self._task_hands_off,
            # Background mode: your mouse and keyboard pause only a step that takes them over (asked first).
            hands_only_taking_over=self._background,
            foreground=self._foreground,
            # Guiding or a dry run acts on no app; Background mode acts on it where it is.
            show=self._show if self._mode == "act" and not self._background else None,
            bar=self._bar,
            runs_commands=self._runs_commands,
        )
        if self._task_hands_off is not None:
            self._task_hands_off.started()
        self._run = run
        self._authorize = authorize
        run.say("thinking")
        if self._app_is_gone:
            return  # saying so found the app gone
        self._worker = asyncio.create_task(self._drive(driver, run, goal, authorize))

    def _resumed(self) -> None:
        if self._hands_off is not None:
            self._hands_off.started()

    async def _make_way(self) -> None:
        """``_halt`` for the task that begins."""
        if self._worker is not None and self._worker.done():
            self._worker = None
        await self._halt()

    async def _halt(self) -> None:
        """End the current run, if any, and wait until its agent has let go.

        The agent is cancelled even when saying "stopped" fails: once the app is gone every event fails, and a run
        left going would carry on to its next model call and its next input with nobody watching."""
        await self._end_run(Run.stopped)

    async def _end_run(self, say_ended: Callable[[Run], None]) -> None:
        worker, self._worker = self._worker, None
        try:
            if self._run is not None:
                self._arbiter.signal(stop())
                say_ended(self._run)
        finally:
            if worker is not None:
                let_go = self._on_run_ending()
                worker.add_done_callback(lambda _: let_go())
                worker.cancel()
                await asyncio.gather(worker, return_exceptions=True)

    def _halted_early(self, run: Run) -> bool:
        """Whether a stop halted ``run`` as it was read (``arrived``) and has not had its turn: that turn says how the run
        ended. An agent whose call was cut may end by itself before it, which is neither done nor failed."""
        return self._run is run and self._arbiter.stopped and not run.ended

    async def _drive(
        self, driver: Driver, run: Run, goal: str, authorize: Authorizer
    ) -> None:
        worker = asyncio.current_task()

        def heard(kind: str, data: dict) -> None:
            self._note_own_input(run, kind, data)
            was_live = not run.ended
            run.heard(kind, data)
            if kind in CALL_ENDED:
                authorize.step_ended(kind, data)
            if was_live and run.ended:
                worker.cancel()

        watchers = []
        if self._task_hands_off and self._mode == "act":
            watchers.append(asyncio.create_task(self._watch(run)))
            if self._pointer_watch is not None:
                watchers.append(asyncio.create_task(self._watch_pointer(run)))
        stopped = False
        try:
            summary = await driver.run(goal, "", heard, authorize)
        except asyncio.CancelledError:
            stopped = True
            raise
        except Exception as error:  # noqa: BLE001 - any agent failure is reported, not raised
            log.error("Agent failed: %s", type(error).__name__)
            stopped = self._halted_early(run)
            if not stopped:
                run.failed(error)
        else:
            if stopped := self._halted_early(run):
                return
            run.done(summary)
        finally:
            authorize.ended(stopped)
            for watcher in watchers:
                watcher.cancel()
            if self._pointer_watch is not None:
                self._pointer_watch.look_away()
