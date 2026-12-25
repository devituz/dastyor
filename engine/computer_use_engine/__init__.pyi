# Changed for Dastyor: the usage notes are in interface_adapter/mcp/instructions.py.
# coding: utf-8
# Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass
from types import TracebackType
from typing import Literal, NotRequired, Self, TypedDict, TypeVar, overload

_AppT = TypeVar("_AppT", bound=App)

__all__ = [
    "ActionResult",
    "ActionImpact",
    "ActualInputImpact",
    "InputAttempt",
    "InputProgress",
    "InputEffect",
    "PreparationImpact",
    "App",
    "AppInfo",
    "Button",
    "ClickOption",
    "Computer",
    "ComputerUseError",
    "Direction",
    "DragFeedback",
    "DragGesture",
    "TouchGesture",
    "DragState",
    "Element",
    "ElementMatch",
    "ElementPath",
    "ElementSelector",
    "Observation",
    "ObservationError",
    "Point",
    "Target",
    "TextPage",
    "View",
    "VisualElement",
    "VisualIndex",
    "VisualRef",
    "WindowInfo",
    "__version__",
]

Point = tuple[float, float]
View = Literal["tree", "image", "both"]
Direction = Literal["up", "down", "left", "right"]
Button = Literal["left", "right", "middle"]

@dataclass(frozen=True, kw_only=True)
class ClickOption:
    button: Button = "left"
    count: Literal[1, 2] = 1

class ElementMatch(TypedDict, total=False):
    # Canonical role words: 'menuItem' and 'menu item' select the same role.
    role: str
    name: str
    identifier: str

@dataclass(frozen=True)
class VisualRef:
    """A frame-scoped reference returned in an observation's visual table."""
    ref: int

class VisualElementInfo:
    ref: int
    label: str
    rect: tuple[float, float, float, float]
    source: str
    confidence: float
    frame_id: str
    @property
    def center(self) -> tuple[float, float]: ...

class VisualIndex:
    frame_id: str
    elements: tuple[VisualElementInfo, ...]
    truncated: bool
    source: str
    detail: str
    def element(self, ref: int) -> VisualElementInfo | None: ...

ElementPath = list[str | ElementMatch]
ElementSelector = int | str | ElementPath | VisualRef

class Computer:
    def __init__(
        self, *, allow_global_input: bool = True, app_provider: Callable[[str], type[App] | None] | None = None
    ) -> None: ...
    def close(self) -> None: ...
    def __enter__(self) -> Computer: ...
    def __exit__(
        self, exc_type: type[BaseException] | None, exc_value: BaseException | None, traceback: TracebackType | None
    ) -> None: ...
    def list_apps(self) -> list[AppInfo]: ...
    def list_windows(self, *, app_name: str) -> WindowCatalogue: ...
    @overload
    def app(self, selector: int | str, *, app_class: None = None) -> App: ...
    @overload
    def app(self, selector: int | str, *, app_class: type[_AppT]) -> _AppT: ...
    @overload
    def app(self, *, window_title: str, app_class: type[_AppT]) -> _AppT: ...
    @overload
    def app(self, *, window_title: str, app_class: None = None) -> App: ...
    def read(
        self, *, view: View = "both", full: bool = False, visual: Literal["auto", "always", "never"] = "never",
    ) -> Observation: ...

    def point(self, at: Point) -> Target: ...
    def click(
        self,
        options: ClickOption | None = None,
        *,
        at: Point | Target | None = None,
        target: Element | Target | None = None,
    ) -> ActionResult: ...
    def scroll(
        self,
        direction: Direction,
        *,
        at: Point | Target | None = None,
        target: Element | Target | None = None,
        pages: float = 1,
    ) -> ActionResult: ...
    def drag(self, start: Point | Element | Target, end: Point | Element | Target) -> ActionResult: ...
    def gesture(self, start: Point | Element | Target | None = None) -> TouchGesture: ...
    def begin_drag(self, start: Point | Element | Target, *, timeout: float = 30) -> DragGesture: ...

    def type_text(self, text: str) -> ActionResult: ...
    def press_key(self, key: str) -> ActionResult: ...
    def paste(self, text: str) -> ActionResult: ...

class TouchGesture:
    def finger(self, index: int) -> TouchGesture: ...
    def down(self, target: Point | Element | Target) -> TouchGesture: ...
    def move_to(self, target: Point | Element | Target, *, duration: float = 0.3) -> TouchGesture: ...
    def hold(self, duration: float) -> TouchGesture: ...
    def up(self) -> TouchGesture: ...
    def perform(self) -> ActionResult: ...

