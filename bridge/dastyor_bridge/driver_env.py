"""The names of the driver's tools, and what the bridge adds to the environment the driver starts in."""

import dataclasses

GATED_TOOL = "computer_use"
RESET_TOOL = "computer_use_reset"  # the driver's own tool: kills the worker running code
NOT_INSTALLED = "The part that sees and uses the screen is not installed. Install Dastyor again."


def with_driver_env(config, extra: dict[str, str]):
    """``config`` (the driver's ``AgentConfig``) with ``extra`` in its launch environment."""
    if not extra:
        return config
    mcp = config.mcp_config()
    return dataclasses.replace(config, mcp=dataclasses.replace(mcp, env={**mcp.env, **extra}))
