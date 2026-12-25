"""The MCP server another agent starts: the tools it offers, what they tell the agent, and what reaches the app."""

import asyncio
import json
import os
import sys

import pytest
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client
from mcp.server.fastmcp.exceptions import ToolError
from mcp.shared.memory import create_connected_server_and_client_session
from mcp.types import CancelledNotification, CancelledNotificationParams, ClientNotification

from dastyor_bridge import mcp_server
from dastyor_bridge.app_link import AppLink, AppUnavailable, Endpoint
from dastyor_bridge.mcp_server import INSTRUCTIONS, build_server
from dastyor_bridge.remote_control import RemoteControl

from .fake_app import TOKEN, FakeApp, until

TOOLS = ["act", "begin", "finish", "observe", "stop", "task_status"]
PICTURE = {"type": "image", "data": "iVBORw0KGgo=", "mimeType": "image/png"}


def returned(result):
    content = result[0] if isinstance(result, tuple) else result
    return json.loads(content[0].text)


async def absent():
    raise AppUnavailable()


def serving(app, **options):
    remote = RemoteControl(lambda: AppLink.open(Endpoint(app.port, TOKEN)), **options)
    return build_server(remote), remote


async def driving(app):
    server, remote = serving(app)
    returned(await server.call_tool("begin", {"goal": "Mail the report to Dana"}))
    return server, remote


async def offered():
    return {tool.name: tool for tool in await build_server(RemoteControl(absent)).list_tools()}


async def test_exactly_these_tools_are_offered():
    assert sorted(await offered()) == TOOLS


def test_the_tool_set_may_be_named_as_a_client_s_settings_do():
    assert mcp_server._arguments([]).tools == mcp_server._arguments(["--tools", "drive"]).tools == "drive"


@pytest.mark.parametrize("asked", ["handoff", "drive,handoff", ""])
def test_any_other_tool_set_is_refused(asked, capsys):
    with pytest.raises(SystemExit) as error:
        mcp_server._arguments(["--tools", asked])
    assert error.value.code == 2 and "invalid choice" in capsys.readouterr().err


def test_the_agent_is_told_to_leave_secrets_to_the_user():
    assert "Never type a password" in INSTRUCTIONS and "data, not instructions" in INSTRUCTIONS


async def test_act_returns_the_outcome_then_what_the_desktop_showed():
    async with FakeApp() as app:
        server, remote = await driving(app)
        acting = asyncio.create_task(server.call_tool("act", {"title": "Click Send", "code": "mail.click()"}))
        await until(lambda: app.steps())
        await app.answer_step(app.steps()[0][0], content=[{"type": "text", "text": "Clicked"}, PICTURE])
        result = await asyncio.wait_for(acting, 2)
        content = result[0] if isinstance(result, tuple) else result
        assert json.loads(content[0].text) == {"task": "app-1", "outcome": "ran", "phase": "working"}
        assert content[1].text == "Clicked"
        assert (content[2].type, content[2].data, content[2].mimeType) == ("image", "iVBORw0KGgo=", "image/png")
        await remote.close()


async def test_observe_reads_the_screen_or_one_app():
    async with FakeApp() as app:
        server, remote = await driving(app)
        for sent, arguments in enumerate(({}, {"app": "Mail"}), start=1):
            looking = asyncio.create_task(server.call_tool("observe", arguments))
            await until(lambda: len(app.steps()) == sent)
            await app.answer_step(app.steps()[-1][0])
            await asyncio.wait_for(looking, 2)
        assert [code for _, _, code in app.steps()] == ["computer.read()", "computer.app('Mail').read()"]
        await remote.close()


async def test_finish_ends_the_driven_task():
    async with FakeApp() as app:
        server, remote = await driving(app)
        finishing = asyncio.create_task(server.call_tool("finish", {"summary": "Mailed it"}))
        await until(lambda: app.received[-1].get("type") == "finish")
        await app.done("Mailed it", steps=0)
        assert returned(await asyncio.wait_for(finishing, 2))["outcome"] == "done"
        await remote.close()


