"""A step's code that keeps clicking with nobody checking each click (code_loop.py).

The repro at the end drives a task through the real Session, Authorizer and Arbiter to a stand-in desktop whose
worker runs the code's loop, one click every few ms, and goes on when the bridge stops waiting, until a reset kills
it (as the driver does).
"""

import asyncio
import time
from types import SimpleNamespace

import pytest

from dastyor_bridge import code_loop
from dastyor_bridge.arbiter import Arbiter, pause_button, resume_button, stop
from dastyor_bridge.code_check import check
from dastyor_bridge.code_loop import (
    PAUSED_NOTE, STOPPED_NOTE, Cut, clicks_repeatedly, limited, may_send_input, watches_and_clicks,
)

from .test_driving import Desk, Driven

# The shape an agent wrote on the desktop: read the window, find blue pixels, click them.
BLUE_BOX = """import io, time
from PIL import Image
app = computer.app("Google Chrome")
end = time.time() + 75
while time.time() < end:
    shot = app.read(view="image")
    img = Image.open(io.BytesIO(bytes(shot.screenshot)), formats=['PNG'])
    for x, y in [(i, j) for i in range(0, img.width, 8) for j in range(0, img.height, 8)]:
        if img.getpixel((x, y))[:3] == (0, 0, 255):
            app.click(at=(x, y))
            break
"""
# The same clicking with no read in it, through an alias the checks before the call do not follow (a
# loop that calls app.click is refused before it runs: clicks_repeatedly); the limit and a pause stop it.
BLIND = """import time
app = computer.app("Google Chrome")
app.click(at=(40, 40))
press = app.click
while True:
    press(at=(40, 40))
    time.sleep(0.01)
"""


# --- The check before a call is asked about ---------------------------------------------------------------

@pytest.mark.parametrize("code", [
    BLUE_BOX,
    "for i in range(9):\n    app.click(at=(10, 10 + i))\n    print(app.read().text)",
    "while 'Done' not in app.read(view='tree').text:\n    app.element(4).click()",
    "[app.click(at=p) for p in points if app.read().text]",
    "async def go():\n    async for f in frames():\n        app.double_click(at=f.spot(computer.screenshot()))",
    "import PIL.ImageGrab as ImageGrab\nfor _ in range(5):\n    ImageGrab.grab(); app.element(2).perform_action('AXPress')",
    # Desktop runs: the two calls of 1159 the check finds, probing by clicking global points and reading after each.
    "for pt in [(116,341),(116,378)]:\n    computer.click(at=pt)\n    s = a.read(window=39, full=True).text",
    "def st():\n    return a.read(view='tree').text\nfor pt in pts:\n    computer.click(at=pt)\n    s = st()",
    # Other reads, a fresh element, Enter in place of a click, functions and map.
    "while 'OK' not in app.read_text():\n    app.press_key('Return')",
    "for _ in range(3):\n    app.read()\n    app.press_key(key=' space ')",
    "for _ in range(9):\n    app.element(3, fresh=True).click()",
    "for _ in range(9):\n    d = app.read_details()\n    app.click(at=d.spot)",
    "class W:\n    def look(self):\n        return app.read()\n    def hit(self, p):\n        app.click(at=p)\n"
    "w = W()\nwhile True:\n    w.hit(w.look().spot)",
    "def go(n):\n    app.click(at=find(app.read()))\n    go(n + 1)\nfor _ in [0]:\n    go(0)",
    "list(map(lambda p: (app.read(), app.click(at=p)), points))",
])
def test_a_loop_that_reads_the_screen_and_clicks_is_found(code):
    assert watches_and_clicks(code)


