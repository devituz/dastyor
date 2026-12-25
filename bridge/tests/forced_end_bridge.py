"""The real bridge (``python -m dastyor_bridge --fake``) on a desktop that notes every step it is given.

Each step is appended to the file named by ``FORCED_END_CALLS`` as ``input <time.time()>``, flushed at once, so a test
can tell whether any came after the app was gone. No screen, no key.
"""

import os
import sys
import time

from dastyor_bridge import __main__ as bridge
from dastyor_bridge.fake_agent import DemoDesktop


class Noting(DemoDesktop):
    async def call(self, title, code):
        with open(os.environ["FORCED_END_CALLS"], "a", encoding="utf-8") as calls:
            calls.write(f"input {time.time()}\n")
        return await super().call(title, code)


if __name__ == "__main__":
    bridge.DemoDesktop = Noting
    sys.exit(bridge.main(["--fake", "--step-delay", "0"]))
