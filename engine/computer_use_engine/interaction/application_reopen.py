# Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.

"""One background lifecycle request on the retained application and its bounded read suffix."""

import asyncio
import time

from computer_use.diagnostics import local_failure
from computer_use.errors import ComputerUseError
from computer_use.identity import FrozenRecord
from computer_use.interaction.query.instances.scope import connected_platform, resolve, validate_session
from computer_use.interaction.write.impact import actual_impact
from computer_use.interaction.write.request.model import ObservedAction
from computer_use.native.contracts import ApplicationBinding, Intent
from computer_use.session.events import action_completed, observations_before_write
from computer_use.session.observation_data import observation_data
from computer_use.session.operations import current_operation_budget
from computer_use.session.results import action_result
from computer_use.session.surface_content import content_kind

APP_REOPEN_HINT = "To request a window from this running application in the background, call app.reopen()."
ONLY_DESKTOP = "only the desktop and taskbar, no folder window"
FOLDER_WINDOW_HINT = "Only the desktop and taskbar are open. To open a folder window, call app.reopen()."
FOLDER_WINDOW_PENDING = (
    "Windows accepted the request for a folder window, but none has appeared yet. "
    "Read the application again before another app.reopen()."
)
FOLDER_WINDOW_MISSING = (
    "A folder window was requested a moment ago and has not appeared yet. No second request was sent. "
    "Read the application again."
)
# Windows can need longer than one call to show a folder window, and a second
# request could then open a second one. The driver process and its session can
# be replaced in between, so the time of each request is kept here.
FOLDER_REQUEST_S = 10
_folder_requests = {}


def _folder_requested(target):
    """A recent request for this application, or one from a session whose tokens no longer compare."""
    now = time.monotonic()
    for key, sent in list(_folder_requests.items()):
        if now - sent >= FOLDER_REQUEST_S:
            del _folder_requests[key]
    return any(session != target.session or application == target.application
               for session, application in _folder_requests)


def has_working_window(directory):
    return any(content_kind(item) not in ("menu", "application") for item in directory["surfaces"])


def can_reopen_application(controller, directory):
    """Use completeness of window roots independently of gaps in attached menu content."""
    return (
        "nativeBackgroundApplicationReopen" in controller.transport.capabilities
        and not has_working_window(directory)
        and directory.get("rootDiscoveryComplete") is True
    )


async def observe_reopened(controller, ui):
    """Give the retained process time to publish its window inside the original call."""
    directory, _ = await resolve(controller, ui, "tree", allow_startup=False)
    budget = current_operation_budget()
    for delay in (0.08, 0.16, 0.32, 0.64):
        # A complete list of window roots is still a point-in-time observation.
        # In particular, partial menu content does not settle a dispatched reopen.
        # Nor does the desktop, which is there with or without the new window.
        if has_working_window(directory) and not directory.get("onlyDesktop"):
            break
        remaining = budget.remaining() if budget is not None else None
        if remaining is not None and remaining <= int(delay * 1000) + 100:
            break
        await asyncio.sleep(delay)
        directory, _ = await resolve(controller, ui, "tree", allow_startup=False)
    return directory