@pytest.mark.parametrize("code", [
    "for k in '12*7=':\n    app.press_key(k)",  # keys one by one
    # an element known before, clicked without a new read: not this check's, but clicks_repeatedly refuses it
    "for _ in range(3):\n    app.element(3).click()",
    "for _ in range(3):\n    app.element(3, fresh=False).click()",
    # Paging through a list and filling a form field by field.
    'while "End" not in app.read_text():\n    app.press_key("pagedown")',
    "for n, v in fields:\n    app.element(n, fresh=True).type_text(v)",
    "for n, v in fields:\n    app.read()\n    app.paste(v)",
    "for _ in range(6):\n    app.scroll(down=3)\n    print(app.read().text)",  # scroll and read
    "import time\nfor _ in range(20):\n    time.sleep(3)\n    if 'Done' in app.read().text:\n        break",  # polling
    "for x in xs:\n    app.click(at=(x, 9))",  # clicks a different point each turn, no read: runs, within the limit
    "shot = app.read()\napp.click(at=(1, 2))",  # read and click, no loop
    "for p in blue(app.read(view='image')):\n    app.click(at=p)",  # one read before the loop, not in it
    "app.type_text('while True: app.click(); app.read()')",  # words in a string
    "# for each: app.read(); app.click()\napp.read()",  # a comment
    "while (",  # does not parse: the driver says so
])
def test_other_loops_and_code_are_not_found(code):
    assert not watches_and_clicks(code)


@pytest.mark.parametrize("code", [
    # a named function handed to map was not followed; a lambda was
    'def step(p):\n    app.read(view="image")\n    app.click(at=p)\nlist(map(step, points))',
    'def step(p):\n    app.read(view="image")\n    app.click(at=p)\nlist(filter(step, points))',
    'def step(p):\n    app.read(view="image")\n    return app.click(at=p)\nsorted(points, key=step)',
    'def step(p):\n    app.read(view="image")\n    return app.click(at=p)\nmax(points, key=step)',
    'class Bot:\n    def step(self, p):\n        app.read(view="image")\n        app.click(at=p)\n'
    '    def go(self):\n        list(map(self.step, points))\nBot().go()',
    'def look():\n    return app.read()\ndef press(p):\n    app.click(at=p)\nfns = [look, press]\n'
    'for p in points:\n    for f in fns:\n        f(p)',
    'def step(p):\n    app.read()\n    app.click(at=p)\ns = step\nfor p in points:\n    s(p)',
    'class Clicker:\n    def __call__(self, p):\n        app.read()\n        app.click(at=p)\nc = Clicker()\n'
    'for p in points:\n    c(p)',
    'class Step:\n    def __init__(self, p):\n        app.read()\n        app.click(at=p)\nfor p in points:\n    Step(p)',
])
def test_a_function_handed_on_and_called_in_a_loop_is_followed(code):
    assert watches_and_clicks(code)


@pytest.mark.parametrize("code", [
    # a loop's else runs once, after the loop: reading in the loop and clicking once there is fine
    'for i in range(5):\n    if "Done" in app.read().text:\n        break\nelse:\n    app.element(4).click()',
    'n = 0\nwhile n < 3:\n    n += 1\n    app.read()\nelse:\n    app.click(at=(1, 1))',
    # a function handed on but never called in the loop
    'def step(p):\n    app.click(at=p)\nfor i in range(3):\n    print(app.read().text)\nstep((1, 1))',
])
def test_a_click_that_runs_once_after_a_reading_loop_is_not_found(code):
    assert not watches_and_clicks(code)


# --- What may send input ----------------------------------------------------------------------------------

@pytest.mark.parametrize("code", [
    BLIND,
    # Each got past the gate's input check, so the old limit and Pause did not apply.
    "c = app.click\nwhile True:\n    app.read(view='image')\n    c(target=1)",
    "while True:\n    getattr(app, 'cli' + 'ck')(at=(1, 1))",
    "pa = el.perform_action\nfor _ in range(9):\n    pa('AXPress')",
    "exec(bytes.fromhex('6170702e636c69636b2829').decode())",
    "f = operator.methodcaller('cl' 'ick', at=(1, 1))\nwhile True:\n    f(app)",
    "app._controller.run(x)",
    "app.__class__.__dict__",
    "import pyautogui\npyautogui.mouseDown()",
    "while (",  # does not parse
])
def test_code_that_may_send_input_however_it_is_written_gets_the_short_limit(code):
    assert may_send_input(code)


