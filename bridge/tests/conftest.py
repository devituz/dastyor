"""What every test starts with: no imports left from an earlier one, and a driver taken as patched."""

import pytest


@pytest.fixture(autouse=True)
def _no_earlier_imports():
    """code_check.KNOWN holds what earlier calls imported, process-wide: each test starts with none."""
    from dastyor_bridge import code_check

    code_check.KNOWN.clear()
    yield
    code_check.KNOWN.clear()


@pytest.fixture(autouse=True)
def _driver_patched(monkeypatch, request):
    """The tests stand in for the driver (or run an unpatched one): the check for its patches is
    test_driver_patches.py's to test."""
    if request.node.get_closest_marker("driver_patches") is None:
        monkeypatch.setattr("dastyor_bridge.driver_patches.usable", lambda: True)
