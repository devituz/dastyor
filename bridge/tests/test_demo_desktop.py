"""The demo desktop: every step says what it would have run, and nothing is clicked."""

import time

from dastyor_bridge.fake_agent import DemoDesktop


async def test_a_step_says_what_it_would_have_run():
    desktop = DemoDesktop()
    async with desktop.turn():
        result = await desktop.call("Click Export", "app.element(3).click()")
    assert result["isError"] is False
    assert result["content"] == [{"type": "text", "text": "Demo: nothing was clicked. Would have run:\napp.element(3).click()"}]
    await desktop.close()


async def test_each_step_takes_the_step_delay():
    started = time.monotonic()
    await DemoDesktop(step_delay=0.05).call("Look", "app.read()")
    assert time.monotonic() - started >= 0.045