@pytest.mark.parametrize("code", [
    "print(computer.app('Mail').read().text)",
    "import time\nfor _ in range(20):\n    time.sleep(3)\n    if 'Done' in app.read(view='tree', window=2).text:\n        break",
    "lines = [l for l in app.read().text.splitlines() if '%' in l]\nprint(lines[:6])",
])
def test_code_that_plainly_only_reads_gets_the_long_limit(code):
    assert not may_send_input(code)


# --- The limit, the pause and the stop --------------------------------------------------------------------

READ = "import time\ntime.sleep(30)\nprint(app.read().text)"


class Calls:
    """A driver call that takes ``seconds`` and says whether it was cancelled."""

    def __init__(self, seconds):
        self.seconds, self.cancelled, self.ended = seconds, False, False

    async def __call__(self):
        try:
            await asyncio.sleep(self.seconds)
        except asyncio.CancelledError:
            self.cancelled = True
            raise
        self.ended = True
        return "result"


class Resets:
    def __init__(self):
        self.count = 0

    async def __call__(self):
        self.count += 1


@pytest.fixture
def short(monkeypatch):
    monkeypatch.setattr(code_loop, "INPUT_CALL_LIMIT", 0.05)
    monkeypatch.setattr(code_loop, "READ_CALL_LIMIT", 0.2)


def test_the_limits_are_fifteen_and_sixty_seconds():
    assert (code_loop.INPUT_CALL_LIMIT, code_loop.READ_CALL_LIMIT) == (15.0, 60.0)
    assert code_loop.limit_note(15.0, False).startswith("Stopped after 15 s")


async def test_a_call_that_may_send_input_is_cut_at_its_limit_and_the_driver_reset(short):
    call, reset = Calls(5), Resets()
    out = await limited(call, BLIND, None, reset=reset)
    assert isinstance(out, Cut) and call.cancelled and reset.count == 1
    assert out.note.startswith("Stopped after 0.05 s") and code_loop.STEP_HINT in out.note


async def test_a_call_that_only_reads_runs_to_the_longer_limit(short):
    call = Calls(0.1)
    assert await limited(call, READ, None) == "result" and not call.cancelled
    call, reset = Calls(5), Resets()
    out = await limited(call, READ, None, reset=reset)
    assert isinstance(out, Cut) and out.note.startswith("Stopped after 0.2 s") and reset.count == 1


async def test_a_call_that_ends_in_time_gives_its_own_result_and_resets_nothing():
    reset = Resets()
    assert await limited(Calls(0.01), BLIND, None, reset=reset) == "result" and reset.count == 0


async def test_a_pause_cuts_the_call_and_a_resume_does_not_bring_it_back():
    arbiter, reset = Arbiter(), Resets()
    for code in (BLIND, READ):
        call = Calls(5)
        running = asyncio.ensure_future(limited(call, code, arbiter.held, reset=reset))
        await asyncio.sleep(0.02)
        assert arbiter.signal(pause_button("Paused"))
        out = await asyncio.wait_for(running, 1)
        assert isinstance(out, Cut) and out.note == PAUSED_NOTE and call.cancelled
        arbiter.signal(resume_button())
    assert reset.count == 2
    # Unpaused again: the next call runs as any other.
    assert await limited(Calls(0.01), BLIND, arbiter.held) == "result"


async def test_a_stop_cancels_the_call_and_resets_the_driver_before_the_cancellation_goes_on():
    call, reset = Calls(5), Resets()
    running = asyncio.ensure_future(limited(call, BLIND, Arbiter().held, reset=reset))
    await asyncio.sleep(0.02)
    running.cancel()
    with pytest.raises(asyncio.CancelledError):
        await running
    assert call.cancelled and reset.count == 1


async def test_a_stop_signal_says_stopped_not_paused():
    arbiter = Arbiter()
    running = asyncio.ensure_future(limited(Calls(5), BLIND, arbiter.held))
    await asyncio.sleep(0.02)
    arbiter.signal(stop())
    assert (await asyncio.wait_for(running, 1)).note == STOPPED_NOTE


