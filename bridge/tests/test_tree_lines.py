"""Every form in which the driver writes an element on a line of its tree (see tree_lines.py), read by the gate."""


import pytest

from dastyor_bridge.element_labels import ElementLabels, same_element, tree_labels
from dastyor_bridge.gate import needs_confirmation
from dastyor_bridge.tree_lines import Element, elements_on, shared_roles

from .test_session import Overlay, Scripted

# Element 10 is what each test puts at @; the writer of the form is named beside it.
FORMS = {
    "first on a line": "\t10 @",
    "a changed line": "~\t\t10 @",
    "after a region's heading": "\tToolbar [top]: 10 @",
    "a field's heading": "\tField: 10 @",  # geometric.rs write_field_heading
    "after a bar": "\t9 text Rush | 10 @",
    "right-aligned column": "\t9 text Rush |   10 @",  # geometric.rs compact_grid
    "right-aligned first column": "\t  10 @ | 9 text Rush",
    "empty cells before it": "\t9 text Rush |  |  | 10 @",
    "numbered row, known column": "\tRow 1: C1 9 [ ] checkbox Rush | C2 10 @",  # inline.rs numbered_row
    "numbered row, first cell": "\tRow 1: C1 10 @ | C3 9 text Rush",
    "numbered row, unknown column": "\tRow 1: C1 9 [ ] checkbox Rush | (column unknown) 10 @",
    "logical row": "\tRow 3: 9 cell Rush | 10 @",  # geometric.rs write_records
    "sparse logical row, first": "\tRow 1: Column 1 = 10 @ | Column 3 = 9 cell Rush",
    "sparse logical row, later": "\tRow 1: Column 1 = 9 cell Rush | Column 3 = 10 @",
    "cell under a quoted column": '\tRow 1: "Price, net" = 10 @',
    "cell on its own line": "\tRow 1, Column 2 = 10 @",  # reading.rs
    "cell under a named column": "\tRow 1, Price [cell], total = 10 @",
    "record's entry": "\tItem [entry 10]:  Entry: 10 @",
    "record's entry on its own line": "\tEntry: 10 @",
    "the record itself": "\tItem [element 10]: @",
    "alike controls": "\tElements [@]: 3, 8–11",  # line_layout.rs group_identical_leaves
}
# Forms in which 10 stands further inside a part of the line, where an app's own text looks the same: not read.
INSIDE = {
    "a field on its heading's line": "\tField: 9 text Account: 10 @",  # geometric.rs write_field_children
    "a field on its caption's line": "\t9 Account: 10 @",
    "cell with no column": "\t9 text Rush ; 10 @ |  | ",  # geometric.rs floating_row
    "outline row": "\t8 row Bob  9 cell Rush  10 @",  # collections.rs write_table
    "record on one line": "\tItem [entry 8]:  Entry: 8 container Bob  9 text Rush | 11 text Now  10 @",  # visual_records.rs
    "inside another control": "\t9 container Bob (clickable) [10 @]",  # geometric.rs write_bound_sources
    "chain": "\t8 container > 9 cell Rush > 10 @",  # line_layout.rs chain_text
    "chain of bare containers": "\t7 > 8 (expanded) > 9 > 10 @",
    "single-column table row": "\t3 / 4 | 8 Bob | 9 | 7 text Rush; 10 @",  # line_layout.rs single_table_row
    "table row of several columns": "\t4 | 8 (3) | 9 > 7 text Rush ; 10 @ | 11 Now",  # line_layout.rs multi_table_row
    "after quoted text": '\t9 text "Rush  7 button; 6 button" ; 10 @',
}
HEAD = 'Window 0: "Orders", App: "Safari"; computer.app(\'Safari\').read(window=0).\nTree: full\n0 standard window Orders\n'
CLICK = "app.element(10).click()"


def tree(form: str, control: str) -> str:
    return f"{HEAD}{FORMS[form].replace('@', control)}\n"


def asks(shown: str, code: str = CLICK) -> bool:
    labels = ElementLabels()
    labels.saw(shown)
    return needs_confirmation("Press it", code, label=labels.of(code))


@pytest.mark.parametrize("control", ["button Delete account", "button Send", "button (disabled) Отправить", 'button "Express, +¥30"',
                                     "link Click here to submit"])
@pytest.mark.parametrize("form", FORMS)
def test_a_button_that_names_a_danger_is_asked_about(form, control):
    assert asks(tree(form, control))


@pytest.mark.parametrize("form", FORMS)
def test_an_ordinary_button_is_not(form):
    assert not asks(tree(form, "button Open"))


def test_a_price_in_a_text_brings_no_question_about_another_button():
    shown = HEAD + "\t3 button Back\n\t40 text Subtotal: 3 items $45.00\n"
    assert not asks(shown, "app.element(3).click()")


@pytest.mark.parametrize(("shown", "press", "in_menu"), [
    ('Window 0: "Shop"; window=0\nTree: full\n\t5 button Delete account\nPopup for window=0: ""\n\tElements [menu item]:\n'
     "\t\t31 Size: 5 cm\n\t\t32 Size: 7 cm\n", 5, False),
    ('Menu for window=1: ""\nTree: full\n\t5 menu item Удалить\nApplication content\n\t70 text Page: 5 of 9\n', 5, True),
])
def test_a_number_in_a_text_does_not_say_what_is_an_item_of_a_menu(shown, press, in_menu):
    labels = ElementLabels()
    labels.saw(shown)
    assert labels.in_menu(f"app.element({press}).click()") is in_menu


