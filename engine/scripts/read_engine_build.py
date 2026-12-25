# Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.

"""Build the SDK read engine for the CPython 3.11 stable ABI.

Changed for Dastyor: a newer Rust (1.85.1 cannot load proc macros linked by the macOS 27 tools), nothing downloaded here.
"""

import json
import logging
import os
import platform
import re
import runpy
import shutil
import subprocess
import sys
import sysconfig
import tomllib
from dataclasses import dataclass
from html.parser import HTMLParser
from pathlib import Path
from tempfile import TemporaryDirectory

_LOG = logging.getLogger(__name__)

HOST_REQUIREMENT = (
    "The Rust SDK requires standard CPython 3.11–3.15 on macOS ARM64/x86_64, "
    "Windows x86_64 (MSVC), or glibc Linux ARM64/x86_64."
)
PYTHON_TAG = "cp311"
ABI_TAG = "abi3"
_TARGETS = {
    "macos-arm64": "aarch64-apple-darwin",
    "macos-x86_64": "x86_64-apple-darwin",
    "windows-x86_64": "x86_64-pc-windows-msvc",
    "linux-x86_64": "x86_64-unknown-linux-gnu",
    "linux-aarch64": "aarch64-unknown-linux-gnu",
}
NOTICE_FILENAME = "THIRD_PARTY_LICENSES.txt"


@dataclass(frozen=True)
class ReadEngineBuild:
    backend_target: str
    filename: str
    target: str
    wheel_tag: tuple[str, str, str]
    library: str


def build_for(backend_target, python_tag):
    """Resolve the exact extension and wheel names for a published build identity."""
    target = _TARGETS.get(backend_target)
    if target is None or python_tag != PYTHON_TAG:
        return None
    system, machine = backend_target.split("-", 1)
    if system == "macos":
        filename, library, platform_tag = "_ax_read.abi3.so", "lib_ax_read.dylib", f"macosx_14_0_{machine}"
    elif system == "windows":
        filename, library, platform_tag = "_ax_read.pyd", "_ax_read.dll", "win_amd64"
    else:
        filename, library, platform_tag = "_ax_read.abi3.so", "lib_ax_read.so", f"linux_{machine}"
    return ReadEngineBuild(
        backend_target,
        filename,
        target,
        (PYTHON_TAG, ABI_TAG, platform_tag),
        library,
    )


def host_build():
    """Select the stable ABI build on a supported CPython host."""
    if sys.implementation.name != "cpython" or not (3, 11) <= sys.version_info[:2] < (3, 16):
        return None
    if any(sysconfig.get_config_var(flag) for flag in ("Py_GIL_DISABLED", "Py_DEBUG")):
        return None
    system = {"darwin": "macos", "win32": "windows", "linux": "linux"}.get(sys.platform)
    machine = platform.machine().lower()
    machine = {"amd64": "x86_64", "aarch64": "arm64"}.get(machine, machine)
    if system == "linux":
        if not (sysconfig.get_config_var("SOABI") or "").endswith("-linux-gnu"):
            return None
        if machine == "arm64":
            machine = "aarch64"
    return build_for(f"{system}-{machine}", PYTHON_TAG)


def build_environment():
    """Describe the active build host and tools without dumping environment variables."""
    platform_tools = {
        "darwin": ("swift", "xcrun", "codesign"),
        "linux": ("cc",),
        "win32": ("cl.exe", "link.exe"),
    }
    tools = ("rustup", "rustc", "cargo", *platform_tools.get(sys.platform, ()))
    lines = [
        "Build environment:",
        f"  Host: {sys.platform} {platform.release()} ({platform.machine()})",
        f"  Python: {sys.implementation.name} {platform.python_version()} ({sys.executable})",
        f"  Python ABI: {sysconfig.get_config_var('SOABI') or sysconfig.get_config_var('EXT_SUFFIX')}",
        *(f"  {tool}: {shutil.which(tool) or 'not found'}" for tool in tools),
    ]
    if sys.platform == "win32":
        framework = Path(os.environ.get("WINDIR", r"C:\Windows")) / "Microsoft.NET/Framework64/v4.0.30319"
        compiler = framework / "csc.exe"
        lines.append(f"  csc.exe: {compiler if compiler.is_file() else 'not found'}")
    return "\n".join(lines)


def notice_path(extension):
    return Path(extension).parent / "_ax_read_licenses" / NOTICE_FILENAME


class _Text(HTMLParser):
    """The words of the copyright page that comes with Rust."""

    BLOCKS = ("p", "li", "h1", "h2", "h3", "h4", "pre", "div", "tr", "summary")

    def __init__(self):
        super().__init__()
        self.parts, self.hidden = [], 0

    def handle_starttag(self, tag, attrs):
        self.hidden += tag in ("style", "script")
        if tag in self.BLOCKS:
            self.parts.append("\n")

    def handle_endtag(self, tag):
        self.hidden -= tag in ("style", "script")

    def handle_data(self, data):
        if not self.hidden:
            self.parts.append(data)


def _standard_library_notice(page):
    reader = _Text()
    reader.feed(page.read_text(encoding="utf-8"))
    return re.sub(r"\n[ \t]*(?:\n[ \t]*)+", "\n\n", "".join(reader.parts))