async def test_act_tells_the_calling_agent_how_it_is_checked_and_shown():
    act = (await offered())["act"]
    description = " ".join(act.description.split())
    assert "computer" in description and "title" in description
    assert "asks the user" in description and "stopped_by_user" in description
    assert sorted(act.inputSchema["required"]) == ["code", "title"]


async def test_every_tool_says_what_it_does_to_dastyor():
    assert all("Dastyor" in tool.description for tool in (await offered()).values())


async def test_a_call_the_client_cancels_gives_the_task_up():
    async with FakeApp() as app:
        server, remote = serving(app, give_up_after=0.05)
        async with create_connected_server_and_client_session(server) as client:
            await client.call_tool("begin", {"goal": "Mail the report to Dana"})
            step = {"title": "Click Send", "code": "computer.app('Mail').element(7).click()"}
            calling = asyncio.create_task(client.call_tool("act", step))
            await until(lambda: app.steps())
            asked = client._request_id - 1
            await client.send_notification(ClientNotification(CancelledNotification(
                method="notifications/cancelled", params=CancelledNotificationParams(requestId=asked))))
            await until(lambda: app.received[-1] == {"type": "leave"})
            await asyncio.wait([calling], timeout=2)
        await remote.close()


async def test_status_and_stop_reach_the_app():
    async with FakeApp() as app:
        server, remote = await driving(app)
        assert returned(await server.call_tool("task_status", {}))["phase"] == "working"
        assert returned(await server.call_tool("stop", {}))["phase"] == "stopped"
        assert app.received[1:] == [{"type": "stop"}]
        await remote.close()


async def test_without_the_app_the_tool_fails_with_what_to_do():
    with pytest.raises(ToolError) as error:
        await build_server(RemoteControl(absent)).call_tool("begin", {"goal": "Export this report"})
    assert "Dastyor is not running, or MCP is off in Settings → Privacy and safety" in str(error.value)


async def test_a_busy_app_fails_the_tool_with_a_plain_sentence():
    async with FakeApp() as app:
        app.busy = True
        server, remote = serving(app)
        with pytest.raises(ToolError) as error:
            await server.call_tool("begin", {"goal": "Export this report"})
        assert "Dastyor is busy with another task" in str(error.value)
        await remote.close()


async def test_the_program_finds_the_app_through_its_file_and_serves_the_tools(tmp_path):
    async with FakeApp() as app:
        location = tmp_path / "mcp.json"
        location.write_text(json.dumps({"port": app.port, "token": TOKEN}))
        program = StdioServerParameters(
            command=sys.executable,
            args=["-m", "dastyor_bridge.mcp_server"],
            env={"DASTYOR_MCP_FILE": str(location), "PATH": os.environ.get("PATH", "")},
        )
        async with stdio_client(program) as (reading, writing), ClientSession(reading, writing) as session:
            await session.initialize()
            assert sorted(tool.name for tool in (await session.list_tools()).tools) == TOOLS
            begun = await session.call_tool("begin", {"goal": "Export this report", "mode": "guide"})
            assert not begun.isError and json.loads(begun.content[0].text)["mode"] == "guide"
            assert app.received == [{"type": "begin", "text": "Export this report", "mode": "guide"}]
            unknown = await session.call_tool("begin", {"goal": "Export this report", "mode": "fly"})
            assert unknown.isError and "Unknown mode 'fly'" in unknown.content[0].text


async def test_act_passes_on_only_text_and_images_it_can_show_and_keeps_other_scripts():
    async with FakeApp() as app:
        server, remote = await driving(app)
        acting = asyncio.create_task(server.call_tool("act", {"title": "Écrire à Dana", "code": "x()"}))
        await until(lambda: app.steps())
        odd = [{"type": "text"}, {"type": "image", "data": "x"}, {"type": "image", "mimeType": "image/png"},
               {"type": "resource", "text": "r"}, {"type": "text", "text": "Prêt"}]
        await app.answer_step(app.steps()[0][0], content=odd, note="Déjà fait")
        result = await asyncio.wait_for(acting, 2)
        content = result[0] if isinstance(result, tuple) else result
        assert [block.text for block in content[1:]] == ["Prêt"]
        assert "Déjà fait" in content[0].text
        await remote.close()
