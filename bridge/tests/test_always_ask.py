"""``always_ask``: input that an app runs as a command is asked about even with confirmations off."""

from dastyor_bridge.gate import Decision, Gate, OutOfScope
from dastyor_bridge.scope import EveryApp, OneApp

HOLD = ("Click the star", 'computer.click(target=computer.app("Game").point((40, 30)))')
LOOK = ("Look at the app", 'computer.app("Game").read(view="image")')


def test_the_gate_asks_whatever_the_confirmation_settings():
    for confirm, confirm_all in ((False, False), (True, False), (False, True)):
        gate = Gate("act", EveryApp(), confirm=confirm, confirm_all=confirm_all)
        assert gate.check(*HOLD, always_ask=True) is Decision.CONFIRM


def test_without_it_nothing_changes():
    assert Gate("act", EveryApp(), confirm=False).check(*HOLD) is Decision.ALLOW
    assert Gate("act", EveryApp()).check(*HOLD) is Decision.CONFIRM


def test_it_never_lets_more_through():
    assert Gate("dry", EveryApp()).check(*HOLD, always_ask=True) is Decision.REFUSE
    assert isinstance(Gate("act", OneApp("Game")).check(*HOLD, always_ask=True), OutOfScope)
    # A read is not input: nothing to ask.
    assert Gate("act", EveryApp(), confirm=False).check(*LOOK, always_ask=True) is Decision.ALLOW
