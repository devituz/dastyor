# coding: utf-8
# Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.

"""Presentation options scoped to one public observation call."""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar

_visual_text = ContextVar("computer_use_visual_text", default=False)


@contextmanager
def visual_text_scope(enabled: bool) -> Iterator[None]:
    """Ask native captures in this observation to return OCR evidence.

    This is a presentation option, not an input or scope decision: it only
    controls whether a window capture also collects text regions from the
    pixels it already photographed. The scope ends with the public read.
    """
    token = _visual_text.set(enabled)
    try:
        yield
    finally:
        _visual_text.reset(token)


def visual_text_requested() -> bool:
    """Whether the current observation asked captures to collect OCR evidence."""
    return _visual_text.get()


_settle_input = ContextVar("computer_use_settle_input", default=True)


@contextmanager
def settle_scope(enabled: bool) -> Iterator[None]:
    """Whether native captures in this observation first wait out recent input.

    By default a Windows capture waits until 500 ms after the last input it sent, so the app can paint first. A
    caller that compares the picture by time with its own frames can turn that wait off for one read. Nothing about
    what is captured, its scope or its checks changes. The scope ends with the public read.
    """
    token = _settle_input.set(enabled)
    try:
        yield
    finally:
        _settle_input.reset(token)


def settle_requested() -> bool:
    """Whether the current observation's captures wait out recent input first (the default)."""
    return _settle_input.get()


_settle_reported = ContextVar("computer_use_settle_reported", default=False)


@contextmanager
def settle_reported_scope() -> Iterator[None]:
    """Let the wait for recent input end once the window has reported a change since it and is quiet again.

    A report is not the input's result: an application may show a first change at once and the result later. So only
    a caller that does not judge the picture asks for this. The wait is never longer than without it.
    """
    token = _settle_reported.set(True)
    try:
        yield
    finally:
        _settle_reported.reset(token)


def settle_reported_requested() -> bool:
    """Whether the current observation's captures may stop waiting on the window's own report."""
    return _settle_reported.get()
