"""A read of one element changes only the words the gate judges.

A read of one element ("Element N:", "Tree: full", its own line) has no window or app header and shows nothing
around the element. It must not undo what the bridge knew from whole reads: that an item belongs to a context menu,
which closes when the person answers a question (authorizer.MENU_CLOSES).
"""

from dastyor_bridge.authorizer import MENU_CLOSES

from .steps import authorizer_for
from .test_menu_closes_on_ask import TREE, press

ITEM = "Element 32:\nTree: full\n32 menu item Удалить\nCaptured details available.\n"


async def test_a_read_of_one_element_keeps_a_menu_item_s_mark():
    authorizer, _, questions = authorizer_for(confirm=True)
    authorizer.saw(TREE)
    authorizer.saw(ITEM)
    assert await authorizer("Delete the note", press(32)) == MENU_CLOSES and questions == []
