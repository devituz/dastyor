"""Text that goes to the calling agent holds no user's name and no folder of theirs (local_paths.py)."""

import time
import unicodedata

import pytest

from dastyor_bridge.local_paths import without_paths, without_user_folders


def test_a_users_folder_becomes_home_whatever_its_spaces_and_slashes() -> None:
    nowhere = "/nobody"
    assert without_paths(r"in C:\Users\John Smith\.cache\x now", nowhere) == r"in ~\.cache\x now"
    assert without_paths("in C:/Users/john/x now", nowhere) == "in ~/x now"
    assert without_paths("in /home/john doe/.cache/x now", nowhere) == "in ~/.cache/x now"
    assert without_paths("(/Users/someone)", nowhere) == "(~)"
    assert without_paths(r"in D:\Data\me\x and E:\data\me\y", r"D:\Data\me") == r"in ~\x and …\y"
    assert without_paths("in /srv/me/x", "/srv/me") == "in ~/x"


def test_a_users_folder_with_a_comma_an_apostrophe_or_brackets_in_its_name_is_left_out_whole() -> None:
    nowhere = "/nobody"
    assert without_paths("/Users/o'brien/x/model.bin missing", nowhere) == "~/x/model.bin missing"
    assert without_paths("in /home/smith, john/.cache/x now", nowhere) == "in ~/.cache/x now"
    assert without_paths(r"in C:\Users\Ann (Work)\x\m.bin now", nowhere) == r"in ~\x\m.bin now"
    # With no slash after it, the name runs to a bracket, a semicolon or the line's end: the rest may go with it.
    assert without_paths("in /home/o'brien now", nowhere) == "in ~"
    assert without_paths("in /Users/a,b now", nowhere) == "in ~"
    assert without_paths("in /Users/Ann Smith now", nowhere) == "in ~"
    assert without_paths(r"in C:\Users\Ann Smith now", nowhere) == "in ~"
    assert without_paths("see /home/Mary Jo Lee.", nowhere) == "see ~."
    assert without_paths("(/Users/someone), then", nowhere) == "(~), then"


@pytest.mark.parametrize("said, left", [
    ("open file:///Users/alice/Documents/secret.txt now", "open file://~/Documents/secret.txt now"),
    ("open file:///home/alice/doc.txt now", "open file://~/doc.txt now"),
    ("cfg:/Users/alice/x", "cfg:~/x"),
    ("cc -I/home/alice/include x", "cc -I~/include x"),
    ("at ~/Users/alice/x", "at ~~/x"),
])
def test_a_users_folder_after_a_scheme_with_no_host_a_colon_or_a_flag_is_still_left_out(said, left) -> None:
    for home in ("/Users/alice", "/nobody"):
        assert without_paths(said, home) == left
        assert "alice" not in without_paths(said, home)


@pytest.mark.parametrize("said", [
    r"C:\Users\Ann Smith and C:\Users\Bob Lee", r"in C:\Users\Ann Smith now and D:\Users\Bob Lee\x",
    r"C:\Users\Ann Smith; C:\Users\Bob Lee\x", r"(C:\Users\Ann Smith\x) and (C:\Users\Bob Lee\y)",
    r"\\srv\Users\Bob Lee\x",
])
def test_a_second_users_folder_on_the_line_is_left_out_too(said) -> None:
    for left in (without_paths(said, "/nobody"), without_paths(said, r"C:\Users\Ann Smith")):
        assert "Bob" not in left and "Lee" not in left and "Ann" not in left and "Smith" not in left, (said, left)