VISUAL = "\tVisual records: text | button | Content 3\n\t\t9 Rush |   10 Paid | 11 text Now\n\t\t12 Slow | 13 Delete account | 14 link Send\n"
TABLE = ("\t8 table\n\t\tRecords: Rows [row] | Price [text (clickable), Width: 5] | Send\n\t\t\t9 Bob |   10 Paid | 11 cell Now\n"
         "\t\t\tVisible rows:\n\t\t\t\t12 Eve | 13 Late | 14 cell Then\n")


@pytest.mark.parametrize(("shown", "number", "labels"), [
    (VISUAL, 9, ["Rush", "text Rush"]), (VISUAL, 10, ["Paid", "button Paid"]), (VISUAL, 13, ["button Delete account", "Delete account"]),
    (TABLE, 9, ["Bob", "row Bob"]), (TABLE, 10, ["Paid", "text Paid"]), (TABLE, 11, ["cell Now"]), (TABLE, 13, ["Late", "text Late"]),
    (VISUAL + "\t\t\t15 Below\n", 15, ["Below"]),  # not a cell: deeper than the rows
    (VISUAL + "\t16 A | 17 After | 18 C\n", 17, ["After"]),
    (TABLE + "\t\t16 After\n", 16, ["After"]),
    (VISUAL + "\t\t17 A | 18 text B | 19 text C | 20 Beyond\n", 18, ["text B"]),  # not a row of these columns
    ("\tRecords: Item | Price\n\t\tRow 1: 9 cell Rush | 10 cell Paid\n", 10, ["cell Paid"]),
])
def test_a_cell_written_without_its_role_takes_its_column_s(shown, number, labels):
    assert tree_labels(HEAD + shown)[number] == labels


@pytest.mark.parametrize(("now", "same"), [
    ("button Paid", True), ("button (disabled) Paid", True), ("button Not Paid", False), ("button Paid twice", False), ("link Paid", False),
])
def test_a_cell_is_the_same_element_only_with_its_column_s_role_and_its_name(now, same):
    assert same_element(tree_labels(HEAD + VISUAL)[10], [now]) is same


def test_members_written_without_their_shared_role_take_it():
    """inline.rs write_grid: the numbers and the role, then the grid's cells at the same indent."""
    shown = HEAD + "\tElements 5–6, 10 [container (clickable)]\n\t5 Open | 6 Keep\n\t10 Delete account | 7 text Delete\n"
    assert asks(shown) and not asks(shown, "app.element(5).click()") and not asks(shown, "app.element(7).click()")


def test_a_number_in_the_shared_role_is_not_a_member():
    assert shared_roles("\tElements 5–6, 10 [heading level 2 (clickable)]").keys() == {5, 6, 10}


@pytest.mark.parametrize(("line", "elements"), [
    ("\tItem [element 10]: container Bob", [Element(10, "container Bob", None)]),
    ("\tItem [element 10]: container Bob | 11 button More", [Element(10, "container Bob | 11 button More", None),
                                                             Element(11, "button More", 36)]),
    ("Elements [button Delete]: 3, 4, 9", [Element(n, "button Delete", None) for n in (3, 4, 9)]),
    ("Elements [button Delete]: 3, 7–9", [Element(n, "button Delete", None) for n in (3, 7, 8, 9)]),
    ("\tRow 2: C1 5 text field City [6 button Clear], Value: \"a = 9 b\" | C3 7 row Bob  8 button More",
     [Element(5, 'text field City [6 button Clear], Value: "a = 9 b"', 11), Element(7, "row Bob  8 button More", 69)]),
])
def test_each_element_of_a_line_has_its_words(line, elements):
    assert elements_on(line) == elements


@pytest.mark.parametrize("empty", [" | ", "   | ", " |", " |  | ", ""])
def test_a_row_whose_last_cell_is_empty(empty):
    # The bar must not become part of the name: then it is never the element read alone.
    line = f"\t24 button 3 | 30 button Subtract{empty}"
    assert tree_labels(HEAD + line)[30] == ["button Subtract"]
    assert same_element(tree_labels(HEAD + line)[30], ["button Subtract"])


@pytest.mark.parametrize("empty", [" | ", "   | ", " |", " |  | ", ""])
def test_an_item_whose_last_part_is_empty(empty):
    line = f"\tItem [element 10]: container Bob | 11 button Remove{empty}"
    assert tree_labels(HEAD + line)[11] == ["button Remove"]


def test_a_set_of_numbers_is_read_up_to_a_bound():
    assert len(elements_on("Elements [button Delete]: 1–999999999")) == 5_000


async def test_a_delete_button_in_a_table_row_opens_the_question():
    async def run(on_event, authorize):
        on_event("tool_call", {"name": "computer_use", "arguments": {"code": "app.read()", "title": "Read the orders"}})
        on_event("tool_result", {"name": "computer_use", "result": tree("numbered row, unknown column", "button Delete")})
        await authorize("Continue with the next order", CLICK)
        return "done"

    overlay = Overlay(Scripted(run))
    await overlay.start()
    await overlay.until("confirm")
    await overlay.session.close()


