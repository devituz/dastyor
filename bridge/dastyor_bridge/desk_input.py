"""Where the pointer is, and when each kind of input last came (macOS, CoreGraphics, the HID system state).

The desktop's idle time says only when the last input came, from anyone. ``hands_off`` uses these two besides it: the
pointer's place, to tell a hand that keeps moving it from the agent's jumps, and the time of the last press by kind, to
tell what goes on from the press that started a task. Nothing here says which key it was.
"""

import ctypes
import ctypes.util
import logging
from typing import Callable

log = logging.getLogger(__name__)

HID_SYSTEM_STATE = 1  # kCGEventSourceStateHIDSystemState: the hardware's input, whoever posted it
MAC_EVENT_TYPES = {
    "motion": (5,),  # kCGEventMouseMoved
    "key": (10, 11, 12),  # kCGEventKeyDown, kCGEventKeyUp, kCGEventFlagsChanged
    "scroll": (22,),  # kCGEventScrollWheel
    "other_button": (3, 4, 7, 25, 26, 27),  # right down, up, dragged; other down, up, dragged
    "left_press": (1,),  # kCGEventLeftMouseDown
    "left_button": (1, 2, 6),  # left down, up, dragged
}


class _Point(ctypes.Structure):
    _fields_ = [("x", ctypes.c_double), ("y", ctypes.c_double)]


class MacDesk:
    def __init__(self, graphics, foundation):
        graphics.CGEventCreate.restype = ctypes.c_void_p
        graphics.CGEventCreate.argtypes = [ctypes.c_void_p]
        graphics.CGEventGetLocation.restype = _Point
        graphics.CGEventGetLocation.argtypes = [ctypes.c_void_p]
        graphics.CGEventSourceSecondsSinceLastEventType.restype = ctypes.c_double
        graphics.CGEventSourceSecondsSinceLastEventType.argtypes = [ctypes.c_int32, ctypes.c_uint32]
        foundation.CFRelease.restype = None
        foundation.CFRelease.argtypes = [ctypes.c_void_p]
        self._cg = graphics
        self._cf = foundation

    def pointer(self) -> tuple[float, float] | None:
        """Where the pointer is, in screen points; None when it cannot be read."""
        event = self._cg.CGEventCreate(None)
        if not event:
            return None
        try:
            point = self._cg.CGEventGetLocation(event)
            return point.x, point.y
        finally:
            self._cf.CFRelease(event)

    def since(self, kind: str) -> float | None:
        """Seconds since the last input of this kind (``MAC_EVENT_TYPES``), from anyone."""
        return min(self._cg.CGEventSourceSecondsSinceLastEventType(HID_SYSTEM_STATE, event)
                   for event in MAC_EVENT_TYPES[kind])


def _desk() -> MacDesk | None:
    """This Mac's input, or None where it cannot be read."""
    graphics = (ctypes.util.find_library("CoreGraphics")
                or "/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics")
    foundation = (ctypes.util.find_library("CoreFoundation")
                  or "/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")
    try:
        desk = MacDesk(ctypes.CDLL(graphics), ctypes.CDLL(foundation))
        return desk if desk.pointer() is not None else None
    except (OSError, AttributeError, ValueError) as error:
        log.info("Cannot read the pointer and input by kind here: %s", type(error).__name__)
        return None


def desk_pointer() -> Callable[[], tuple[float, float] | None] | None:
    """Where the pointer is on this desktop, and nothing else of its input; None where it cannot be read."""
    desk = _desk()
    return None if desk is None else desk.pointer


def desk_presses() -> Callable[[str], float | None] | None:
    """Seconds since the last input of one kind (``hands_off.PRESSES``), which key never; None where it cannot be read."""
    desk = _desk()
    return None if desk is None else desk.since
