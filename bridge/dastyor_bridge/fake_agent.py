"""The demo desktop: it takes steps and clicks nothing."""

import asyncio
from contextlib import AbstractAsyncContextManager, nullcontext
from typing import Any, Mapping


class DemoDesktop:
    """A desktop that clicks nothing: each step takes a moment and says what it would have run."""

    def __init__(self, step_delay: float = 0.0):
        self._step_delay = step_delay

    def turn(self) -> AbstractAsyncContextManager[Any]:
        return nullcontext()

    async def call(self, title: str, code: str) -> Mapping[str, Any]:
        await asyncio.sleep(self._step_delay)
        return {"content": [{"type": "text", "text": f"Demo: nothing was clicked. Would have run:\n{code}"}], "isError": False}

    async def close(self) -> None:
        """Nothing to let go of."""