@pytest.mark.parametrize("said", [
    r"\\Alice-PC\Users\Bob Lee", r"cannot open \\Alice-PC\Users\Bob Lee now", r"\\Alice-PC\Users\Bob",
    r"\\Alice-PC\Users\Bob Lee\notes.txt", r"\\Alice-PC/Users/Bob Lee", r"\\Alice-PC\Users\Bob Lee and \\Carol-PC\Users\Dan",
    # "Users" further in: an administrative share, a long UNC path, a share's own folder, an IP address for the host.
    r"\\Alice-PC\c$\Users\Bob Lee", r"\\?\UNC\Alice-PC\Users\Bob Lee", r"\\Alice-PC\share\sub\Users\Bob Lee",
    r"\\10.0.0.5\Users\Bob Lee", r"\\10.0.0.5\c$\Users\Bob Lee\notes.txt",
    # Then quotes or punctuation.
    r'open "\\Alice-PC\c$\Users\Bob Lee" now', r"(\\Alice-PC\c$\Users\Bob Lee).", r"at \\Alice-PC\c$\Users\Bob Lee, then",
    r"'\\Alice-PC\c$\Users\Bob Lee'",
])
def test_a_users_folder_on_a_unc_share_leaves_out_the_host_and_the_name(said) -> None:
    left = without_paths(said, "/nobody")
    for word in ("Alice", "Bob", "Lee", "Carol", "Dan"):
        assert word not in left, (said, left)


@pytest.mark.parametrize("said", [
    r"\\srv\Users\Ann Smith\OneDrive - Ann Smith\private.txt", r"\\srv\c$\Users\Ann Smith\Projects\ann smith\x.txt",
    r"\\srv\Users\Ann Smith\My Files\Ann Smith 2024\x.txt", r"C:\Users\Ann Smith\OneDrive - Ann Smith\x",
    r"open C:\Users\Ann Smith\OneDrive - Ann Smith\x.txt now", "/home/ann/ann-notes/x.txt",
    "/Users/Ann Smith/Ann Smith Docs/x.pdf", r"C:\Users\Ann Smith\x.txt and D:\Backup\Ann Smith\y.txt",
])
def test_a_users_name_again_further_along_the_path_or_line_is_left_out_too(said) -> None:
    for left in (without_paths(said, "/nobody"), without_paths(said, r"C:\Users\Ann Smith")):
        assert "ann" not in left.lower() and "smith" not in left.lower(), (said, left)


@pytest.mark.parametrize(("said", "kept"), [
    (r"/home/c/x; C:\Windows\System32\drivers\etc\hosts", "Windows"),
    (r"/home/d/x failed; also D:\ProgramData\secret dir\y.log", "ProgramData"),
])
def test_a_one_letter_user_name_leaves_a_drive_path_to_its_own_rule(said, kept) -> None:
    # The name "c" is not a drive letter: "C:\..." further on is still a path, and its folders go.
    left = without_paths(said, "/nobody")
    assert kept not in left and "~:" not in left, (said, left)


@pytest.mark.parametrize("said", [
    "file:///Users/Ann Smith/OneDrive - Ann Smith/x.txt", "smb://srv/home/Ann Smith/Ann Smith Docs/x",
    r"see https://h/x;C:\Users\Ann Smith\Ann Smith-secret\y", r"copy C:\Users\Ann Smith to D:\Backup\Ann Smith\2024",
])
def test_a_name_in_a_url_or_before_another_path_is_left_out_again_further_on(said) -> None:
    # Better too much left out than a name let through: every user folder's name counts, in a URL or not.
    left = without_paths(said, "/nobody")
    assert "ann" not in left.lower() and "smith" not in left.lower(), (said, left)


@pytest.mark.parametrize("said", [
    "see https://h/" * 7000 + "x /home/ann/y",
    r"\\a\b c" * 15000,
    r"C:\Users\a b c " * 7000,
    "/home/ann/x " * 9000,
    "https://h/Users/ann/" * 5000,
])
def test_a_long_text_is_scrubbed_in_well_under_a_second(said) -> None:
    assert len(said) >= 64_000
    began = time.monotonic()
    without_paths(said[:100_000], "/nobody")
    assert time.monotonic() - began < 1.0, said[:40]


def test_this_machines_home_name_again_further_along_is_left_out_too() -> None:
    left = without_paths(r"C:\Users\Ann Smith\OneDrive - Ann Smith\x.txt", r"C:\Users\Ann Smith")
    assert "Ann" not in left and "Smith" not in left, left
    assert "ann" not in without_paths("see /srv/ann-data/x, then /home/ann/y", "/home/ann")


