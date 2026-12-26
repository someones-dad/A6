import pytest

webview = pytest.importorskip("webview")
import webview.util

from app import desktop


class Window:
    confirm_close = False

    def __init__(self):
        self._functions = {}

    def expose(self, *functions):
        self._functions.update({f.__name__: f for f in functions})


def test_bridge_requires_token():
    window = Window()
    bridge = desktop.Bridge(window)
    bridge.ask = lambda *args: "/picked"
    call = window._functions
    call["set_dirty"]("wrong", True)
    assert window.confirm_close is False
    assert call["pick_open"]() is None
    token = desktop.app.state.token
    call["set_dirty"](token, True)
    assert window.confirm_close is True
    assert call["pick_open"](token, "") == "/picked"


def test_guard_rejects_crafted_calls(monkeypatch):
    passed = []
    monkeypatch.setattr(webview.util, "js_bridge_call", lambda w, name, param, value_id: passed.append((name, value_id)))
    desktop.guard_bridge()
    window = Window()
    desktop.Bridge(window)
    call = webview.util.js_bridge_call
    call(window, "set_dirty", [], "12345")
    call(window, "set_dirty", [], 'x"];evil();//')
    call(window, "pywebviewStateUpdate", [], "1")
    call(window, "__class__.mro", [], "1")
    assert passed == [("set_dirty", "12345")]
