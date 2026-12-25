"""One authorizer, and the steps a calling agent sends through it: code check, questions and the desktop's answer."""

from dastyor_bridge.app_bindings import Bindings
from dastyor_bridge.arbiter import Arbiter
from dastyor_bridge.authorizer import Authorizer
from dastyor_bridge.code_check import KNOWN
from dastyor_bridge.code_loop import Worker
from dastyor_bridge.confirmation import Confirmations
from dastyor_bridge.driver import StepExecution, run_step
from dastyor_bridge.gate import Gate
from dastyor_bridge.run import Run
from dastyor_bridge.scope import EveryApp


def authorizer_for(confirm=False, foreground=None, runs_commands=None):
    """An authorizer whose user says yes to every question, its arbiter, and the questions so far."""
    confirmations, questions = Confirmations(), []

    def emit(event):
        if event.type == "confirm":
            questions.append(event.fields["question"])
            confirmations.answer(event.fields["id"], True)

    run = Run("t1", emit, keys_timeout=0.01)  # no overlay answers here
    arbiter = Arbiter(lambda: confirmations.waiting)
    arbiter.begin(run.say)
    authorizer = Authorizer(run, Gate("act", EveryApp(), confirm=confirm), confirmations, arbiter,
                            on_refused=lambda title, code: None, foreground=foreground, runs_commands=runs_commands)
    return authorizer, arbiter, questions


class Calls:
    """The calls of one driver session, whose worker keeps their names for the next call."""

    def __init__(self, authorize):
        self.authorize = authorize
        self._bindings = Bindings()
        self._worker = Worker()

    async def step(self, title: str, code: str, worked: bool = True) -> StepExecution | str:
        """The call once it ran, or why it did not. ``worked``: whether the driver answers it without an error."""
        class Desktop:
            async def call(self, title, code):
                return {"content": [], "isError": not worked}

        done = await run_step(Desktop(), self._worker, title, code, lambda kind, data: None, self.authorize,
                              known=KNOWN, bindings=self._bindings)
        if done.outcome != "ran":
            return done.note
        receipt = {"transport": "globalHID", "state": "invoked"} if code.startswith("computer.click") else ""
        self.authorize.step_ended("tool_result", {"result": receipt})
        return done
