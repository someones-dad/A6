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
    bridge = desktop.Bridge(window, desktop.OpenedFiles())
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
    desktop.Bridge(window, desktop.OpenedFiles())
    call = webview.util.js_bridge_call
    call(window, "set_dirty", [], "12345")
    call(window, "set_dirty", [], 'x"];evil();//')
    call(window, "pywebviewStateUpdate", [], "1")
    call(window, "__class__.mro", [], "1")
    assert passed == [("set_dirty", "12345")]


# ---------- OS から渡されたファイル ----------
def test_opened_files_are_handed_over_once(tmp_path, monkeypatch):
    note = tmp_path / "メモ 1.txt"
    note.write_text("x", encoding="utf-8")
    monkeypatch.chdir(tmp_path)
    opened = desktop.OpenedFiles()
    opened.add([note.name, str(note), str(tmp_path), "ない.txt", "--option"])
    window = Window()
    desktop.Bridge(window, opened)
    take = window._functions["take_opened"]
    assert take("wrong") == []
    assert take(desktop.app.state.token) == [str(note)]
    assert take(desktop.app.state.token) == []


# ---------- ウィンドウの大きさ ----------
class Screen:
    width, height = 1440, 900


@pytest.mark.parametrize(
    "saved,expected",
    [
        ({}, (1280, 820, False)),
        ({"width": 1000, "height": 700}, (1000, 700, False)),
        ({"width": 1000, "height": 700, "maximized": True}, (1000, 700, True)),
        ({"width": 3000, "height": 2000}, (1440, 900, False)),  # 小さい画面につなぎ替えた
        ({"width": 10, "height": "x"}, (1280, 820, False)),  # 壊れた記録
    ],
)
def test_initial_size(saved, expected):
    size = desktop.initial_size(saved, Screen())
    assert (size["width"], size["height"], size["maximized"]) == expected
    assert desktop.initial_size({"width": 3000, "height": 2000})["width"] == 3000  # 画面が分からないとき


def test_window_and_settings_are_stored_separately(tmp_path):
    from app.storage import Storage

    store = Storage(tmp_path)
    assert store.load_window() == {}
    store.save_window({"width": 1000})
    store.save_settings({"theme": "dark"})
    assert store.load_window() == {"width": 1000}
    assert store.list() == []
