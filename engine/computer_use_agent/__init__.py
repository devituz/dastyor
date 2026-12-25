# coding: utf-8
# Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
# Changed for Dastyor: only the connection to the driver is left here; the openJiuwen agent is not part of it.

"""The connection to the desktop driver, and the config that starts it."""

from .config import AgentConfig, McpConfig

__all__ = ["AgentConfig", "McpConfig"]
