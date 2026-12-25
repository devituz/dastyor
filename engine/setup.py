# Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.

"""Build one distribution from explicitly separated SDK and tool sources.

Changed for Dastyor: a macOS wheel only, always built from the source beside this file (no prepared archives).
"""

import hashlib
import json
import logging
import os
import platform
import runpy
import shutil
import subprocess
import sys
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any
from zipfile import BadZipFile

from setuptools import Extension, find_packages, setup
from setuptools.command.build_ext import build_ext
from setuptools.command.build_py import build_py

try:
    from setuptools.command.bdist_wheel import bdist_wheel
except ModuleNotFoundError:
    from wheel.bdist_wheel import bdist_wheel

ROOT = Path(__file__).resolve().parent
_LOG = logging.getLogger(__name__)
BACKENDS = runpy.run_path(str(ROOT / "scripts/backend_artifacts.py"))
READ_ENGINE = runpy.run_path(str(ROOT / "scripts/read_engine_build.py"))
READ_ENGINE_MODULE = "computer_use.interaction.read.accessibility._ax_read"


@contextmanager
def report_build_failure(component):
    try:
        yield
    except (OSError, RuntimeError, ValueError, KeyError, TypeError, BadZipFile, subprocess.CalledProcessError) as error:
        _LOG.error("Failed to build the Computer Use %s: %s\n%s", component, error, READ_ENGINE["build_environment"]())
        raise


with report_build_failure("wheel configuration"):
    ENGINE_BUILD = READ_ENGINE["host_build"]()
    ENGINE_TAG = ENGINE_BUILD.wheel_tag if ENGINE_BUILD else None
    ENGINE_FILENAME = ENGINE_BUILD.filename if ENGINE_BUILD else None

# Public imports retain stable, unambiguous package names while the checkout
# groups code by responsibility. Never scan the repository or native sources as
# one Python namespace.
PACKAGE_ROOTS = {
    "computer_use": "computer_use_engine",
    "computer_use_agent": "computer_use_agent",
    "computer_use_mcp": "interface_adapter/mcp",
    "computer_use_native_tools": "scripts",
}


def discover_packages():
    packages = []
    for package, directory in PACKAGE_ROOTS.items():
        packages.append(package)

        def _iter_child(_source_items: Iterator[Any], package_name: Any) -> Iterator[Any]:
            for child in _source_items:
                yield f"{package_name}.{child}"

        packages.extend(
            _iter_child(
                iter(
                    find_packages(
                        where=str(ROOT / directory),
                        exclude=("backends", "backends.*", "_resources", "_resources.*"),
                    )
                ),
                package,
            )
        )
    return sorted(packages)


DIRECTORIES = (
    "os_adapter/macos/Sources",
    "os_adapter/assets/agent-pointer",
)
FILES = (
    "os_adapter/macos/Package.swift",
    "os_adapter/macos/Resources/AppIcon.icns",
)

RESOURCE_SUFFIXES = {".swift", ".m", ".h", ".cs", ".py", ".svg", ".json", ".md", ".html", ".css", ".js", ".mjs"}


def native_platform():
    machine = platform.machine().lower()
    if sys.platform == "darwin" and machine in {"arm64", "x86_64"}:
        if tuple(map(int, platform.mac_ver()[0].split(".")[:2])) >= (14, 0):
            return f"macosx_14_0_{machine}"
    return None


def publish_source_backend(staging: Path, output: Path, platform_tag: str) -> dict[str, str]:
    """Validate the staged files and publish the native build directory."""
    metadata = staging / "backend.json"
    contents = metadata.read_bytes()
    backend = json.loads(contents)
    target, files = backend["target"], backend["files"]
    if (
        backend["format"] != BACKENDS["FORMAT"]
        or backend["protocol"] != BACKENDS["protocol_version"](ROOT)
        or BACKENDS["TARGETS"][target][2] != platform_tag
    ):
        raise ValueError("Invalid source backend manifest.")
    if not isinstance(files, dict) or not files:
        raise ValueError("Invalid source backend manifest.")

    build_path = Path("os_adapter", target.split("-", 1)[0], ".build")
    payload = staging / build_path
    manifest = {}
    for path in payload.rglob("*"):
        if path.is_symlink():
            raise ValueError("Source backend payload contains a symlink.")
        if path.is_file():
            manifest[path.relative_to(staging).as_posix()] = hashlib.sha256(path.read_bytes()).hexdigest()
    if manifest != {name: details["sha256"] for name, details in files.items()}:
        raise ValueError("Source backend payload does not match its manifest.")
    if any(details["mode"] not in (0o644, 0o755) for details in files.values()):
        raise ValueError("Invalid source backend file mode.")

    manifest[metadata.name] = hashlib.sha256(contents).hexdigest()
    destination = output / build_path
    destination.parent.mkdir(parents=True, exist_ok=True)
    metadata.replace(output / metadata.name)
    # Publish the driver in one move, after every other fallible step.
    payload.replace(destination)
    return manifest


