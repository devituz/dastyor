"""The bridge does not use the driver's library of saved app methods: it starts the driver with it off."""

import pytest

from dastyor_bridge import real_desktop

OFF = "COMPUTER_USE_EXPERIENCE_DISABLED"


def test_the_bridges_own_driver_connection_has_none_either(monkeypatch):
    pytest.importorskip("computer_use_agent")
    from computer_use_agent import connection

    launched = []
    monkeypatch.setenv(OFF, "0")
    monkeypatch.setattr(real_desktop.driver_patches, "require", lambda: None)
    monkeypatch.setattr(connection, "McpConnection", lambda config: launched.append(config) or object())
    real_desktop.ComputerUseDesktop()._connected()  # noqa: SLF001
    assert [config.env.get(OFF) for config in launched] == ["1"]


def test_the_guide_for_other_agents_does_not_offer_them():
    instructions = pytest.importorskip("computer_use_mcp.instructions")
    from dastyor_bridge.mcp_server import _sdk_guide

    assert instructions.EXPERIENCE_HINT in instructions.DESCRIPTION
    guide = _sdk_guide()
    assert "published methods" not in guide and "## API" in guide
