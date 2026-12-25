"""Deletes the parts of the app's Python that nothing in Dastyor reads: pip, test suites, headers, Tcl/Tk and the like.

Usage: <the runtime's own python> -B -s scripts/prune_runtime.py <runtime root>
"""

import re
import shutil
import sys
from pathlib import Path

STDLIB = ("tkinter", "idlelib", "turtledemo", "lib2to3", "pydoc_data", "ensurepip", "venv", "test")
# Under lib/, beside python3.12: Tcl/Tk and the build files.
LIB = ("tcl*", "tk*", "itcl*", "thread*", "tdbc*", "libtcl*", "libtk*", "libpython*", "pkgconfig")
SOURCES = (".pyi", ".c", ".h", ".pxd", ".pyx", ".cpp", ".hpp")
TEST_FOLDERS = ("tests", "test")
# "Dastyor Helper.app" and the files its signature and the engine's list cover: nothing under it is touched.
KEPT = ("computer_use", "_resources")


def unused(root: Path) -> list[Path]:
    lib, stdlib = root / "lib", root / "lib/python3.12"
    site = stdlib / "site-packages"
    found = [stdlib / name for name in STDLIB]
    found += [path for pattern in LIB for path in lib.glob(pattern)]
    found += [*stdlib.glob("config-*"), *(stdlib / "lib-dynload").glob("_tkinter.*"), *site.glob("pip"), *site.glob("pip-*")]
    found += [root / "include", root / "share"]
    found += [path for path in (root / "bin").iterdir() if not path.name.startswith("python")]
    kept = site.joinpath(*KEPT)
    for path in site.rglob("*"):
        if path.is_relative_to(kept):
            continue
        if path.suffix in SOURCES if path.is_file() else path.name in TEST_FOLDERS:
            found.append(path)
    return [path for path in found if path.is_symlink() or path.exists()]


def forget_build_folders(root: Path) -> None:
    """Takes out where on this Mac the runtime was built: Python's build settings and pip's note of the wheel."""
    stdlib = root / "lib/python3.12"
    for path in stdlib.glob("_sysconfigdata_*.py"):
        text = path.read_text(encoding="utf-8")
        path.write_text(re.sub(r"/Users/[^/'\"\s]+(?:/[^/'\"\s:]+)*?/(?=cpython-3\.12)", "/", text), encoding="utf-8")
    for path in stdlib.glob("site-packages/*.dist-info/direct_url.json"):
        record = path.with_name("RECORD")
        record.write_text("".join(line for line in record.read_text(encoding="utf-8").splitlines(True)
                                  if "/direct_url.json," not in line), encoding="utf-8")
        path.unlink()


def main() -> None:
    root = Path(sys.argv[1]).resolve() if len(sys.argv) == 2 else None
    if root is None or root != Path(sys.prefix).resolve() or sys.prefix != sys.base_prefix:
        sys.exit("Usage: <the runtime's own python> -B -s scripts/prune_runtime.py <runtime root>")
    helper = root.joinpath("lib/python3.12/site-packages", *KEPT)
    before = sorted(path for path in helper.rglob("*"))
    if not before:
        sys.exit(f"The helper is missing: {helper}")
    found = unused(root)
    for path in found:
        if path.is_symlink() or path.is_file():
            path.unlink(missing_ok=True)
        elif path.exists():
            shutil.rmtree(path)
    forget_build_folders(root)
    if sorted(path for path in helper.rglob("*")) != before:
        sys.exit("The prune changed the helper.")
    print(f"Pruned {len(found)} files and folders from {root}")


if __name__ == "__main__":
    main()
