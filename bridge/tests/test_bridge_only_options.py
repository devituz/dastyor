"""The driver's options that leave out the read after a click are not for the calling agent: it would not see what its
click did."""

from .steps import authorizer_for

CLICK = 'computer.click(target=computer.app("Wizard").point((195, 214), window=0))'
QUICK = ', observe="none")'


async def test_code_from_the_model_may_not_leave_out_the_read_after_a_click():
    from dastyor_bridge.authorizer import BRIDGE_ONLY_NOTE, SPELL_OUT_NOTE

    authorizer, _, _ = authorizer_for()
    for code in (CLICK[:-1] + QUICK,
                 'computer.click(at=(10, 20), observe="none")',
                 'computer.click(**{"observe": "none"}, at=(10, 20))',
                 'o = "observe"\ncomputer.click(**{o: "none"}, at=(10, 20))',
                 'app = computer.app("Wizard")\napp.element(3).click(observe="none")',
                 'computer.app("Wizard").read(view="image", settle="none")',
                 'computer.app("Wizard").read(**{"settle": "none"})'):
        assert await authorizer("Click", code) == BRIDGE_ONLY_NOTE, code
    for code in (  # keys built at run time, and calls whose arguments are not written at the call
            'computer.click(**{"observe ".strip(): "none"}, at=(10, 20))',
            'computer.click(**{"obs" + "erve": "none"}, at=(10, 20))',
            'computer.click(**{"OBSERVE".lower(): "none"}, at=(10, 20))',
            'k = "evresbo"[::-1]\ncomputer.click(**{k: "none"}, at=(10, 20))',
            'computer.app("Wizard").read(**{"settle ".rstrip(): "none"})',
            'options = dict(at=(10, 20))\ncomputer.click(**options)',
            'getattr(computer, "cl" + "ick")(**{"obs" + "erve": "none"}, at=(10, 20))',
            'import functools\nf = functools.partial(computer.click, **{"obs" + "erve": "none"})\nf(at=(10, 20))',
            'from functools import partial\nf = partial(computer.click, at=(10, 20))\nf.keywords["obs" + "erve"] = "none"\nf()',
            'd = {"obs" + "erve": "none"}\ncomputer.app("Wizard").read.__call__(**d)',
            'c = computer.click\nc(**{"obs" + "erve": "none"}, at=(10, 20))',
            'g = getattr(computer, "click")\ng(**{"obs" + "erve": "none"}, at=(10, 20))',
            'import operator\noperator.methodcaller("click", at=(10, 20))(computer)',
            # code_check lets a written-out getattr name and .__call__ through; this check is the one that refuses them.
            'getattr(computer, "click").__call__(at=(10, 20))',
            't = {"target": computer.app("Wizard").point((1, 2))}\ncomputer.app("Wizard").click(**t)'):
        assert await authorizer("Click", code) == SPELL_OUT_NOTE, code
    # The words alone, written-out keys, and ** in code that neither clicks nor reads are as before.
    assert await authorizer("Look", 'print("I observe the window")') is None
    assert await authorizer("Look", 'computer.app("Wizard").read(view="image")') is None
    assert await authorizer("Look", 'computer.app("Wizard").read(**{"view": "image"})') is None
    assert await authorizer("Look", 'o = {"a": 1}\nprint(dict(**o))') is None
    assert "write each argument of a call out by name" in SPELL_OUT_NOTE and "observe" not in SPELL_OUT_NOTE


async def test_repro_a_variable_named_keywords_in_code_that_reads_is_not_refused():
    """The word ``keywords`` was once refused wherever it appeared in code that clicks or reads, so a list
    of words to look for (``keywords = [...]``) was refused with a note about ``**`` and ``partial``. Only a partial's
    ``.keywords`` (an attribute, or the name ``getattr`` is given) reaches the options a partial passes; a variable of
    the code's own named so does not."""
    from dastyor_bridge.authorizer import SPELL_OUT_NOTE

    authorizer, _, _ = authorizer_for()
    for code in ('keywords = ["OK", "Cancel"]\ntext = computer.app("Wizard").read(view="tree")\n'
                 'print([k for k in keywords if k in str(text)])',
                 'for keywords in (["OK"], ["Cancel"]):\n    print(keywords)\n' + CLICK):
        assert await authorizer("Look", code) is None, code
    for code in (  # what reaches a partial's options stays refused
            'from functools import partial\nf = partial(computer.click, at=(10, 20))\nf.keywords["obs" + "erve"] = "none"\nf()',
            'f = computer.click\nkeywords = getattr(f, "keywords")\n' + CLICK,
            'keywords = f.keywords\nkeywords["obs" + "erve"] = "none"\ncomputer.click(at=(10, 20))'):
        assert await authorizer("Click", code) == SPELL_OUT_NOTE, code
    # Not narrowed: a non-literal ** to any call in code that clicks or reads (``dict(**o)``) stays refused, as the
    # name it calls could have been bound to a click by an earlier call in the same worker.
    assert await authorizer("Look", 'o = {"a": 1}\nprint(dict(**o))\ncomputer.app("Wizard").read(view="tree")') == SPELL_OUT_NOTE


