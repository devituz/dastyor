# coding: utf-8
# Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
# Changed for Dastyor: only the macOS build is left; the Windows and Linux ones and the command-line tools are gone.

"""Build the macOS driver and the app bundle it runs in, "Dastyor Helper"."""

import argparse
import json
import logging
import os
import shutil
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

from computer_use.paths import MACOS_PARENT_DRIVER, native_driver, repository_root
from computer_use.protocol.session import NATIVE_PROTOCOL_VERSION

from .console import report

_LOG = logging.getLogger(__name__)


def run(command, args, cwd=None, capture=False):
    result = subprocess.run([str(command), *map(str, args)], cwd=cwd, text=True, capture_output=capture)
    if result.returncode:
        raise RuntimeError(
            f"{Path(command).name} failed ({result.returncode})." + (f"\n{result.stderr}" if capture else "")
        )
    return result.stdout.strip() if capture else result


def build_mac_os(root=None, *, configuration="release", parent_process=False):
    if sys.platform != "darwin":
        raise RuntimeError("Only the macOS backend is implemented.")
    from .pointer import generate_pointer_assets

    root = Path(root) if root else repository_root()
    generate_pointer_assets(root=root)
    native = root / "os_adapter/macos"
    run("swift", ["build", "-c", configuration], native)
    binary = Path(run("swift", ["build", "-c", configuration, "--show-bin-path"], native, True)) / "computer-use-driver"
    if parent_process:
        executable = root / MACOS_PARENT_DRIVER
        executable.parent.mkdir(parents=True, exist_ok=True)
        # A rebuild must not replace the file under a running driver in place.
        with TemporaryDirectory(dir=executable.parent) as temporary:
            staged = Path(temporary) / executable.name
            shutil.copy2(binary, staged)
            staged.replace(executable)
    else:
        executable = _bundle_macos_driver(root, binary)
    report(executable)
    return executable


class MacOSSigningError(RuntimeError):
    """The configured identity could not sign the macOS driver."""


def _bundle_macos_driver(root, binary):
    import ctypes
    import errno

    from .macos_signing import sign_bundle

    native = root / "os_adapter/macos"
    bundle = native / ".build/Dastyor Helper.app"
    bundle.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=bundle.parent, prefix=".sign-") as temporary:
        staged = Path(temporary) / bundle.name
        _write_macos_bundle(staged, native, binary)
        try:
            sign_bundle(staged)
        except (ValueError, OSError, subprocess.CalledProcessError) as error:
            raise MacOSSigningError(f"Could not sign Dastyor Helper.app: {error}") from error
        # Launch Services also observes the bundle's timestamp on in-place upgrades.
        staged.touch()
        try:
            staged.rename(bundle)
        except OSError as error:
            if error.errno not in (errno.EEXIST, errno.ENOTEMPTY):
                raise
            # macOS renamex_np(RENAME_SWAP) keeps a complete, signed app visible to running clients.
            libc = ctypes.CDLL(None, use_errno=True)
            if libc.renamex_np(os.fsencode(staged), os.fsencode(bundle), 0x00000002):
                code = ctypes.get_errno()
                raise OSError(code, os.strerror(code), bundle) from error
    return bundle / "Contents/MacOS/computer-use-driver"


def _write_macos_bundle(bundle, native, binary):
    executable = bundle / "Contents/MacOS/computer-use-driver"
    executable.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(binary, executable)
    resources = bundle / "Contents/Resources"
    resources.mkdir(parents=True, exist_ok=True)
    shutil.copy2(native / "Resources/AppIcon.icns", resources)
    (bundle / "Contents/Info.plist").write_text(
        """<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>uz.delgo.dastyor.helper</string>
<key>CFBundleName</key><string>Dastyor Helper</string>
<key>CFBundleDisplayName</key><string>Dastyor Helper</string>
<key>CFBundleExecutable</key><string>computer-use-driver</string>
<key>CFBundleIconFile</key><string>AppIcon.icns</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundleShortVersionString</key><string>0.1.0</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
<key>LSUIElement</key><true/>
<key>NSScreenCaptureUsageDescription</key>
<string>Dastyor Helper uses screen recording to show windows and the desktop to your agent.</string>
</dict></plist>
""",
        encoding="utf-8",
    )


def bundle_wheel_backend(root: Path, output: Path, platform_tag: str) -> None:
    """Build this Mac's driver and record the exact installed payload."""
    from .backend_artifacts import FORMAT, TARGETS, canonical, host_target, sha256

    target = host_target()
    if TARGETS[target][2] != platform_tag:
        raise ValueError(f"Source backend does not match wheel platform {platform_tag}.")
    bundle = build_mac_os(root, configuration="release").parents[2]
    destination = output / bundle.relative_to(root)
    shutil.copytree(bundle, destination)
    paths = [path for path in destination.rglob("*") if path.is_file()]
    files = {
        path.relative_to(output).as_posix(): {
            "sha256": sha256(path.read_bytes()), "mode": 0o755 if path.stat().st_mode & 0o111 else 0o644,
        }
        for path in sorted(paths)
    }
    (output / "backend.json").write_bytes(canonical({
        "format": FORMAT, "target": target, "protocol": NATIVE_PROTOCOL_VERSION, "files": files,
    }))


def permission_state(status):
    """Whether everything is allowed, and the names of what is not."""
    missing = [name for name in ("accessibility", "screenCapture", "input") if status.get(name) is not True]
    return not missing, missing


def permissions(argv=None):
    """Print what macOS lets Dastyor Helper do, as one JSON line; --request also opens the guide where something lacks."""
    from computer_use.native.macos_app import open_permission_guide, read_permissions

    parser = argparse.ArgumentParser(prog="permissions")
    parser.add_argument("--request", action="store_true")
    args = parser.parse_args(argv)
    executable = Path(native_driver()["command"])
    if not executable.is_file():
        raise RuntimeError("Dastyor Helper is missing: reinstall Dastyor.")
    bundle = executable.parents[2]
    status = read_permissions(bundle, timeout=None)
    ready, missing = permission_state(status)
    if args.request and not ready:
        open_permission_guide(bundle, timeout=None)
    report(json.dumps(status, ensure_ascii=False, separators=(",", ":")))
    if not ready:
        _LOG.warning("Dastyor Helper lacks: %s", ", ".join(missing))
    return 0 if ready else 1


def permissions_cli():
    try:
        return permissions()
    except (RuntimeError, ValueError, OSError) as error:
        _LOG.error("%s", error)
        return 1


if __name__ == "__main__":
    source_dir, resource_dir, wheel_platform = sys.argv[1:]
    try:
        bundle_wheel_backend(Path(source_dir), Path(resource_dir), wheel_platform)
    except MacOSSigningError as error:
        _LOG.error("%s", error)
        sys.exit(os.EX_CONFIG)
