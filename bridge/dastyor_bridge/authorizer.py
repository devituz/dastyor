"""Answers the agent's question before each tool call: may this run?"""

YOU_MOVED = "Paused: you used the mouse or keyboard"

import ast
import asyncio
import logging
import os
import re
import time
from typing import Any, Callable, Mapping

from .arbiter import Arbiter, user_input
from .confirmation import TAKE_OVER_ALLOW, Confirmations, allow_label, question_for, take_over_question
from .foreground import Foreground, Shower
from .gate import (
    Decision,
    Gate,
    OutOfScope,
    aims_its_keys,
    continues_drag,
    drags_held,
    is_input,
    keys_to_front,
    points_at_screen,
    points_globally,
    presses_keys,
    takes_over_input,
    used_global_input,
)
from .code_apps import Reading
from .element_labels import ElementLabels, result_text
from .element_numbers import element_numbers
from .hands_off import OWN_SLACK, HandsOff, may_drag
from .kept_names import KeptNames, StoredStep
from .redact import Redactor
from .run import Run
from .runs_commands import UNREAD, CommandInput, Found, Reader

# Background mode: how long after a takeover step your mouse and keyboard still pause the task. While the step runs,
# HandsOff counts all input as the agent's own (up to OWN_SLACK past its end), so input of yours during the step is
# seen only as it goes on after it: this second past the slack is when.
TAKEOVER_TAIL_S = OWN_SLACK + 1.0

log = logging.getLogger(__name__)

# Which apps run what is typed: how long reading that may take before the step is asked about unread, and how old
# the answer may be when the step is sent.
READ_APPS_S = 5.0
LOOK_AGAIN_S = 1.0

# After a question, the bar may hand the focus back to another app: the front app is read again once it has stayed the same this long.
SETTLE = 0.3
SETTLE_LIMIT = 2.0
BRING_LIMIT = 1.0

# The apps an app list (``computer.list_apps()``) shows: ``app=3 'Notes' (running) · 1 window 'Shopping'``, a name,
# how many windows, and the titles of some.
_QUOTED = r"'(?:[^'\\\n]|\\.)*'|\"(?:[^\"\\\n]|\\.)*\""
_LISTED = re.compile(
    rf"\bapp=(\d+) ({_QUOTED})(?: \(running\))?(?: · (\d+) windows?((?: (?:{_QUOTED}))(?:, (?:{_QUOTED}))*)?)?"
)
_TITLE = re.compile(_QUOTED)


def _bound_app(code: str) -> int | str | None:
    """The app the code binds first, read as Python as the scope reads it (never from a comment or a string):
    ``computer.app(3)`` is 3, ``computer.app("Notes")`` is "Notes"; None if it binds none or cannot be read."""
    try:
        tree = ast.parse(code)
    except SyntaxError:
        return None
    calls = []
    for node in ast.walk(tree):
        match node:
            case ast.Call(func=ast.Attribute(value=ast.Name(id="computer"), attr="app"), args=[ast.Constant(value=v)]) \
                    if type(v) in (int, str):
                calls.append((node.lineno, node.col_offset, v))
    return min(calls)[2] if calls else None


def _lists_apps(code: str) -> bool:
    try:
        tree = ast.parse(code)
    except SyntaxError:
        return False
    return any(isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute)
               and node.func.attr == "list_apps" for node in ast.walk(tree))


def _unquoted(text: str) -> str | None:
    try:
        value = ast.literal_eval(text)
    except (ValueError, SyntaxError):
        return None
    return value if isinstance(value, str) else None


NOT_RUN = {
    "act": "Not run: the user chose Skip. Do something else, or finish.",
    "dry": "Not run: this is a dry run. The step was added to the plan shown to the user.",
    "guide": "Not run: the user is being guided. The step was shown to the user to do themselves.",
}


# The person answers the ask-first card with a click on it, which closes any context menu open in the app: the item
# would then be pressed on a menu gone (Delete in Notes, asked about twice, the note left).
MENU_CLOSES = ("Not run: this is an item of a context menu, and a context menu closes when the user answers the "
               "ask-first card. Use the menu bar or a keyboard shortcut for this step.")
WRITE_THE_NUMBER = ("Not run: this call does not say which elements it acts on (their numbers come from the screen's text "
                    "or from an earlier call), and the app shows buttons the user must be asked about. Write each "
                    "element's number in this call, as in app.element(12).click().")
