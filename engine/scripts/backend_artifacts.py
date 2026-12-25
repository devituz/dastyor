# Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.

"""The names and hashes shared by the native build and the wheel. Changed for Dastyor: macOS only, no archives."""

import ast
import hashlib
import json
import platform
import sys
from pathlib import Path

FORMAT = 1
TARGETS = {
    "macos-arm64": ("darwin", "arm64", "macosx_14_0_arm64"),
    "macos-x86_64": ("darwin", "x86_64", "macosx_14_0_x86_64"),
}


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":")).encode("utf-8")


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def protocol_version(root):
    tree = ast.parse((Path(root) / "computer_use_engine/protocol/session.py").read_text(encoding="utf-8"))
    for node in tree.body:
        if isinstance(node, ast.Assign) and any(
            isinstance(target, ast.Name) and target.id == "NATIVE_PROTOCOL_VERSION" for target in node.targets
        ):
            return ast.literal_eval(node.value)
    raise ValueError("Native protocol version is missing.")


def host_target():
    machine = platform.machine().lower()
    arch = "arm64" if machine in ("arm64", "aarch64") else "x86_64" if machine in ("amd64", "x86_64") else machine
    for target, (system, architecture, _) in TARGETS.items():
        if system == sys.platform and arch == architecture:
            return target
    raise ValueError(f"Unsupported native build host: {sys.platform}/{machine}")