@pytest.mark.parametrize("said", [
    r"cannot open \Users\Bob Lee\notes.txt", r"\Users\Bob Lee", r'open "\Users\Bob Lee" now', r"(\Users\Bob Lee)",
])
def test_a_users_folder_with_no_drive_leaves_out_the_name(said) -> None:
    left = without_paths(said, "/nobody")
    assert "Bob" not in left and "Lee" not in left, (said, left)


@pytest.mark.parametrize("said", [
    "see https://h/x,/home/alice/secret now", r"see https://h/x;C:\Users\alice\secret now",
    "see https://h/x(/home/alice/secret) now", "see https://h/x|/home/alice/s now",
    "open file://localhost/Users/alice/secret.txt", "open file://host/home/alice/secret.txt", "C://Users/alice/x",
    "see https://example.com/home/alice/page now", "a https://a/b /home/alice/c https://d/e /Users/alice/f",
])
def test_a_users_folder_next_to_or_inside_a_url_is_left_out_too(said) -> None:
    # A URL's own "/home/…" or "/Users/…" goes as well: the URL is harder to read, and no name gets through.
    for home in ("/Users/alice", "/nobody"):
        assert "alice" not in without_paths(said, home), said


def test_other_folders_keep_their_last_part_and_urls_stay() -> None:
    nowhere = "/nobody"
    assert without_paths("in /usr/lib/Dastyor/bridge/runtime/bin/python3 now", nowhere) == "in …/python3 now"
    assert without_paths(r"at C:\Program Files\Dastyor\bridge", nowhere) == r"at …\bridge"
    assert without_paths(r"on \\server\share\John\x.txt now", nowhere) == r"on …\x.txt now"
    assert without_paths("see https://example.com/a/b/guide.md", nowhere) == "see https://example.com/a/b/guide.md"
    assert without_paths("on darwin/arm64", nowhere) == "on darwin/arm64"
    assert without_paths("in ~/.cache/dastyor/x", nowhere) == "in ~/.cache/dastyor/x"


@pytest.mark.parametrize("said", [
    "/Users/สมชาย/x.txt ไฟล์ของสมชาย", "เอกสารของสมชายอยู่ที่ /home/สมชาย/เอกสาร/a.txt", r"C:\Users\วิชัย\เดสก์ท็อป\a.txt(วิชัย)",
    r"C:\Users\วิชัย\a.txt และ D:\สำรอง\รูปของวิชัย\b.jpg", "/Users/สมชาย/x ส่งให้สมชายชาญ",
])
def test_a_thai_name_is_left_out_again_with_no_space_around_it(said) -> None:
    # Thai is written without spaces between words: the name shows again inside a run of other characters.
    left = without_paths(said, "/nobody")
    assert "สมชาย" not in left and "วิชัย" not in left, (said, left)


@pytest.mark.parametrize(("said", "gone"), [
    ("/home/Ann Smith/x.txt, sent by AnnSmith", "annsmith"), (r"C:\Users\zhang.san\x and zhangsan@mail", "zhangsan"),
    (r"C:\Users\ann_smith\x; annsmith", "annsmith"), ("/Users/ann-marie/x then annmarie", "annmarie"),
])
def test_a_names_words_written_run_together_are_left_out_too(said, gone) -> None:
    left = without_paths(said, "/nobody")
    assert gone not in left.lower(), (said, left)


@pytest.mark.parametrize(("home", "said"), [
    ("/var/lib/ann", "/var/lib/ann/x; the owner is ann"), ("/data/staff/ann/", "see /data/staff/ann/x and ann again"),
    (r"D:\Profiles\ann", r"D:\Profiles\ann\x and ann"), (r"\\srv\profiles$\ann", r"\\srv\profiles$\ann\x for ann"),
    ("/var/lib/สมชาย", "/var/lib/สมชาย/x ของสมชาย"),
])
def test_this_machines_home_outside_the_usual_folders_leaves_its_name_out_too(home, said) -> None:
    left = without_paths(said, home)
    assert "ann" not in left.lower() and "สมชาย" not in left, (home, said, left)