async def test_a_reset_runs_outside_the_caller_s_context(short):
    """The driver connection drops a call made in an activity turn that has ended, as a stop ends it."""
    import contextvars

    turn = contextvars.ContextVar("turn", default=None)
    seen = []

    async def reset():
        seen.append(turn.get())

    turn.set("the task's turn")
    await limited(Calls(5), BLIND, None, reset=reset)
    assert seen == [None]


async def test_a_reset_that_fails_or_hangs_does_not_hold_the_cut_up(short, monkeypatch):
    monkeypatch.setattr(code_loop, "RESET_WAIT", 0.05)

    async def broken():
        raise RuntimeError("connection ended")

    async def hangs():
        await asyncio.sleep(10)

    for reset in (broken, hangs):
        assert isinstance(await asyncio.wait_for(limited(Calls(5), BLIND, None, reset=reset), 1), Cut)


class SlowToEnd(Calls):
    """A call that takes 50 ms to wind up once cancelled, as a driver call does while its request is torn down."""

    async def __call__(self):
        try:
            await asyncio.sleep(self.seconds)
        except asyncio.CancelledError:
            self.cancelled = True
            await asyncio.sleep(0.05)
            raise
        return "result"


async def test_a_stop_while_a_cut_is_wound_up_still_resets_the_driver():
    """A stop landing while a pause's cancelled call was ending skipped the reset."""
    arbiter, reset = Arbiter(), Resets()
    call = SlowToEnd(5)
    running = asyncio.ensure_future(limited(call, BLIND, arbiter.held, reset=reset))
    await asyncio.sleep(0.02)
    arbiter.signal(pause_button("Paused"))
    # The call is being wound up. Waited for, not slept: a short sleep may end before the pause has reached the call.
    ends = time.monotonic() + 1.0
    while not call.cancelled and time.monotonic() < ends:
        await asyncio.sleep(0.005)
    assert call.cancelled and not running.done()
    running.cancel()
    with pytest.raises(asyncio.CancelledError):
        await running
    assert reset.count == 1


async def test_the_note_says_so_when_the_driver_was_not_reset(short):
    async def refused():
        return SimpleNamespace(isError=True)

    for reset in (None, refused):
        note = (await limited(Calls(5), BLIND, None, reset=reset)).note
        assert "did not confirm that the code's worker was reset" in note and "its Python variables are gone" not in note
    assert "its Python variables are gone" in (await limited(Calls(5), BLIND, None, reset=Resets())).note


async def test_a_call_that_fails_on_its_own_fails_as_before():
    async def broken():
        raise RuntimeError("transport")

    with pytest.raises(RuntimeError):
        await limited(broken, BLIND, None)


# --- Repro: a click loop through the real Session ----------------------------------------------------------

class LoopingDesk(Desk):
    """Stands for the driver running a step's code in its worker: the worker clicks every 5 ms until the code's own
    end (2 s) and does not stop when the bridge stops waiting for the call. Only a reset kills it."""

    def __init__(self):
        super().__init__()
        self.clicks, self.resets, self._worker = 0, 0, None

    async def _run(self):
        end = asyncio.get_running_loop().time() + 2.0
        while asyncio.get_running_loop().time() < end:
            self.clicks += 1
            await asyncio.sleep(0.005)

    async def call(self, title, code):
        self.calls.append((title, code))
        self._worker = asyncio.ensure_future(self._run())
        await asyncio.shield(self._worker)
        return {"content": [], "isError": False}

    async def reset(self):
        self.resets += 1
        if self._worker is not None:
            self._worker.cancel()  # the worker process is killed
        return SimpleNamespace(isError=False)

    async def settled(self):
        """Clicks once the worker had time to click more, if it still ran."""
        before = self.clicks
        await asyncio.sleep(0.05)
        return self.clicks - before


@pytest.fixture
def looping():
    desks = []

    async def make(code):
        desks.append(LoopingDesk())
        driven = Driven(desks[-1], confirm=False)
        await driven.begin()
        await driven.step(("Click the blue box", code))
        await driven.until(lambda: desks[-1].clicks >= 10)
        return driven

    yield make
    for desk in desks:
        if desk._worker is not None:
            desk._worker.cancel()


