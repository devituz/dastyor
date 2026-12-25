"""Exits non-zero unless this Python can carry out a task and run the MCP server (dastyor_bridge.doctor).

Run it with PYTHONPATH set to the bridge folder being checked.
"""

import importlib
import sys
from importlib.metadata import distributions

from dastyor_bridge.doctor import runtime_problem

if problem := runtime_problem(importlib.import_module):
    sys.exit(problem)
names = sorted({dist.name for dist in distributions(path=[path for path in sys.path if "site-packages" in path])})
print(f"The runtime is ready: {sys.prefix}\n{len(names)} packages: {', '.join(names)}")