INTERRUPTED = "Not run: the task was interrupted before this step started. Check the screen again before acting."

# Options of Dastyor's own driver: a click with no read after it (observe="none"), a read that does not wait for the
# last input to paint (settle="none"). Code from the calling agent may not use them: it would not see what its click did.
BRIDGE_ONLY = ("observe", "settle")
BRIDGE_ONLY_NOTE = ("Not run: observe= and settle= are not offered here. Leave them out: "
                    "click, then read the result.")


def sent_scrub() -> Callable[[str], str]:
    """The scrub every line the bridge sends goes through (redact.py, applied in __main__ from the same
    environment): a key in it becomes ``[redacted]``, which can make a string longer."""
    return Redactor.from_env(os.environ).scrub


# The driver methods that take a BRIDGE_ONLY option (Computer.click, App.read), and the ways to call one with
# arguments the code does not write at the call: a partial, a methodcaller, __call__, a partial's keywords.
_TAKES_BRIDGE_ONLY = frozenset({"click", "read"})
_INDIRECT = frozenset({"partial", "partialmethod", "methodcaller", "__call__", "keywords"})
SPELL_OUT_NOTE = ("Not run: in code that clicks or reads, write each argument of a call out by name, as "
                  "computer.click(target=...) or app.read(view=...): not through **, partial, methodcaller or "
                  "__call__. Dastyor checks which options a click or a read is given.")


def _literal_keys(value: ast.AST) -> bool:
    """A ``**`` argument whose keys are all written out as strings: ``**{"a": 1}``."""
    return isinstance(value, ast.Dict) and all(isinstance(key, ast.Constant) and isinstance(key.value, str)
                                               for key in value.keys)


def _word(node: ast.AST) -> str | None:
    if isinstance(node, ast.Attribute):
        return node.attr
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    return None


def bridge_only_note(code: str) -> str | None:
    """Why the model's code may not run as it may pass a ``BRIDGE_ONLY`` option, or None.

    ``BRIDGE_ONLY_NOTE``: it names one (a keyword, or a string such as ``**{"observe": ...}`` or ``getattr``'s).
    ``SPELL_OUT_NOTE``: it passes ``**`` keys that are not written out (``**{k: ...}``, ``**options``) to a call of
    something with no name (``getattr(...)(...)``); or it names ``click`` or ``read`` (an attribute, a name, a
    string) and passes such keys to any call, or uses a partial, a methodcaller or ``__call__``: such a call's
    options cannot be read here, whichever call it is. Best effort, as code_loop's
    checks are: code built and run as a string (exec, eval) or methods reached through modules imported for it are
    code_check's import and name rules'. What gets past both leaves out the read after the model's own click, or the
    wait before its own picture, in that call only (the driver's runtime runs each call in a copy of its
    context); every check before a click stays: this is about the read after a click, not about asking first.

    It reads this code only. The worker keeps names between calls, so a click an earlier call kept in a variable
    (``c = computer.click``) and called here with keys built at run time (``c(**{"obs" + "erve": "none"})``) gets
    past this check and code_check's: this code names neither ``click`` nor ``read``. A known gap."""
    try:
        tree = ast.parse(code)
    except (SyntaxError, ValueError):
        return None  # the driver does not run it either
    nodes = list(ast.walk(tree))
    for node in nodes:
        if (isinstance(node, ast.keyword) and node.arg in BRIDGE_ONLY) or (
                isinstance(node, ast.Constant) and node.value in BRIDGE_ONLY):
            return BRIDGE_ONLY_NOTE
    unread = [node for node in nodes if isinstance(node, ast.Call)
              and any(k.arg is None and not _literal_keys(k.value) for k in node.keywords)]
    # A call of something with no name (``getattr(...)(...)``) with such keys could be any method.
    if any(_word(node.func) is None for node in unread):
        return SPELL_OUT_NOTE
    words = {_word(node) for node in nodes}
    # A partial's options are reached as ``.keywords`` or by that name as a string (``getattr``); a variable of the
    # code's own called ``keywords`` (a list of words to look for) does not reach them.
    indirect = {_word(node) for node in nodes
                if not (isinstance(node, ast.Name) and node.id == "keywords")} & _INDIRECT
    if words & _TAKES_BRIDGE_ONLY and (unread or indirect):
        return SPELL_OUT_NOTE
    return None


