"""Which app a call's element numbers belong to, wherever the app's handle was bound (app_bindings.py)."""

from dastyor_bridge.app_bindings import App, Element, resolve


def test_the_resolver_follows_every_form_in_order():
    def found(code, names=None):
        return [(e.app, e.number, e.options) for e in resolve(code, names).elements]

    assert found('(a := computer.app("X")).element(1).click()') == [("X", 1, ())]
    assert found('del a\na.element(1).click()', {"a": App("X")}) == []
    assert found('a.element(1).click()\na = computer.app("Y")\na.element(2).click()', {"a": App("X")}) == [
        ("X", 1, ()), ("Y", 2, ())]
    assert found('if ok:\n    a = computer.app("Y")\na.element(1).click()', {"a": App("X")}) == []
    assert found('if ok:\n    a = computer.app("X")\nelse:\n    a = computer.app("X")\na.element(1).click()') == [
        ("X", 1, ())]
    assert found('for i in r:\n    a.element(1).click()\n    a = computer.app("Y")', {"a": App("X")}) == []
    assert found('try:\n    a = computer.app("Y")\nexcept E:\n    pass\na.element(1).click()', {"a": App("X")}) == []
    assert found('def f(a):\n    a.element(1).click()\nf(x)', {"a": App("X")}) == []
    assert found('def f():\n    b = computer.app("Y")\nb.element(1).click()') == []
    assert found('import computer\ncomputer.app("X").element(1).click()') == []
    assert found('e = computer.app("X").element(3, window=1)\nprint(e.read())\nf = e\nf.click()') == [
        ("X", 3, (("window", 1),))]
    assert found('computer.app("X").element(1)') == []  # made, not acted on
    assert found('click(computer.app("X").element(1))') == [("X", 1, ())]  # passed on: acted on
    assert found('computer.app("X").element("Send").click()') == []
    assert resolve('computer.app("X").element(n).click()\napp.element(2).click()').unresolved == {
        "computed_number": 1, "app_not_resolved": 1}
    assert resolve('computer.app(name).element(2).click()').unresolved == {"app_not_a_literal": 1}
    assert resolve('a = computer.app("X")').names == {"a": App("X")}
    assert resolve('e = computer.app("X").element(2)').names == {"e": Element("X", 2)}