@pytest.mark.parametrize("home", ["/", "C:\\", "", "/home/c"])
def test_a_home_with_no_name_or_a_drive_letter_for_one_leaves_drive_paths_to_their_rule(home) -> None:
    said = r"/srv/x and C:\Windows\System32\drivers\etc\hosts"
    left = without_paths(said, home)
    assert "Windows" not in left and "~:" not in left and "srv" not in left, (home, left)


@pytest.mark.parametrize("said", ["cd ~ann/projects now", "'~ann/x'", r"~ann\x here", "~สมชาย/เอกสาร", "(~ann/x)"])
def test_a_users_home_written_with_a_tilde_and_their_name_leaves_the_name_out_of_the_path(said) -> None:
    # The name is left out of the path only: "~half/full" and "~ms/frame" are written the same way, so a word
    # after "~" is never taken out all over the text.
    left = without_paths(said, "/nobody")
    assert "ann" not in left.lower() and "สมชาย" not in left, (said, left)


@pytest.mark.parametrize(("said", "kept"), [
    ("took ~half/full time; half done", "half done"), ("rate ~ms/frame, 12 ms", "12 ms"),
    (r"C:\Temp\~tmp\a.bin failed; tmp is full", "tmp is full"), ("/x/~cache/y; the cache is cold", "the cache is cold"),
])
def test_a_word_after_a_tilde_is_not_taken_out_elsewhere(said, kept) -> None:
    left = without_paths(said, "/nobody")
    assert kept in left, (said, left)


@pytest.mark.parametrize("said", [".~a" * 20000, "=~ab" * 20000, "~" + "a" * 60000, " ~a.b" * 12000])
def test_a_long_run_of_tildes_is_scrubbed_in_well_under_a_second(said) -> None:
    began = time.monotonic()
    without_paths(said, "/nobody")
    assert time.monotonic() - began < 1.0, said[:20]


@pytest.mark.parametrize(("home", "said"), [
    ("/var/lib/dastyor", "see https://example.com/dastyor/guide.md"), ("/srv/agent", "the agent and the model"),
    ("/root", "the root cause"), ("/data", "the app data"), (r"D:\agent", "the agent and the model"),
])
def test_a_home_outside_the_usual_folders_takes_no_word_unless_the_home_itself_is_in_the_text(home, said) -> None:
    assert without_paths(said, home) == said


def test_this_machines_home_is_taken_when_none_is_given(monkeypatch) -> None:
    monkeypatch.setenv("HOME", "/var/lib/ann")
    assert without_paths("/var/lib/ann/x; the owner is ann") == "~/x; the owner is ~"


@pytest.mark.parametrize(("said", "names"), [
    ("/Users/ann/x ไฟล์ของannครับ", ["ann"]), ("/home/ann.lee/x annleeครับ", ["annlee"]),
    (r"C:\Users\Ann Smith\x ส่งให้AnnSmithครับ", ["ann", "smith"]), ("/Users/ชายSan/x and ชายsan", ["ชายsan"]),
    ("/Users/ann/x and ＡＮＮ", ["ann", "ａｎｎ"]), ("/Users/Ａｎｎ/x and Ann", ["ann", "ａｎｎ"]), ("/Users/Jose\u0301/x and Jose\u0301", ["josé", "jose\u0301"]),
    ("/home/สมชาย/x ของสมชายครับ", ["สมชาย"]),
])
def test_a_name_glued_to_other_scripts_or_written_another_way_is_left_out(said, names) -> None:
    left = without_paths(said, "/nobody")
    folded = unicodedata.normalize("NFC", left).lower()
    assert not any(unicodedata.normalize("NFC", name) in folded for name in names), (said, left)


@pytest.mark.parametrize("said", ["about ~2 GB at ~/x", "~/.cache/x is ~5 MB", "use ~ for home, ~200/s"])
def test_a_tilde_before_a_number_or_alone_takes_no_name(said) -> None:
    left = without_paths(said, "/nobody")
    for word in ("GB", "MB", "home", "about", "use"):
        assert (word in left) == (word in said), (said, left)


