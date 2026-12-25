import pytest

from dastyor_bridge import foreground
from dastyor_bridge.foreground import MacForeground, desktop_foreground


def test_off_a_mac_nothing_is_brought_back(monkeypatch):
    monkeypatch.setattr(foreground.sys, "platform", "linux")
    assert desktop_foreground() is None


def test_the_front_app_is_read_from_launch_services(monkeypatch):
    answers = {("front",): "ASN:0x0-0x1a01a:\n",
               ("info", "-only", "pid", "-only", "bundleid", "ASN:0x0-0x1a01a:"):
                   '"pid"=4242\n"CFBundleIdentifier"="com.apple.Notes"\n'}
    monkeypatch.setattr(foreground, "_lsappinfo", lambda *args: answers[args])
    assert MacForeground().front() == 4242


def test_dastyors_own_bar_in_front_is_not_an_app_to_type_into_or_bring_back(monkeypatch):
    answers = {("front",): "ASN:0x0-0x1b01b:\n",
               ("info", "-only", "pid", "-only", "bundleid", "ASN:0x0-0x1b01b:"):
                   f'"pid"=5151\n"CFBundleIdentifier"="{foreground.OWN_BUNDLE_ID}"\n'}
    monkeypatch.setattr(foreground, "_lsappinfo", lambda *args: answers[args])
    assert MacForeground().front() is None


@pytest.mark.parametrize("front", ["", "\n"])
def test_no_front_app_is_none(monkeypatch, front):
    monkeypatch.setattr(foreground, "_lsappinfo", lambda *args: front)
    assert MacForeground().front() is None


def test_an_app_whose_pid_cannot_be_read_is_none_as_before(monkeypatch):
    answers = {("front",): "ASN:0x0-0x1c01c:\n",
               ("info", "-only", "pid", "-only", "bundleid", "ASN:0x0-0x1c01c:"): '"CFBundleIdentifier"="x.y"\n'}
    monkeypatch.setattr(foreground, "_lsappinfo", lambda *args: answers[args])
    assert MacForeground().front() is None


@pytest.mark.skipif(foreground.sys.platform != "darwin", reason="Launch Services is macOS only")
def test_the_real_front_app_reads_the_same_as_the_three_call_way():
    asn = foreground._lsappinfo("front").strip()
    pid = foreground._value(foreground._PID.search(foreground._lsappinfo("info", "-only", "pid", asn)))
    bundle = foreground._value(foreground._BUNDLE_ID.search(foreground._lsappinfo("info", "-only", "bundleid", asn)))
    before = None if not pid or bundle == foreground.OWN_BUNDLE_ID else int(pid)
    assert MacForeground().front() == before


def test_an_app_is_brought_back_by_opening_its_bundle(monkeypatch):
    answers = {("find", "pid=4242"): "ASN:0x0-0x1a01a-\"Notes\":\n",
               ("info", "-only", "bundlepath", 'ASN:0x0-0x1a01a-"Notes":'): '"LSBundlePath"="/System/Applications/Notes.app"\n'}
    monkeypatch.setattr(foreground, "_lsappinfo", lambda *args: answers[args])
    opened = []

    def run(command, **kwargs):
        opened.append(command)
        return foreground.subprocess.CompletedProcess(command, 0)

    monkeypatch.setattr(foreground.subprocess, "run", run)
    assert MacForeground().bring_back(4242)
    assert opened == [["/usr/bin/open", "-a", "/System/Applications/Notes.app"]]


def test_an_app_that_has_quit_is_not_brought_back(monkeypatch):
    monkeypatch.setattr(foreground, "_lsappinfo", lambda *args: "")
    assert not MacForeground().bring_back(4242)


def test_the_name_of_an_app_is_read_from_launch_services(monkeypatch):
    answers = {("find", "pid=4242"): "ASN:0x0-0x1a01a:\n",
               ("info", "-only", "name", "ASN:0x0-0x1a01a:"): '"LSDisplayName"="Notes"\n'}
    monkeypatch.setattr(foreground, "_lsappinfo", lambda *args: answers[args])
    assert MacForeground().name(4242) == "Notes"