class DragGesture:
    def move_to(self, target: Point | Element | Target) -> ActionResult: ...
    def move_and_observe(
        self, target: Point | Element | Target, *, app: App | None = None, window: int | None = None,
    ) -> DragFeedback: ...
    def status(self) -> DragState: ...
    def release(self) -> ActionResult: ...
    def __enter__(self) -> DragGesture: ...
    def __exit__(
        self, exc_type: type[BaseException] | None, exc_value: BaseException | None, traceback: TracebackType | None
    ) -> None: ...

class DragState(TypedDict):
    gestureId: str
    scope: NotRequired[Literal["global", "app"] | None]
    releaseDispatch: NotRequired[Literal["dispatched", "notDispatched"] | None]
    state: Literal["holding", "released", "expired", "unknown"]
    remainingMs: int | None
    timeoutMs: int | None
    endReason: str | None
    position: Mapping[str, float] | None
    sampledAtUptimeMs: float

@dataclass(frozen=True)
class DragFeedback:
    action: ActionResult | None
    observation: Observation | None
    gesture: DragState | None
    observation_error: BaseException | None = None
    gesture_error: BaseException | None = None

class Target:
    def preview(self) -> bytearray: ...
    def at(self, point: Point) -> Target: ...

class App:
    @classmethod
    def from_app(cls, app: App) -> Self: ...
    def point(self, at: Point, *, window: int | None = None) -> Target: ...
    def close_window(self, window: int) -> ActionResult: ...
    def reopen(self) -> ActionResult: ...
    def element(
        self, target: ElementSelector, *, timeout_ms: int = 3000, window: int | None = None, fresh: bool = False
    ) -> Element | VisualElement: ...
    def read(
        self, *, view: View = "tree", full: bool = False, menu_path: list[str] | None = None,
        allow_foreground: bool = False, window: int | None = None,
        visual: Literal["auto", "always", "never"] = "never",
        until_text: str | None = None, timeout_ms: int = 5000,
    ) -> Observation: ...

    def click(
        self, options: ClickOption | None = None, *, at: Point | Target,
        window: int | None = None, force_pointer: bool = False,
    ) -> ActionResult: ...
    def scroll(self, direction: Direction, *, at: Point | Target, pages: float = 1, window: int | None = None) -> ActionResult: ...
    def drag(
        self, start: Point | Element | Target, end: Point | Element | Target, *, window: int | None = None,
    ) -> ActionResult: ...
    def gesture(self, start: Point | Element | Target | None = None) -> TouchGesture: ...
    def begin_drag(
        self, start: Point | Element | Target, *, window: int | None = None, timeout: float = 30,
    ) -> DragGesture: ...

    def type_text(self, text: str, *, window: int | None = None) -> ActionResult: ...
    def paste(self, text: str, *, window: int | None = None) -> ActionResult: ...
    def press_key(self, key: str, *, window: int | None = None) -> ActionResult: ...

class Element:
    @property
    def target(self) -> Target: ...
    def read(self, *, cursor: str | None = None) -> Observation: ...
    def read_text(self, *, cursor: str | None = None, length: int = 4096) -> TextPage: ...

    def click(self, options: ClickOption | None = None) -> ActionResult: ...
    def scroll(self, direction: Direction, *, pages: float = 1) -> ActionResult: ...

    def type_text(self, text: str, *, replace: bool = False) -> ActionResult: ...
    def paste(self, text: str) -> ActionResult: ...
    def press_key(self, key: str) -> ActionResult: ...

    def focus(self) -> ActionResult: ...
    def open_menu(self) -> ActionResult: ...
    def perform_action(self, action: str) -> ActionResult: ...

class VisualElement:
    """A pointer-addressable region from `App.read(visual=...)`."""
    @property
    def ref(self) -> int: ...
    @property
    def label(self) -> str: ...
    @property
    def rect(self) -> tuple[float, float, float, float]: ...
    @property
    def confidence(self) -> float: ...
    @property
    def target(self) -> Target: ...
    def click(self, options: ClickOption | None = None) -> ActionResult: ...
    def scroll(self, direction: Direction, *, pages: float = 1) -> ActionResult: ...
    def read_text(self, *, length: int = 4096) -> TextPage: ...