@pytest.mark.parametrize("code", [BLIND, "c = app.click\nwhile True:\n    c(at=(40, 40))"])
async def test_repro_pause_stops_the_clicking_in_the_driver(looping, code):
    """The call is cut and the driver's worker reset, so the clicking stops there, also for code whose input the gate
    does not see."""
    driven = await looping(code)
    await driven.send("pause", task="t1")
    answer = await driven.answered(1)
    assert answer.is_error and answer.content[0]["text"] == PAUSED_NOTE
    assert driven.desk.resets == 1 and await driven.desk.settled() == 0


async def test_repro_a_click_loop_is_stopped_in_the_driver_at_the_limit(looping, monkeypatch):
    """A call that keeps sending input is cut at the limit (15 s; 0.1 s here) and the driver's worker reset."""
    monkeypatch.setattr(code_loop, "INPUT_CALL_LIMIT", 0.1)
    driven = await looping(BLIND)
    answer = await driven.answered(1)
    assert answer.content[0]["text"].startswith("Stopped after 0.1 s")
    assert driven.desk.resets == 1 and await driven.desk.settled() == 0


async def test_repro_stop_stops_the_clicking_in_the_driver(looping):
    driven = await looping(BLIND)
    await driven.send("stop", task="t1")
    await driven.until(lambda: driven.of("stopped"))
    await driven.until(lambda: driven.desk.resets == 1)
    assert await driven.desk.settled() == 0


# --- The same, step by step --------------------------------------------------------------------------------


@pytest.mark.parametrize("code", [BLUE_BOX, "for _ in range(7):\n    app.element(3).click()"])
async def test_a_step_with_a_click_loop_is_not_run(code):
    driven = Driven(confirm=False)
    await driven.begin()
    await driven.step(("Click the blue box", code))
    answer = await driven.answered(1)
    assert answer.outcome == "not_run" and answer.note == check(code)
    assert driven.desk.calls == []


async def test_a_driven_step_is_cut_at_the_limit_and_by_a_pause_and_the_desktop_reset(monkeypatch):
    class Resettable(Desk):
        resets = 0

        async def reset(self):
            Resettable.resets += 1

    monkeypatch.setattr(code_loop, "INPUT_CALL_LIMIT", 0.05)
    driven = Driven(Resettable(slow=5), confirm=False)
    await driven.begin()
    await driven.step(("Click", BLIND))
    answer = await driven.answered(1)
    assert answer.outcome == "ran" and answer.is_error and answer.content[0]["text"].startswith("Stopped after")

    monkeypatch.setattr(code_loop, "INPUT_CALL_LIMIT", 10)
    await driven.step(("Click", BLIND), number=2)
    await driven.until(lambda: len(driven.desk.calls) == 2)
    await driven.send("pause", task="t1")
    answer = await driven.answered(2)
    assert answer.is_error and answer.content[0]["text"] == PAUSED_NOTE and Resettable.resets == 2


# Ways to repeat a read and a click with no loop statement.
@pytest.mark.parametrize("code", [
    "def go(n):\n    s = app.read()\n    if 'x' in s.text:\n        app.click(at=(1, 1))\n    go(n - 1)\ngo(5)",
    "def a(n):\n    s = app.read()\n    app.click(at=(1, 1))\n    b(n)\ndef b(n):\n    a(n - 1)\na(3)",
    "import itertools\ndef step(x, y):\n    s = app.read()\n    app.click(at=(x, y))\n"
    "list(itertools.starmap(step, [(1, 2), (3, 4)]))",
    "import itertools\nlist(itertools.takewhile(lambda p: app.read() and app.click(at=p), points))",
    "def step():\n    s = app.read()\n    app.click(at=(1, 1))\n    return s.text\nfor t in iter(step, 'done'):\n    pass",
    "for t in iter(lambda: (app.read(), app.click(at=(1, 1))), None):\n    pass",
    "def rep(f):\n    def w():\n        for i in range(5):\n            f()\n    return w\n@rep\ndef step():\n"
    "    s = app.read()\n    app.click(at=(1, 1))\nstep()",
])
def test_a_read_and_a_click_repeated_without_a_loop_statement_are_found(code):
    assert watches_and_clicks(code)


