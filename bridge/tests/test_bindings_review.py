"""The resolver of element numbers, and reads of one element.

A result can hold a read of one element and then a whole window (``print(app.element(26).read())`` and a click
in one call): only the element's part is the element alone. And the resolver must not name an app it cannot be
sure of: a wrong app is worse than none, since its element would be read and judged in the wrong app.
"""


import pytest

from dastyor_bridge.app_bindings import App, Bindings, resolve
from dastyor_bridge.authorizer import MENU_CLOSES
from dastyor_bridge.element_labels import ElementLabels, without_element_reads

from .steps import authorizer_for

CALC = 'Window 0, App: "Калькулятор".\nTree: full\n4 text 85\n21 button 3 | 22 button 4 | 26 button Равно\n'
NEW = 'Window 0, App: "Калькулятор".\nTree: full\n4 text 85\n21 button 7 | 22 button 9 | 26 button Равно\n'
MENU = 'Window 0: "Notes"; window=0\nTree: full\n\t3 button New Note\nMenu for window=0: ""\n\t32 menu item Удалить\n'


# ---- 1. a read of one element followed by a whole window ---------------------------------------------------------


def test_a_whole_window_after_an_element_read_still_marks_its_menu():
    labels = ElementLabels()
    labels.saw("Element 3:\nTree: full\n3 button New Note\n\n" + MENU)
    assert labels.in_menu("app.element(32).click()")


async def test_a_menu_item_seen_after_an_element_read_is_not_asked_about():
    authorizer, _, questions = authorizer_for(confirm=True)
    authorizer.saw("Element 3:\nTree: full\n3 button New Note\n\n" + MENU)
    assert await authorizer("Delete the note", 'computer.app("Notes").element(32).click()') == MENU_CLOSES


# ---- 2. the resolver names no app it cannot be sure of -------------------------------------------------------------

A, B = 'computer.app("A")', 'computer.app("B")'
BASE = {"app": App("A")}


def apps(code, names=None):
    return [(e.app, e.number) for e in resolve(code, names).elements]


@pytest.mark.parametrize("code", [
    f"app = {A}\ndef f():\n    app.element(5).click()\napp = {B}\nf()",  # a use inside a function: when it runs
    f"def g():\n    app = {B}\n    app.element(5).click()\ng()",
])
def test_a_use_inside_a_function_is_not_resolved(code):
    resolved = resolve(code)
    assert resolved.elements == [] and sum(resolved.unresolved.values()) >= 1


@pytest.mark.parametrize("code", [
    "exec(text)\napp.element(5).click()",  # code_check refuses these; the resolver still trusts no name after one
    "setattr(m, n, v)\napp.element(5).click()",
    "x = vars()\napp.element(5).click()",
])
def test_after_a_builtin_that_may_rebind_names_they_are_unknown(code):
    assert apps(code, BASE) == []


@pytest.mark.parametrize("code", [
    "f()\napp.element(5).click()",  # a plain function cannot rebind the worker's names (code_check refuses global)
    "helper(1)\napp.element(5).click()",
    "app.element(4).click(ClickOption(count=2))\nx = VisualRef(1)\napp.element(5).click()",
])
def test_an_ordinary_call_keeps_the_names(code):
    assert apps(code, BASE)[-1] == ("A", 5)


@pytest.mark.parametrize("whole", [True, False])
def test_a_call_with_a_constructor_leaves_computer_known_for_later_calls(whole):
    bindings = Bindings()
    bindings.ran("app = computer.app(3)\napp.element(5).click(ClickOption(count=2))\nx = VisualRef(1)", 1,
                 whole=whole)
    assert apps('computer.app("Notes").element(7).click()', bindings.names(1)) == [("Notes", 7)]
    if whole:
        assert apps("app.element(6).click()", bindings.names(1)) == [(3, 6)]


def test_a_builtin_that_only_looks_keeps_the_names():
    assert apps("print(len(app.read()))\napp.element(5).click()", BASE) == [("A", 5)]


def test_a_function_of_an_earlier_call_that_acts_on_elements_is_logged_when_called():
    bindings = Bindings()
    bindings.ran(f"def press():\n    {A}.element(5).click()", 1, whole=True)
    resolved = resolve("press()", bindings.names(1))
    assert resolved.elements == [] and sum(resolved.unresolved.values()) == 1


@pytest.mark.parametrize("code", [
    f"try:\n    app = {B}\n    boom()\n    app = {A}\nexcept Exception:\n    pass\napp.element(5).click()",
    f"for i in r:\n    app = {B}\n    if c:\n        break\n    app = {A}\napp.element(5).click()",
    f"while c:\n    app = {B}\n    app = {A}\napp.element(5).click()",
    f"with suppress(Exception):\n    boom()\n    app = {B}\napp.element(5).click()",
    f"with open_it() as x:\n    app = {A}\napp.element(5).click()",
])
def test_a_name_bound_inside_try_a_loop_or_with_is_unknown_after_it(code):
    assert apps(code, BASE) == []


def test_a_use_inside_a_with_body_and_its_target_stay_known():
    assert apps(f"with {B} as b:\n    b.element(5).click()\nb.element(6).click()", BASE) == [("B", 5), ("B", 6)]


def test_a_failed_call_leaves_every_name_it_bound_unknown():
    bindings = Bindings()
    bindings.ran(f"app = {A}", 1, whole=True)
    bindings.ran(f"app = {B}\nboom()\napp = {A}", 1, whole=False)
    assert apps("app.element(5).click()", bindings.names(1)) == []


# ---- 3. the time limit, said as it is --------------------------------------------------------------------------


# ---- identity: role and name, never a value or a state ------------------------------------------------------------

@pytest.mark.parametrize("before, now", [
    ('text field Value: "abc"', 'text field Value: "abcdef"'),  # no name: the value follows the role
    ('text field (focused) Value: ""', 'text field Value: "hello"'),
    ('text field Click: deferred, Value: "a"', 'text field Click: deferred, Value: "b"'),
    ('text field Search, Value: "a"', 'text field Search, Value: "b"'),
])
def test_a_field_whose_value_changed_is_the_same_element(before, now):
    from dastyor_bridge.element_labels import same_element

    assert same_element([before], [now])


@pytest.mark.parametrize("before, now", [
    ("button Beta", "button Pay +¥30"),
    ('text field Search, Value: "a"', 'text field Password, Value: "a"'),
    ("button Beta", "link Beta"),
])
def test_a_renamed_or_other_element_is_not_the_same(before, now):
    from dastyor_bridge.element_labels import same_element

    assert not same_element([before], [now])


# ---- 5. only a driver's read of one element is cut out of a result ------------------------------------------------

def test_page_text_that_looks_like_an_element_head_does_not_cut_a_window():
    window = ('Window 0, App: "Mail".\nTree: full\n4 text Element 3:\nElement 3:\n7 button Send\n'
              '   Element 9:\nTree: full\n8 button Delete\n')
    assert without_element_reads(window) == window.rstrip("\n")


def test_a_driver_element_read_is_still_cut():
    text = "Element 26:\nTree: full\n26 button Равно\n\n" + NEW
    assert "26 button Равно" not in without_element_reads(text).split("Window 0")[0]


# ---- 6. code_check runs before the resolver ------------------------------------------------------------------------