def _read_engine_notice(crate, build, environment, toolchain, cargo):
    def run(*command):
        return subprocess.check_output(command, cwd=crate, env=environment, text=True, encoding="utf-8")

    def section(owner, filename, content):
        return f"{owner} — {filename}\n\n{content.strip()}\n"

    sysroot = Path(run(environment["RUSTC"], "--print", "sysroot").strip())
    rust_docs = sysroot / "share/doc/rust"
    sections = ["Third-party licenses for the accessibility read engine\n"]
    # Since 1.86 this one page names the standard library, every crate compiled into it and their licences.
    page = "COPYRIGHT-library.html"
    sections.append(section(f"Rust {toolchain}", page, _standard_library_notice(rust_docs / page)))
    unicode_notice = runpy.run_path(str(crate / "build_unicode.py"))["unicode_notice"]()
    sections.append(section("Unicode Character Database 14.0.0 and 18.0.0", "LICENSE", unicode_notice))
    metadata = json.loads(
        run(cargo, "metadata", "--locked", "--format-version", "1", "--filter-platform", build.target)
    )
    for package in sorted(metadata["packages"], key=lambda item: (item["name"], item["version"])):
        if package["id"] in metadata["workspace_members"]:
            continue
        directory = Path(package["manifest_path"]).parent
        owner = f"{package['name']} {package['version']} ({package['license'] or 'see license text'})"
        notices = {
            path
            for path in directory.iterdir()
            if path.is_file() and path.name.startswith(("LICENSE", "COPYING", "COPYRIGHT", "NOTICE"))
        }
        if package["license_file"]:
            notices.add(directory / package["license_file"])
        if not notices:
            raise ValueError(f"No upstream license file found for {owner}.")
        for path in sorted(notices):
            sections.append(section(owner, path.name, path.read_text(encoding="utf-8")))
    return "\n".join(sections)


def _rust_commands(crate, environment, toolchain):
    fallback = environment.get("RUSTC", "rustc"), "cargo"
    try:
        installed = subprocess.check_output([fallback[0], "--version"], env=environment, text=True)
    except (OSError, subprocess.CalledProcessError):
        installed = ""
    # The compiler that builds the app is the pinned one already: no second copy of the toolchain.
    if installed.startswith(f"rustc {toolchain} "):
        return fallback
    rustup = shutil.which("rustup")
    if rustup is None:
        return fallback
    try:
        sysroot = subprocess.check_output(
            [rustup, "run", "--install", toolchain, "rustc", "--print", "sysroot"],
            cwd=crate,
            env=environment,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
        )
    except (OSError, subprocess.CalledProcessError) as error:
        detail = (getattr(error, "stderr", None) or str(error)).strip()
        _LOG.warning("Could not select Rust %s with Rustup. Trying the configured compiler.\n%s", toolchain, detail)
        return fallback
    bin_directory = Path(sysroot.strip()) / "bin"
    suffix = ".exe" if sys.platform == "win32" else ""
    return str(bin_directory / f"rustc{suffix}"), str(bin_directory / f"cargo{suffix}")


def build_read_engine(root, output=None):
    build = host_build()
    if build is None:
        raise RuntimeError(HOST_REQUIREMENT)
    crate = Path(root) / "computer_use_engine/interaction/read/accessibility"
    output = crate / build.filename if output is None else Path(output)
    if output.name != build.filename:
        raise RuntimeError(f"The stable ABI extension must be named {build.filename}.")
    # Keep Windows linker outputs close to the checkout root to leave room
    # for Cargo's nesting.
    target_root = crate.resolve() / "target"
    if build.backend_target == "windows-x86_64":
        target_root = Path(root).resolve() / ".build/rust"
    target_dir = target_root / ABI_TAG
    with (crate / "rust-toolchain.toml").open("rb") as specification:
        toolchain = tomllib.load(specification)["toolchain"]["channel"]
    environment = {
        **os.environ,
        "PYO3_PYTHON": sys.executable,
    }
    if build.backend_target.startswith("macos-"):
        environment["MACOSX_DEPLOYMENT_TARGET"] = "14.0"
        environment["RUSTFLAGS"] = (
            "-C link-arg=-undefined -C link-arg=dynamic_lookup "
            "-C link-arg=-Wl,-install_name,@rpath/lib_ax_read.dylib"
        )
        environment.pop("CARGO_ENCODED_RUSTFLAGS", None)
    try:
        rustc, cargo = _rust_commands(crate, environment, toolchain)
        environment["RUSTC"] = rustc
        compiler = subprocess.check_output([rustc, "--version"], cwd=crate, env=environment, text=True)
    except FileNotFoundError as error:
        raise RuntimeError(f"Could not run the Rust {toolchain} toolchain. {error}") from error
    if not compiler.startswith(f"rustc {toolchain} "):
        raise RuntimeError(f"The read accelerator requires Rust {toolchain}, got {compiler.strip()}.")
    subprocess.run(
        [cargo, "build", "--release", "--locked", "--target", build.target, "--target-dir", str(target_dir)],
        cwd=crate,
        env=environment,
        check=True,
    )
    notice = _read_engine_notice(crate, build, environment, toolchain, cargo)
    output.parent.mkdir(parents=True, exist_ok=True)
    destination = notice_path(output)
    destination.parent.mkdir(exist_ok=True)
    with TemporaryDirectory(dir=output.parent, prefix=".read-engine-") as temporary:
        pending = Path(temporary) / output.name
        pending_notice = Path(temporary) / NOTICE_FILENAME
        shutil.copy2(target_dir / build.target / "release" / build.library, pending)
        pending_notice.write_text(notice, encoding="utf-8", newline="\n")
        pending_notice.replace(destination)
        pending.replace(output)
    # CPython tries its interpreter-specific suffix before abi3. Retire just
    # this host's legacy in-place build after publishing its replacement.
    if output == crate / build.filename:
        suffix = sysconfig.get_config_var("EXT_SUFFIX")
        if suffix and "_ax_read" + suffix != build.filename:
            legacy = crate / ("_ax_read" + suffix)
            if legacy.is_file():
                legacy.replace(target_dir / legacy.name)
    return output
