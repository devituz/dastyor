"""Entry point: wires stdin and stdout to a session. No behaviour lives here."""

import argparse
import asyncio
import os
import sys

from .desk_input import desk_pointer, desk_presses
from .driver import Desktop, Driving
from .fake_agent import DemoDesktop
from .foreground import app_shower, desktop_foreground
from .hands_off import HandsOff, desktop_idle
from .pointer import desktop_bounds, screen_size
from .protocol import Event, StepAnswer, encode_event, encode_reply
from .redact import Redactor, scrub_stderr
from .runs_commands import command_apps_reader
from .scope import EveryApp, OneApp, Scope
from .server import CLOSE_SECONDS, LET_GO_SECONDS, NOT_LET_GO, end_within, let_go_within, serve
from .session import Session
from .stdio import claim_stdout, stdin_reader

PAUSE_VARIABLE = "DASTYOR_PAUSE_ON_INPUT"
BAR_VARIABLE = "DASTYOR_BAR"  # set by the app, whose bar is over the screen and answers ``pointer``


def _arguments(argv):
    parser = argparse.ArgumentParser(prog="dastyor-bridge", description=__doc__)
    parser.add_argument("--fake", action="store_true", help="A demo desktop: each step says what it would have run; nothing is clicked or typed.")
    parser.add_argument("--step-delay", type=float, default=1.0, help="Seconds each demo step takes.")
    parser.add_argument("--no-confirm", action="store_true", help="Never ask before risky steps.")
    parser.add_argument("--confirm-all", action="store_true", help="Ask before every step that clicks or types.")
    parser.add_argument("--private-app", metavar="APP", help="Private mode: see and use only this app.")
    return parser.parse_args(argv)


def _scope(args) -> Scope:
    """Private mode with no app picked shares nothing: an empty name matches no app."""
    return EveryApp() if args.private_app is None else OneApp(args.private_app)


def _desktop(args) -> Desktop:
    if args.fake:
        return DemoDesktop(step_delay=args.step_delay)
    from .real_desktop import ComputerUseDesktop

    return ComputerUseDesktop()


def _hands_off(args) -> HandsOff | None:
    """Pause when you use the mouse or keyboard; on unless the app says otherwise, off for the demo."""
    if args.fake or os.environ.get(PAUSE_VARIABLE, "1").strip() == "0":
        return None
    return HandsOff(desktop_idle(), pointer=desk_pointer(), presses=desk_presses())


def _show(args):
    """Bring the app a task acts on forward, so you see the agent work; never in the demo. Each task's mode decides
    whether it is used: Act shows the app, the overlay's Background mode leaves it where it is (``Session``)."""
    if args.fake:
        return None
    return app_shower()


async def _run(args, redactor: Redactor) -> None:
    events = claim_stdout()

    def write(event: Event) -> None:
        print(encode_event(event, redactor.scrub), file=events, flush=True)

    def answer(step: StepAnswer) -> None:
        print(encode_reply(step, redactor.scrub), file=events, flush=True)

    desktop = _desktop(args)
    session = Session(
        write,
        confirm=not args.no_confirm,
        confirm_all=args.confirm_all,
        hands_off=_hands_off(args),
        screen=screen_size(),
        desktop_bounds=desktop_bounds,
        driving=Driving(desktop, answer),
        scope=_scope(args),
        foreground=None if args.fake else desktop_foreground(),
        runs_commands=None if args.fake else command_apps_reader(),
        show=_show(args),
        on_app_gone=lambda: end_within(CLOSE_SECONDS),
        on_run_ending=lambda: let_go_within(LET_GO_SECONDS, lambda: write(Event("helper_ended", {"reason": NOT_LET_GO}))),
        bar=os.environ.get(BAR_VARIABLE) == "1",
    )

    def input_ended() -> None:
        session.input_ended()
        end_within(CLOSE_SECONDS)

    try:
        await serve(stdin_reader(input_ended), session, on_input_end=input_ended)
    finally:
        await desktop.close()


def main(argv=None) -> int:
    redactor = Redactor.from_env(os.environ)
    scrub_stderr(redactor)
    asyncio.run(_run(_arguments(argv), redactor))
    return 0


if __name__ == "__main__":
    sys.exit(main())