@pytest.mark.parametrize(("said", "gone"), [
    (" ".join(f"/home/u{n:04d}x{chr(97 + n % 26)}/f ชาย{n % 50}สม" for n in range(3000)), "u0042x"),
    # Two characters of a script with no spaces, a different pair in each folder.
    (" ".join(f"/home/{chr(0x4E00 + n)}{chr(0x5000 + n)}/f ของ{chr(0x4E00 + n)}{chr(0x5000 + n)}ครับ" for n in range(4000)),
     chr(0x4E00 + 42) + chr(0x5000 + 42)),
])
def test_many_different_user_names_in_a_long_text_are_scrubbed_in_well_under_a_second(said, gone) -> None:
    said = said[:100_000]
    began = time.thread_time()  # this thread's own CPU: other work on the computer does not count
    left = without_paths(said, "/nobody")
    assert time.thread_time() - began < 1.0
    assert gone not in left


@pytest.mark.parametrize(("home", "said"), [
    ("/Users/ann/Library/Containers/com.x.app/Data", "no data for ann"), ("/Users/ann/Documents", "the owner is ann"),
    (r"C:\Users\ann\AppData\Roaming", "the owner is ann"), ("/home/ann/.local/share", "the owner is ann"),
])
def test_a_home_inside_a_users_folder_gives_that_users_name_not_its_last_folder(home, said) -> None:
    left = without_paths(said, home)
    assert "ann" not in left and left.startswith(said.split(" ann")[0].split()[0]), (home, left)
    assert "data" in without_paths("no data for ann", "/Users/ann/Library/Containers/com.x.app/Data")


@pytest.mark.parametrize(("home", "said", "kept"), [
    ("/data", "/database/x and data", "and data"), ("/root", "/rootfs/x; the root cause", "the root cause"),
    ("/data", "/srv/data/x and app data", "app data"),
])
def test_a_home_outside_the_usual_folders_counts_only_as_a_whole_path(home, said, kept) -> None:
    left = without_paths(said, home)
    assert kept in left, (home, said, left)


@pytest.mark.parametrize(("home", "said"), [
    ("D:/Profiles/ann", r"D:\Profiles\ann\x for ann"), (r"D:\Profiles\ann", "D:/Profiles/ann/x for ann"),
    ("/var/lib/Jos\u00e9", "/var/lib/Jose\u0301/x for Jose\u0301"), ("/var/lib/ann", "/var/lib/ann; ann"),
    ("/var/lib/ann", "file:///var/lib/ann/x for ann"), ("/var/lib/ann", "/private/var/lib/ann/y ann"),
    ("/var/lib/ann", "-L/var/lib/ann/lib ann"),
])
def test_a_home_outside_the_usual_folders_is_found_with_either_slash_and_composed(home, said) -> None:
    left = without_paths(said, home)
    folded = unicodedata.normalize("NFC", left).lower()
    assert "ann" not in folded and "josé" not in folded, (home, said, left)


@pytest.mark.parametrize("said", ["scp host:~ann/x.txt .", "cc -I~ann/include x.c", "./~ann/x", "a~ann/y"])
def test_a_tilde_home_glued_to_a_flag_a_host_or_a_folder_leaves_the_name_out_of_the_path(said) -> None:
    left = without_paths(said, "/nobody")
    assert "ann" not in left, (said, left)


@pytest.mark.parametrize("size", [400_000])
def test_many_user_names_sharing_a_start_stay_quick(size) -> None:
    # The alternation of names keeps its shared start ("user..."): a full-width copy of each name, added only when
    # the text has full-width letters, must not break that.
    said = " ".join(f"/home/user{chr(97 + n % 26)}{chr(97 + n // 26 % 26)}{chr(97 + n // 676 % 26)}q/f some words"
                    for n in range(30000))[:size]
    began = time.monotonic()
    left = without_user_folders(said)
    assert time.monotonic() - began < 5  # about 0.5 s on a CI runner; over 10 s when every name is tried at every word
    assert "useraaaq" not in left