async def reopen_application(controller, ui, collect):
    validate_session(controller, ui)
    windows = await connected_platform(controller) == "windows"
    running = controller.state(ui).running
    if windows and running is not None:
        # Hidden windows disappear from EnumWindows. A retained application
        # token lets the driver validate the original HWND without a UIA read.
        target = ApplicationBinding(running.session, running.application)
        directory = None
    else:
        directory, _ = await resolve(controller, ui, "image" if windows else "tree", allow_startup=False)
        target = ApplicationBinding(directory["session"], directory["application"])
    if "nativeBackgroundApplicationReopen" not in controller.transport.capabilities:
        raise local_failure("This driver does not provide background application reopen.", "unsupported_operation")
    # The Windows driver must check even visible entries for minimization.
    window_present = not windows and has_working_window(directory)
    if not windows and not window_present and not can_reopen_application(controller, directory):
        raise local_failure("The application's current window catalogue is incomplete.", "observation_incomplete")

    if windows and _folder_requested(target):
        if (await observe_reopened(controller, ui)).get("onlyDesktop"):
            raise local_failure(FOLDER_WINDOW_MISSING, "observation_incomplete")
        _folder_requests.pop((target.session, target.application), None)

    receipt = {
        "intent": "reopen", "target": target.application, "status": "verified",
        "detail": "The original running application already has a window.",
    }

    if window_present:
        action_completed(receipt)
    else:
        observations_before_write(ui)
        try:
            with controller.port.calls.claim(3000) as remaining:
                async with controller.port.calls.operation(target, remaining, intent=Intent("reopen")) as lease:
                    native = await controller.port.reopen_application(lease.token, lease.target, lease.remaining())
                    dispatched = native["dispatch"] == "dispatched"
                    impact = native.get("impact")
                    if windows and impact and any(effect.transport == "launch" for effect in impact.effects):
                        _folder_requests[target.session, target.application] = time.monotonic()
                    if dispatched:
                        receipt.update(
                            status="dispatched", detail="The original running application accepted a background reopen."
                        )
                    if windows:
                        receipt["impact"] = _reopen_impact(
                            native, dispatched, controller.port.policy.allow_global_input
                        )
                    action_completed(receipt)
        except BaseException as error:
            if windows and getattr(error, "effect", None) != "none":
                # The request may have been sent. A later one looks first.
                _folder_requests[target.session, target.application] = time.monotonic()
            if receipt["status"] == "dispatched":
                error.action_receipt = receipt
                error.add_note("The background reopen was already dispatched.")
            raise

    try:
        if receipt["status"] == "dispatched":
            directory = await observe_reopened(controller, ui)
            if directory.get("onlyDesktop"):
                receipt["detail"] = FOLDER_WINDOW_PENDING
            elif windows and has_working_window(directory):
                # It appeared. If only the desktop is there next time, the window was closed.
                _folder_requests.pop((target.session, target.application), None)
        elif not window_present:
            # A window appeared before the native recheck. No request is pending.
            directory, _ = await resolve(controller, ui, "tree", allow_startup=False)
        observed = await collect(ui, "tree", False, None, directory, None, None, None)
        metadata = observation_data(observed) or {}
        outcome = ObservedAction(
            receipt, observation=observed, observation_status="partial" if metadata.get("partial") else "available",
            window_lifecycle="not_applicable",
        )
    except asyncio.CancelledError as error:
        error.action_receipt = receipt
        error.add_note(receipt["detail"])
        raise
    except Exception as error:  # noqa: BLE001 - a failed observation cannot erase a lifecycle request
        gap = FrozenRecord({
            "code": error.code if isinstance(error, ComputerUseError) else "observation_failed",
            "detail": str(error),
            "session_usable": controller.transport.session == target.session and not controller.port.calls.retired,
        })
        outcome = ObservedAction(receipt, observation_error=gap, window_lifecycle="not_applicable")
    return action_result(receipt, observation=outcome)


def _reopen_impact(native, dispatched, allow_global_input):
    attempts = ()
    if dispatched:
        attempts = ({
            "route": "reopen_application", "declared_global_input": "no", "preparation_potential": None,
            "foreground_requested": False, "preparation_only": False, "preparation": (), "dispatch": native["dispatch"],
            "cleanup": "complete", "actual": actual_impact(native["impact"]) if native.get("impact") else None,
            "mechanism_family": None, "input_progress": None, "transport": {},
        },)
    return {
        "global_input_allowed": allow_global_input, "attempts": attempts,
        "decisions": ({
            "stage": "execution", "intent": "reopen", "address": "application",
            "reason": "dispatched" if dispatched else "alreadyOpen", "remaining": (),
        },),
    }