def test_an_app_that_has_quit_has_no_name(monkeypatch):
    monkeypatch.setattr(foreground, "_lsappinfo", lambda *args: "")
    assert MacForeground().name(4242) is None



# lsappinfo on macOS 27.0 (26A425) prints a record for -only queries, never "key"="value" lines.
def _record_27(name: str, asn: str, bundle_id: str, path: str, pid: int | None) -> str:
    quoted = lambda value: f'"{value}"' if value else "[ NULL ] "
    pid_line = f"    pid = {pid} " if pid is not None else " "
    return (f"{quoted(name)} {asn} (in front) \n    bundleID={quoted(bundle_id)}\n    bundle path={quoted(path)}\n"
            f"    executable path=[ NULL ] \n{pid_line}!cgsConnection !signalled type=[ NULL ]  flavor=[ NULL ]  "
            "Version=[ NULL ]  Arch=!!none \n")


@pytest.mark.parametrize(("pid", "bundle_id"), [(64569, "com.apple.calculator"), (49021, "com.apple.systempreferences")])
def test_the_front_app_is_read_from_the_macos_27_record(monkeypatch, pid, bundle_id):
    answers = {("front",): "ASN:0x0-0xcbecbe:\n",
               ("info", "-only", "pid", "-only", "bundleid", "ASN:0x0-0xcbecbe:"):
                   _record_27("", "ASN:0x0-0xcbecbe:", bundle_id, "", pid)}
    monkeypatch.setattr(foreground, "_lsappinfo", lambda *args: answers[args])
    assert MacForeground().front() == pid


def test_dastyors_own_bar_in_front_is_skipped_in_the_macos_27_record(monkeypatch):
    answers = {("front",): "ASN:0x0-0x1b01b:\n",
               ("info", "-only", "pid", "-only", "bundleid", "ASN:0x0-0x1b01b:"):
                   _record_27("", "ASN:0x0-0x1b01b:", foreground.OWN_BUNDLE_ID, "", 5151)}
    monkeypatch.setattr(foreground, "_lsappinfo", lambda *args: answers[args])
    assert MacForeground().front() is None


def test_a_macos_27_record_without_a_pid_is_none(monkeypatch):
    answers = {("front",): "ASN:0x0-0xb96b96:\n",
               ("info", "-only", "pid", "-only", "bundleid", "ASN:0x0-0xb96b96:"):
                   _record_27("", "ASN:0x0-0xb96b96:", "", "", None)}
    monkeypatch.setattr(foreground, "_lsappinfo", lambda *args: answers[args])
    assert MacForeground().front() is None


@pytest.mark.parametrize(("name", "path"), [("Calculator", "/System/Applications/Calculator.app"),
                                            ("System Settings", "/System/Applications/System Settings.app")])
def test_name_and_bundle_path_are_read_from_the_macos_27_record(monkeypatch, name, path):
    asn = f'ASN:0x0-0xcbecbe-"{name}":'
    answers = {("find", "pid=64569"): asn + "\n",
               ("info", "-only", "name", asn): _record_27(name, "ASN:0x0-0xcbecbe:", "", "", None),
               ("info", "-only", "bundlepath", asn): _record_27("", "ASN:0x0-0xcbecbe:", "", path, None)}
    monkeypatch.setattr(foreground, "_lsappinfo", lambda *args: answers[args])
    opened = []
    monkeypatch.setattr(foreground.subprocess, "run",
                        lambda command, **kwargs: opened.append((command, kwargs["capture_output"]))
                        or foreground.subprocess.CompletedProcess(command, 0))
    assert MacForeground().name(64569) == name
    assert MacForeground().bring_back(64569) is True
    assert opened == [(["/usr/bin/open", "-a", path], True)]  # open's output never reaches the bridge's stdout


@pytest.mark.skipif(foreground.sys.platform != "darwin", reason="Launch Services is macOS only")
def test_the_real_front_app_is_read_on_this_mac():
    if not foreground._lsappinfo("front").strip(" \n") or foreground.OWN_BUNDLE_ID in foreground._lsappinfo("info", "front"):
        pytest.skip("no other app is in front now")
    assert MacForeground().front() is not None
