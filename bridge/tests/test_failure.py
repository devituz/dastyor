"""Why a task failed, in one line: the innermost message that says something."""

import pytest

from dastyor_bridge.failure import PLAIN_FAILURE, AgentFailed, reason_for


def caused_by(outer: BaseException, inner: BaseException) -> BaseException:
    outer.__cause__ = inner
    return outer


def test_the_innermost_message_is_the_reason():
    error = caused_by(RuntimeError("The step failed"), caused_by(OSError("The connection closed"), AgentFailed("Mail quit")))
    assert reason_for(error) == "Mail quit"


def test_a_message_that_only_names_its_class_is_passed_over():
    assert reason_for(caused_by(RuntimeError("Mail quit"), ValueError("ValueError"))) == "Mail quit"


def test_only_the_first_line_with_words_is_said():
    assert reason_for(RuntimeError("\n  Mail quit \nTraceback: ...")) == "Mail quit"


@pytest.mark.parametrize("error", [RuntimeError(), RuntimeError("TimeoutError"), caused_by(KeyError(), OSError("  "))])
def test_with_nothing_to_say_the_reason_is_a_plain_one(error):
    assert reason_for(error) == PLAIN_FAILURE


def test_errors_that_cause_each_other_do_not_go_round_for_ever():
    first, second = RuntimeError("first"), RuntimeError("second")
    first.__cause__, second.__cause__ = second, first
    assert reason_for(first) == "second"