class Authorizer:
    """Applies the gate for one run, asking the user and honouring pause.

    Taking over the mouse and keyboard (macOS; elsewhere there is no front app to read):

    - Your app is the one in front before the first step that takes over, read before any question.
    - It is brought back only at the edges of the task: when it is done, fails or is stopped, and
      when you press Pause (after a step that took over and is running has ended). Not when the
      pause is because you used the mouse or keyboard: you are at the desk, in the app you chose.
      Not under a step that took over and may still be sending input (stopped while it runs). And
      only if the app in front is still the one the agent's last step left there.
    - Keys through ``computer`` (type_text, press_key, paste) go to the app in front. They run only
      where the agent aimed them: after its last global click or drag (read at the end of that
      step, from the real front app and the step's receipt), or after a global click or drag
      written before them in the same code. Just before they run, after any question, the app in
      front must be that app; if another is there, it is brought forward first, else they do not run.
    - Global input the gate did not see, found afterwards in a step's receipt, makes every later
      input step count as taking over.

    Showing the app the task acts on (``show``; off in the overlay's Background mode, where the agent works without it):

    - Just before a step that binds an app runs (``computer.app(...)``, after the gate, any question and your hands),
      that app is brought forward, so you can see the agent work: on the task's first app, and again each time
      it moves to another app, or goes on after a pause. Only an app the gate let the step use is shown, so in
      Private mode only the shared app. Your app is read first, to be brought back at the edges as above.
    - Nothing is sent to bring it forward that hands_off could count as your input: no key, no click.
    """

    def __init__(
        self,
        run: Run,
        gate: Gate,
        confirmations: Confirmations,
        arbiter: Arbiter,
        *,
        on_refused: Callable[[str, str], None],
        on_allowed: Callable[[str, str], None] = lambda title, code: None,
        hands_off: HandsOff | None = None,
        hands_only_taking_over: bool = False,
        foreground: Foreground | None = None,
        scrub: Callable[[str], str] | None = None,
        show: Shower | None = None,
        bar: bool = False,
        runs_commands: Reader | None = None,
    ):
        """``scrub``: what every line sent goes through (by default the bridge's own, ``sent_scrub``).
        ``hands_only_taking_over``: your mouse and keyboard pause only a step that takes them over (Background mode).
        ``runs_commands``: reads which apps run their input as commands (runs_commands.py); such input is asked about
        each time, with the command in the question, also with confirmations off. None: nothing is read (tests, --fake)."""
        self.scrub = scrub if scrub is not None else sent_scrub()
        self._run = run
        self._gate = gate
        self._confirmations = confirmations
        self._arbiter = arbiter
        self._admission = arbiter.epoch
        self._on_refused = on_refused
        self._on_allowed = on_allowed
        self._hands_off = hands_off
        self._hands_only_taking_over = hands_only_taking_over
        self._bar = bar  # the app's bar is over the screen: a step with the shared mouse asks for its clicks to pass it
        self._foreground = foreground
        self._user_app: int | None = None  # in front before the first step that took over
        self._agent_app: int | None = None  # in front when the last step that took over ended
        self._aimed = False  # a global click or drag of the agent's has said where keys go
        self._keys_go_to: int | None = None  # in front when that click or drag ended (macOS)
        self._step: str | None = None  # the code of the step that took over and is running
        self._takeover_until = float("-inf")  # the end of the tail after the last takeover step (TAKEOVER_TAIL_S)
        self._missed = False  # a step used global input that the gate did not see: every later input step counts
        self._labels = ElementLabels()  # what the trees this run read show on each element
        # The names earlier steps left that may send input: the driver's worker's own, once the agent gives it.
        self._kept = KeptNames()
        run.counts_as_input = self.counts_as_input
        run.counts_as_drag = self.counts_as_drag
        self._drags: set[str] = set()  # names of drags begun through computer in a step that took over
        self._may_still_send = False  # a step that took over was cancelled: its input may still be going
        self._give_back_after_step = False  # paused with Pause while a step that took over ran
        self._show = show
        # The apps the last app list showed, by number: name, window titles, and how many windows (None: not said).
        self._listed: dict[int, tuple[str, tuple[str, ...], int | None]] = {}
        self._listing = False  # the step last allowed lists the apps: its result is read for them
        self._shown: str | None = None  # the app last brought forward, its name with case ignored
        self._commands = (CommandInput(runs_commands, self.scrub, self._labels.words)
                          if runs_commands is not None else None)

    async def __call__(
        self,
        title: str,
        code: str,
        *,
        names: dict | None = None,
    ) -> str | None:
        """Why this call may not run, told to the model, or None once it may.

        ``names``: what earlier calls of this driver session left in names (app_bindings), to find the element numbers
        that this call does not write itself.
        """
        if (note := bridge_only_note(code)) is not None:
            return note
        await self._arbiter.admit()
        continuing = continues_drag(code, self._drags)  # the same drag, asked about when it began
        taking_over = takes_over_input(code) or (self._missed and is_input(code) and not continuing)
        looked = time.monotonic()
        reading, command = await self._runs_command(code)
        numbers = element_numbers(code, names)
        decision = self._gate.check(title, code, taking_over,
                                    label=self._labels.to_ask_about(code, numbers.possible),
                                    always_ask=command is not None, kept=self._kept.used_by(code))
        if command is not None and decision is Decision.ALLOW:
            decision = Decision.CONFIRM  # a method kept by an earlier call (``send("ls")``): no input by its words
        match decision:
            case OutOfScope(note=note):
                return note
            case Decision.REFUSE:
                self._on_refused(title, code)
                return NOT_RUN[self._gate.mode]
        if decision is Decision.ALLOW and not numbers.known and self._gate.check(
                title, code, taking_over, label=self._labels.asked_about(),
                kept=self._kept.used_by(code)) is Decision.CONFIRM:
            return WRITE_THE_NUMBER  # it may be one of those buttons, and a question could not say which
        keys = keys_to_front(code)  # through computer only: App and Element input is never held to the aim rule
        aimed_here = aims_its_keys(code)
        if taking_over and self._user_app is None:
            self._user_app = self._front()
        if keys and not aimed_here and not self._aimed:
            return self._keys_not_run(self._front())
        asked = decision is Decision.CONFIRM
        if asked and self._labels.in_menu(code, numbers.exact):
            return MENU_CLOSES  # answering the card closes the menu: the item would be pressed on a menu gone
        # A pause while the question is open invalidates the action, even if a
        # yes and a quick resume both arrive before the waiting task wakes.
        asked_at = self.holds
        question = title if command is None else self._command_question(title, command)
        # The overlay allows a command only once all of it was on screen.
        shown = None if command is None else {"whole": True}
        if asked and not await self._ask(question, taking_over, keys and not aimed_here, shown):
            return NOT_RUN[self._gate.mode]
        await self._arbiter.admit()
        if asked and asked_at != self.holds:
            return INTERRUPTED
        if self.counts_as_input(code) and (taking_over or continuing or not self._hands_only_taking_over):
            await self._hands_off_first()
        # Even a quick pause and resume from here on invalidates the target just checked.
        self._admission = self.holds
        await self._show_app(code)  # a pause while it is brought forward: before_dispatch stops it
        if keys and not aimed_here and not await self._in_front(self._keys_go_to, settle=asked):
            return self._keys_not_run(self._front(), moved=True)
        # A click, scroll or drag at a point lands on whatever is there: after a question, the bar may have
        # handed the focus to another app.
        if asked and self._agent_app is not None and points_at_screen(code):
            if not await self._in_front(self._agent_app, settle=True):
                return self._pointer_not_run(self._front())
        # An app may have opened a command line while a question or a pause was waited out: look once more.
        if reading is not None and command is None and time.monotonic() - looked > LOOK_AGAIN_S:
            opened = (await self._runs_command(code))[1]
            if note := self.before_dispatch():
                return note  # paused while the apps were read: asking anew would take the step as a new one
            if opened is not None:
                return await self.__call__(title, code, names=names)
        await self._make_way(code, taking_over or continuing)
        if note := self.before_dispatch():
            return note
        self._step = code if taking_over or continuing else None
        self._drags |= drags_held(code) if taking_over else set()
        self._kept.allow(StoredStep(code, self._labels.of(code)))
        self._on_allowed(title, code)
        if reading is not None:
            self._commands.allowed(reading, command, self._moment)
        self._listing = _lists_apps(code)
        return None

    @property
    def _moment(self) -> int:
        """The same until the run is held."""
        return self.holds

    def _app_name(self, number: int) -> str | None:
        listed = self._listed.get(number)
        return listed[0] if listed is not None else None

    async def _runs_command(self, code: str) -> tuple[Reading | None, Found | None]:
        """Where this step's input goes, and what of it an app would run as a command."""
        if self._commands is None:
            return None, None
        reading = self._commands.reading(code, self._app_name)
        if self._gate.mode != "act" or not self._commands.sends(reading):
            return reading, None
        look = asyncio.to_thread(lambda: (self._commands.apps(), self._name(self._keys_go_to)))
        try:
            apps, keys_app = await asyncio.wait_for(look, READ_APPS_S)
        except TimeoutError:  # a folder on a network that is gone, say
            log.warning("Reading which apps run commands took too long; the step is asked about")
            apps, keys_app = UNREAD, None
        return reading, self._commands.found(reading, apps, self._moment, keys_app)

    def _command_question(self, title: str, command: Found) -> str:
        """The question's words: the command itself, not the calling agent's title for it. The title stays for a step that
        sends other input too: a deletion next to the command, say."""
        title = title.rstrip(".!?… ")
        if command.question is None:
            return f"{title} {command.note}".strip()
        if not command.more:
            return command.question
        return f"{title} — {command.question}" if title else command.question

    def code_ran(self, code: str, whole: bool) -> None:
        """This code ended in the driver's worker; ``whole``: it ran to its end, with no failure and no cut."""
        if self._commands is not None:
            self._commands.ran(code, whole)

    async def _make_way(self, code: str, shared_mouse: bool) -> None:
        """The app lets go of Esc for a step that presses it, and lets the step's clicks through its bar."""
        if presses_keys(code):
            await self._run.keys.hold()
        if self._bar and shared_mouse:
            await self._run.bar.hold()

    @property
    def taking_over_now(self) -> bool:
        """Whether a step that took over the mouse and keyboard runs, or ended within TAKEOVER_TAIL_S."""
        return self._step is not None or time.monotonic() < self._takeover_until

    def before_dispatch(self, *, cancelled: bool = False) -> str | None:
        """Check the current step again after the last wait, immediately before sending it."""
        if not cancelled and self._arbiter.free and self.holds == self._admission:
            return None
        # No tool result will arrive to return Esc for a step we never dispatched.
        self._run.step_over()
        self._step = None
        self._drags.clear()
        if self._give_back_after_step:
            self.give_back()
        return INTERRUPTED

    @property
    def looks_only(self) -> bool:
        """Whether nothing this run does may click or type: Dry run and Guide."""
        return self._gate.mode != "act"

    def keep_names_in(self, kept: KeptNames) -> None:
        """The driver's worker that runs this run's steps: its names outlive the run when its reset is not confirmed."""
        self._kept = kept
        if self._commands is not None:
            self._commands.left_before(kept.may_send)

    def counts_as_input(self, code: str) -> bool:
        """Whether this step may send input, by its own code or by a name that an earlier step left."""
        return is_input(code) or self._kept.used_by(code)

    def counts_as_drag(self, code: str) -> bool:
        """Whether this step may drag, by its own code or by a name left when an earlier step kept a drag for later."""
        return may_drag(code) or (any(may_drag(step.code) for step in self._kept.stored) and self._kept.used_by(code))

    def saw(self, result) -> None:
        """Note what a step's result shows: the elements' labels, and the apps."""
        self._labels.saw(result)
        if self._commands is not None:
            self._commands.saw(result_text(result))

    def _list(self, result: Any) -> None:
        """Note the apps the app list in this result shows, by number. The first line for a number counts: text
        further on (a window title, say) cannot rename it."""
        listed: dict[int, tuple[str, tuple[str, ...], int | None]] = {}
        for number, name, count, titles in _LISTED.findall(result_text(result)):
            name = _unquoted(name)
            if name and int(number) not in listed:
                shown = tuple(t for t in (_unquoted(q) for q in _TITLE.findall(titles)) if t)
                listed[int(number)] = (name, shown, int(count) if count else None)
        if listed:
            self._listed = listed

    def _app_of(self, code: str) -> tuple[str, tuple[str, ...]] | None:
        """The app the code binds first and its window titles: by number, as the last app list showed it; or by name.
        None for an app with no window to show, or one the gate's scope would not let a look reach (Private mode)."""
        bound = _bound_app(code)
        if isinstance(bound, int):
            listed = self._listed.get(bound)
            if listed is None or listed[2] == 0:
                return None
            name, titles = listed[0], listed[1]
        elif isinstance(bound, str) and bound.strip():
            titles = next((shown for name, shown, _ in self._listed.values() if name.casefold() == bound.casefold()), ())
            name = bound
        else:
            return None
        if self._gate.check("", f"computer.app({name!r}).read()") is not Decision.ALLOW:
            return None  # in Private mode, by its name only the shared app
        return name, titles

    async def _show_app(self, code: str) -> None:
        """Bring the app this step binds forward, unless it is the one last brought forward (see the class).

        Paused or stopped while it is brought forward, your app is brought back at once: the step itself is then
        stopped by ``before_dispatch``."""
        if self._show is None:
            return
        app = self._app_of(code)
        if app is None or app[0].casefold() == self._shown:
            return
        held, user_unread = self.holds, self._user_app is None

        def bring() -> tuple[int | None, bool, int | None]:
            user = self._front() if user_unread else None  # your app, before the agent brought any forward
            shown = self._show(*app)
            return user, shown, self._front() if shown else None

        try:
            user, shown, left = await asyncio.to_thread(bring)
        except Exception:  # noqa: BLE001 - showing is a courtesy: a failure never stops the step
            log.warning("Bringing the task's app forward failed", exc_info=True)
            user, shown, left = None, False, None
        if user_unread and self._user_app is None:
            self._user_app = user
        if self.holds != held or not self._arbiter.free:
            # The step will not run. Your app comes back as at a Pause: not when your hands paused it (you are at
            # the desk, in the app you chose), and only if the app in front is still the one just brought there.
            if shown and self._arbiter.holder != "user_input":
                await asyncio.to_thread(self._take_back, left)
            return
        if shown:
            self._shown = app[0].casefold()
        else:
            log.info("Could not bring the task's app forward (it may not be running yet)")

    def _take_back(self, left: int | None) -> None:
        app = self._user_app
        if app is None or left is None or self._foreground is None or app == left or self._front() != left:
            return
        try:
            self._foreground.bring_back(app)
        except (OSError, ValueError):
            log.info("Could not bring your app back to the front")

    async def held(self) -> str:
        """Wait until the run is paused or stopped ("pause" or "stop"): code_loop.limited cancels the call then."""
        return await self._arbiter.held()

    async def admitted(self) -> None:
        """Wait until nothing holds the run (code_loop.reset_when_held waits for the next pause after a resume)."""
        await self._arbiter.admit()

    @property
    def holds(self) -> int:
        """How many times this run has been held so far (paused, or stopped): work can tell it was."""
        return self._arbiter.epoch

    def step_ended(self, kind: str, data: Mapping[str, Any]) -> None:
        """A step is over: read where it left the front app, and note global input nobody asked about."""
        code, self._step = self._step, None
        if code is not None:
            self._takeover_until = time.monotonic() + TAKEOVER_TAIL_S
        if kind == "tool_result":
            self.saw(data.get("result"))
            if self._listing:
                self._list(data.get("result"))
        if kind == "tool_cancelled" and code is not None:
            self._may_still_send = True
            return
        used = kind == "tool_result" and used_global_input(data.get("result"))
        if used and code is None:
            log.warning("A step used the mouse and keyboard but was not recognised as doing so before it ran")
            self._missed = True
        if code is not None:  # a step the gate missed may have left the user's own choice in front: not noted
            self._note(self._front(), code, used)
        if self._give_back_after_step:
            self.give_back()

    def _note(self, front: int | None, code: str, used: bool) -> None:
        self._agent_app = front
        if used and points_globally(code):
            # Where the front app can be read, a step whose end it cannot read aims nothing.
            self._aimed = self._foreground is None or front is not None
            self._keys_go_to = front

    def paused(self, by_your_input: bool) -> None:
        """The task is paused. On Pause, bring your app back now, or when a step that took over ends."""
        self._shown = None  # going on, the agent's app is shown again
        if by_your_input:
            return
        if self._step is not None:
            self._give_back_after_step = True
        else:
            self.give_back()

    def resumed(self) -> None:
        """Resumed before a step that took over ended: nothing waits to be brought back after it."""
        self._give_back_after_step = False

    def ended(self, stopped: bool) -> None:
        """The task is over. Stopped inside a step that took over, its input may still be going: leave the front app."""
        if stopped and (self._step is not None or self._may_still_send):
            log.info("Stopped while a step used the mouse and keyboard: your app is not brought back under it")
            return
        self.give_back()

    def give_back(self) -> None:
        """Bring your app back, if the app in front is still the one the agent left there."""
        self._give_back_after_step = False
        app, left = self._user_app, self._agent_app
        if app is None or left is None or self._foreground is None:
            return
        front = self._front()
        if front == app or front != left:
            return
        self._agent_app = app
        try:
            brought = self._foreground.bring_back(app)
        except (OSError, ValueError):
            brought = False
        if not brought:
            log.info("Could not bring your app back to the front")

    async def _in_front(self, app: int | None, *, settle: bool) -> bool:
        """Whether this app is in front for keys, bringing it forward if another is there."""
        if self._foreground is None:
            return True  # no app can be brought back here (tests, the demo)
        if app is None:
            return False
        if settle:
            await self._settled()
            if self.before_dispatch():
                return False
        if self._front() == app:
            return True
        try:
            self._foreground.bring_back(app)
        except (OSError, ValueError):
            return False
        deadline = time.monotonic() + BRING_LIMIT
        while time.monotonic() < deadline:
            if self._front() == app:
                return True
            await asyncio.sleep(0.05)
        return self._front() == app

    async def _settled(self) -> None:
        """Wait until the front app has stayed the same for SETTLE seconds, at most SETTLE_LIMIT."""
        deadline = time.monotonic() + SETTLE_LIMIT
        last, since = self._front(), time.monotonic()
        while time.monotonic() < deadline and time.monotonic() - since < SETTLE:
            await asyncio.sleep(min(0.05, SETTLE))
            now = self._front()
            if now != last:
                last, since = now, time.monotonic()

    def _front(self) -> int | None:
        if self._foreground is None:
            return None
        try:
            return self._foreground.front()
        except (OSError, ValueError):
            return None

    def _name(self, app: int | None) -> str | None:
        if app is None or self._foreground is None:
            return None
        try:
            return self._foreground.name(app)
        except (OSError, ValueError):
            return None

    def _keys_not_run(self, front: int | None, *, moved: bool = False) -> str:
        """Keys the agent did not aim would go to whatever app is in front, often the user's own."""
        app = self._name(front)
        where = f"{app}, the app in front" if app else "the app in front"
        why = (
            "the app the agent clicked last is no longer in front and could not be brought back"
            if moved
            else "no global click or drag of the agent's says where they go"
        )
        return (
            f"Not run: computer.type_text, press_key and paste type into {where}, and {why}. "
            "Type through the app instead, as app.element(n).type_text(...) does, which needs no app in front. "
            "Only if that cannot work: click the field with computer.click(target=...) first, then type."
        )

    def _pointer_not_run(self, front: int | None) -> str:
        app = self._name(front)
        where = f"{app} is in front" if app else "another app is in front"
        return (
            f"Not run: {where}, not the app the agent used last, and it could not be brought back; "
            "a click, scroll or drag at a point would land on it. Use app.element(n) input, "
            "or computer.click(target=...), which brings its target forward."
        )

    async def _hands_off_first(self) -> None:
        """If you are using the mouse or keyboard, wait for Resume before the agent takes them."""
        if self._hands_off is None or not self._hands_off.user_active():
            return
        self._arbiter.signal(user_input(YOU_MOVED))
        await self._arbiter.admit()

    async def _ask(self, title: str, taking_over: bool, keys: bool, shown: dict | None = None) -> bool:
        request_id, answer = self._confirmations.open()
        if taking_over:
            into = self._name(self._keys_go_to) if keys else None
            question, allow = take_over_question(title, into), TAKE_OVER_ALLOW
        else:
            question, allow = question_for(title), allow_label(title)
        self._run.say("confirm", id=request_id, question=question, allow=allow, **(shown or {}))
        try:
            return await answer
        except asyncio.CancelledError:
            # Given up by a stop. The answer is no longer awaited; while the run goes on, the bar leaves the
            # question for "thinking".
            if not self._run.ended:
                self._run.say("thinking")
            raise