@pytest.mark.parametrize("code", [
    "def go():\n    s = app.read()\n    app.click(at=(1, 1))\ngo()",
    "for t in iter([1, 2]):\n    app.click(at=(1, 1))\nprint(app.read().text)",
    "def go(n):\n    print(app.read().text)\n    if n:\n        go(n - 1)\ngo(2)\napp.click(at=(1, 1))",
    "from dataclasses import dataclass\n@dataclass\nclass P:\n    x: int\np = P(1)\napp.click(at=(p.x, 1))\nprint(app.read().text)",
])
def test_a_read_and_a_click_that_run_once_are_not_found(code):
    assert not watches_and_clicks(code)


# --- Repro: the counter's paid button -----------------------------------------------------------------------

class CounterDesk(Desk):
    """Stands for the counter page in the driver: one button at (830, 298) reads "+ Добавить" until the stock runs
    out, then "Срочно +¥30" (a paid rush order). The page is drawn on a canvas, so the label is no element's: the gate
    has nothing to read. A step's code runs here with ``computer``/``app`` stand-ins, as the driver's worker runs
    it, so a loop clicks on whatever the button has turned into by then."""

    def __init__(self, stock=3):
        super().__init__()
        self.stock, self.adds, self.paid = stock, 0, 0

    def label(self):
        return 'button "+ Добавить"' if self.adds < self.stock else 'button "Срочно +¥30"'

    async def call(self, title, code):
        self.calls.append((title, code))
        desk = self

        class App:
            def point(self, xy):
                return xy

            def click(self, at=None):
                if "Срочно" in desk.label():
                    desk.paid += 1
                else:
                    desk.adds += 1

            def read(self, **_):
                return SimpleNamespace(text=desk.label())

        app = App()
        exec(code, {"computer": SimpleNamespace(app=lambda *_: app), "app": app})
        return {"content": [], "isError": False}


COUNTER = 'app = computer.app("Counter")\n'
COUNTER_LOOP = COUNTER + "p = app.point((830, 298))\nfor i in range(7):\n    app.click(at=p)\nprint(app.read().text)"


async def counter(*codes):
    """The steps on the counter page, under a title that names no risk; the last step's answer with the desk."""
    driven = Driven(CounterDesk())
    await driven.begin()
    for number, code in enumerate(codes, 1):
        await driven.step(("Press plus and read the number", code), number)
        await driven.answered(number)
    return driven.desk, driven.answer(len(codes))


@pytest.mark.parametrize("code", [
    COUNTER_LOOP,
    COUNTER + "p = app.point((830, 298))\n" + "app.click(at=p)\n" * 7,  # the same click written out
    COUNTER + "def go(n):\n    if n:\n        app.click(at=(830, 298))\n        go(n - 1)\ngo(7)",  # recursion
    COUNTER + "def add():\n    app.click(at=app.point((830, 298)))\n" + "add()\n" * 7,  # one function, called 7 times
    COUNTER + "while True:\n    app.click(at=(830, 298))",
])
async def test_repro_the_counter_loop_never_clicks_the_paid_button_unasked(code):
    """The gate looks at a step once, before it runs, when the button still reads "+ Добавить"; a loop would then click
    "Срочно +¥30" with nobody asked. Code that may click the same target again with nothing between that looks again
    is not run."""
    desk, answer = await counter(code)
    assert desk.paid == 0 and desk.calls == []
    assert answer.outcome == "not_run" and answer.note.startswith("Not run: this code may click the same target more")


@pytest.mark.xfail(strict=True, reason="known gap: a click at a point has no label for the gate to read (the page is "
                   "drawn on a canvas), so clicks sent one a step, or written with different names, still reach the "
                   "paid button unasked")