class Observation:
    def read_details(
        self, *, element: int | None = None, cursor: str | None = None, length: int = 4096
    ) -> TextPage: ...
    text: str
    screenshot: bytearray | None
    preparation: Mapping[str, object] | None
    visual: VisualIndex | None

class AppInfo:
    visible_window_count: int | None  # None when unavailable.
    window_titles: tuple[str, ...]  # Up to two short titles from visible windows.
    id: int
    display_name: str
    is_running: bool
    identifier: str | None
    aliases: tuple[str, ...]

class WindowChoice:
    app_id: int
    window_ref: int
    title: str | None
    app_is_foreground: bool | None

class WindowCatalogue:
    windows: tuple[WindowChoice, ...]
    stop_reasons: tuple[str, ...]

class WindowInfo:
    id: int
    title: str

class _ActionReceipt:
    target: str
    intent: str | None
    status: Literal["dispatched", "verified"]
    detail: str
    impact: ActionImpact | None

class ActionResult(_ActionReceipt):
    observation: Observation | None
    observation_status: Literal["available", "partial", "unavailable", "not_requested"]
    observation_error: ObservationError | None
    window_lifecycle: Literal["observed", "closed", "unknown", "not_applicable"]
    choices: tuple[WindowInfo, ...]

class PreparationImpact:
    mouse: Literal["yes", "no", "unknown"]
    keyboard: Literal["yes", "no", "unknown"]
    activation: Literal["yes", "no", "unknown"]
    clipboard: Literal["yes", "no", "unknown"]

class InputEffect:
    stage: Literal["preparation", "input", "cleanup"]
    device: Literal["mouse", "keyboard", "focus", "element", "clipboard", "application"]
    transport: Literal["globalHID", "process", "accessibility", "activation", "windowServer", "clipboard", "launch"]
    mechanism: str
    state: Literal["invoked", "possible", "notInvoked"]

class ActualInputImpact:
    coverage: Literal["complete", "partial"]
    effects: tuple[InputEffect, ...]
    foreground_changed: Literal["yes", "no", "unknown"]
    desktop_changes: Mapping[str, Literal["yes", "no", "unknown"]] | None
    clipboard_restoration: Literal["notUsed", "restored", "ownershipLost", "failed", "unknown"]
    foreground_restoration: Literal[
        "notUsed", "notNeeded", "restored", "ownershipLost", "retained", "unavailable", "failed", "unknown"
    ]
    omitted_effects: int
    # Additional observations are present on negotiated Windows receipts.
    observations: tuple[Mapping[str, object], ...]
    revocation_reason: str | None
    clipboard_progress: tuple[Mapping[str, object], ...]
    system_input: tuple[Mapping[str, object], ...]

class InputProgress:
    unit: Literal["utf16", "keyEvent", "command"]
    planned: int
    accepted_at_least: int
    confirmed_at_least: int
    more_may_have_run: bool
    stop_reason: Literal[
        "userTakeover", "recipientChanged", "cancelled", "deadline", "transport", "observation", "unavailable", "cleanup"
    ] | None
    held: tuple[Literal["key"], ...]

class InputAttempt:
    route: str
    declared_global_input: Literal["yes", "no", "unknown"]
    preparation_potential: PreparationImpact | None
    foreground_requested: bool
    preparation_only: bool
    preparation: tuple[str, ...] | None
    dispatch: Literal["notDispatched", "dispatched", "partial", "unknown"]
    cleanup: Literal["complete", "failed", "unknown"]
    actual: ActualInputImpact | None
    mechanism_family: str | None
    input_progress: InputProgress | None
    transport: Mapping[str, object]

class ActionImpact:
    global_input_allowed: bool
    attempts: tuple[InputAttempt, ...]
    decisions: tuple[Mapping[str, object], ...]

class ObservationError:
    code: str
    detail: str
    session_usable: bool

class TextPage:
    text: str
    total: int
    next: str | None

class ComputerUseError(Exception):
    code: str
    effect: Literal["none", "possible", "partial"]
    target: str
    detail: str
    impact: ActionImpact | None
    action_receipt: _ActionReceipt | None
    scope_cleanup: Literal["unknown"] | None
    observation: Observation | None
    observation_status: Literal["available", "partial", "unavailable", "not_requested"]
    observation_error: ObservationError | None
    window_lifecycle: Literal["observed", "closed", "unknown", "not_applicable"]
    choices: tuple[WindowInfo, ...]

__version__: str