def install_source_backend(build_lib: Path, output: Path, platform_tag: str | None) -> dict[str, str]:
    """Build and stage the required platform driver."""
    with report_build_failure("platform driver"):
        if platform_tag is None:
            raise RuntimeError("The platform driver cannot be built on this operating system or architecture.")
        with TemporaryDirectory(prefix="native-", dir=build_lib.parent, ignore_cleanup_errors=True) as temporary:
            staging = Path(temporary)
            subprocess.run(
                [sys.executable, "-m", "computer_use_native_tools.native", str(ROOT), str(staging), platform_tag],
                cwd=build_lib,
                check=True,
            )
            return publish_source_backend(staging, output, platform_tag)


class BuildWithResources(build_py):
    def run(self):
        if self.editable_mode:
            # Editable installs import the checkout, whose driver is prepared by computer-use-build.
            return
        # The build tree belongs to this distribution. Clear it as a whole so
        # retired top-level hosts cannot leak into a wheel after a relocation.
        output_root = Path(self.build_lib)
        resolved = output_root.resolve()
        names = {name.split(".", 1)[0] for name in self.packages or ()}
        sources = [Path(self.get_package_dir(name)).resolve() for name in names]
        if output_root.is_symlink() or any(
            resolved.is_relative_to(source) or source.is_relative_to(resolved) for source in sources
        ):
            raise RuntimeError("Build output must not overwrite a source package or a symlink.")
        if output_root.exists():
            shutil.rmtree(output_root)
        super().run()
        output = resolved / "computer_use" / "_resources"
        output.mkdir(parents=True, exist_ok=True)
        manifest = self.copy_source_resources(output)
        manifest.update(install_source_backend(resolved, output, native_platform()))
        (output / "manifest.json").write_text(
            json.dumps(manifest, sort_keys=True, separators=(",", ":")), encoding="utf-8"
        )

    @staticmethod
    def copy_source_resources(output):
        resources = [ROOT / name for name in FILES]
        for directory in DIRECTORIES:
            base = ROOT / directory

            def _iter_path(_source_items: Iterator[Any], resource_root: Any) -> Iterator[Any]:
                for path in _source_items:
                    if (
                        path.is_file()
                        and not any(
                            part.startswith(".") or part == "__pycache__"
                            for part in path.relative_to(resource_root).parts
                        )
                        and path.suffix in RESOURCE_SUFFIXES
                    ):
                        yield path

            resources.extend(_iter_path(iter(base.rglob("*")), base))
        manifest = {}
        for resource in sorted(set(resources)):
            relative = resource.relative_to(ROOT)
            target = output / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(resource, target)
            manifest[relative.as_posix()] = hashlib.sha256(resource.read_bytes()).hexdigest()
        return manifest


class BuildReadEngine(build_ext):
    def run(self):
        # Editable installs link to the source tree. computer-use-build writes the Rust extension there.
        if not self.editable_mode:
            super().run()

    def get_outputs(self):
        return [] if self.editable_mode else super().get_outputs()

    def get_output_mapping(self):
        return {} if self.editable_mode else super().get_output_mapping()

    def get_ext_filename(self, ext_name):
        filename = Path(super().get_ext_filename(ext_name))
        return str(filename.with_name(ENGINE_FILENAME) if ENGINE_FILENAME else filename)

    def build_extension(self, extension):
        output = Path(self.get_ext_fullpath(extension.name))
        with report_build_failure("Rust accessibility engine"):
            READ_ENGINE["build_read_engine"](ROOT, output)


class BackendWheel(bdist_wheel):
    def finalize_options(self):
        with report_build_failure("wheel"):
            if ENGINE_TAG is None:
                raise RuntimeError(READ_ENGINE["HOST_REQUIREMENT"])
            platform_tag = ENGINE_TAG[2]
            if self.plat_name not in (None, platform_tag):
                raise ValueError(f"The native build requires wheel platform {platform_tag}.")
            self.ensure_string("plat_name", platform_tag)
            super().finalize_options()

    def get_tag(self):
        return ENGINE_TAG


setup(
    packages=discover_packages(),
    package_dir=PACKAGE_ROOTS,
    ext_modules=[Extension(READ_ENGINE_MODULE, sources=[], optional=False)],
    cmdclass={
        "build_py": BuildWithResources,
        "bdist_wheel": BackendWheel,
        "build_ext": BuildReadEngine,
    },
)