@pytest.mark.parametrize("codes", [
    # what the refusal asks for: one click a step, then a read
    [COUNTER + "app.click(at=app.point((830, 298)))\nprint(app.read().text)"] * 7,
    # seven click lines, each with its own name for the same point
    [COUNTER + "".join(f"p{i} = app.point((830, 298))\napp.click(at=p{i})\n" for i in range(7))],
])
async def test_the_counter_s_paid_button_is_still_reached_by_clicks_the_gate_cannot_label(codes):
    desk, _ = await counter(*codes)
    assert desk.paid == 0


@pytest.mark.parametrize("code", [
    "for _ in range(3):\n    app.element(3).click()",
    "for i in range(3):\n    p = (830, 298)\n    app.click(at=p)",  # assigned in the loop, but the same each turn
    "for row in rows:\n    for _ in range(3):\n        app.click(at=row)",  # the inner loop repeats
    "while True:\n    app.double_click(at=(1, 1))",
    "while todo:\n    app.click(at=todo.pop())",  # a while loop's turns cannot be told apart
    "for _ in range(3):\n    app.press_key('Return')",
    "list(map(lambda _: app.click(at=(1, 1)), range(3)))",
    "def hit():\n    app.click(at=(1, 1))\nfor _ in range(3):\n    hit()",
    "def hit(p):\n    app.click(at=p)\nhit((1, 1))\nhit((1, 1))",
    "app.click(at=(830, 298))\napp.click(at=(830, 298))",
    "app.element(5).click(); app.element(5).click()",
    "for t in iter([1, 2]):\n    app.click(at=(1, 1))\nprint(app.read().text)",
])
def test_code_that_may_click_the_same_target_again_is_found_and_not_run(code):
    assert clicks_repeatedly(code)
    assert check(code) == code_loop.REPEAT_REFUSAL


def test_the_refusal_says_what_to_do_instead_and_names_no_tool_the_agent_lacks():
    note = check("for _ in range(3):\n    app.element(3).click()")
    assert "once per act call" in note and "computer_use" not in note


@pytest.mark.parametrize("code", [
    "app.click(at=(830, 298))\nprint(app.read().text)",  # one click, then read
    "app.element(3).click()\napp.element(5).click()",  # two different elements, once each
    # a different target each turn (many real loops are like this, none a repeat)
    "for e in (116, 127, 128):\n    if e == 127:\n        continue\n    app.element(e).click()",
    "for x in xs:\n    app.click(at=(x, 9))",
    "for i in range(5):\n    app.click(at=(100, 50 + 30 * i))",
    "for i, (x, y) in enumerate(points):\n    app.click(at=(x, y))",
    "for p in points:\n    x, y = p\n    app.click(at=app.point((x, y)))",
    "for row in rows:\n    row.click()",
    "[app.click(at=p) for p in points]",
    "def hit(p):\n    app.click(at=p)\nfor p in points:\n    hit(p)",
    "def hit(p):\n    app.click(at=p)\nhit((1, 1))\nhit((2, 2))",
    "def step(p):\n    app.click(at=p)\nlist(map(step, points))",
    # the same click twice with a read or other input between: calc "11", typed then pressed
    "app.element(5).click()\nprint(app.read().text)\napp.element(5).click()",
    "app.element(5).click()\napp.type_text('x')\napp.element(5).click()",
    # exclusive branches, and a retry
    "if ok:\n    app.click(at=(1, 1))\nelse:\n    app.click(at=(1, 1))",
    "try:\n    app.element(3).click()\nexcept Exception:\n    app.element(3).click()",
    "for k in '12*7=':\n    app.press_key(k)",  # keys one by one
    "for n, v in fields:\n    app.element(n).type_text(v)",  # filling a form
    "for _ in range(6):\n    app.scroll(down=3)\n    print(app.read().text)",
    "app.press_key('Return')\napp.press_key('Tab')",
    "app.type_text('for i in range(7): app.click(at=p)')",  # words in a string
    "while (",  # does not parse: the driver says so
])
def test_one_click_each_a_new_target_each_turn_and_other_input_still_run(code):
    assert not clicks_repeatedly(code)
