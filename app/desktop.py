"""デスクトップ版の入口。サーバを裏で動かし、専用ウィンドウに表示する。

ソースから試すとき: `python -m app.desktop`
"""
from __future__ import annotations

import json
import re
import secrets
import socket
import sys
import tempfile
import threading
import time
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional

import uvicorn
import webview
import webview.util

from app.main import app

TITLE = "Markdown Editor"
DEFAULT_SIZE = (1280, 820)
MIN_SIZE = (640, 420)
LOCALIZATION = {
    "global.quitConfirmation": "保存していない変更があります。破棄して終了しますか？",
    "global.ok": "OK",
    "global.quit": "終了",
    "global.cancel": "キャンセル",
}


def guard_bridge() -> None:
    """画面からの呼び出しを検査する。webview.start() より前に呼ぶこと。

    Mac の pywebview は、HTML プレビューの枠内から送られた要求も受け付ける。しかも要求の
    ID を検査せずアプリ本体で実行する文字列に埋め込むので、細工した ID で任意のコードを
    動かせてしまう。公開した関数と、正しい形の ID だけを通す。
    """
    original = webview.util.js_bridge_call

    def checked(window, func_name, param, value_id):
        known = func_name in window._functions or func_name == "pywebviewAsyncCallback"
        if known and re.fullmatch(r"[\w.-]{1,100}", str(value_id)):
            original(window, func_name, param, value_id)

    webview.util.js_bridge_call = checked


class OpenedFiles:
    """ファイルのダブルクリックなどで OS から渡されたファイル。画面が取りに来るまで預かる。"""

    def __init__(self) -> None:
        self.window = None
        self._paths: List[str] = []
        self._lock = threading.Lock()

    def add(self, paths: Iterable[str]) -> None:
        # 画面から見た作業フォルダは決まっていないので、絶対パスにして渡す
        found = [str(Path(p).absolute()) for p in paths if Path(p).is_file()]
        if not found:
            return
        with self._lock:
            self._paths = list(dict.fromkeys(self._paths + found))  # 重複を除く
        if self.window:
            # Mac では画面を動かすスレッドから呼ばれる。そこで画面の応答を待つと固まる
            threading.Thread(target=self._notify, daemon=True).start()

    def _notify(self) -> None:
        # 起動の途中なら届かなくてよい。画面は準備ができたときに自分で取りに来る
        try:
            if sys.platform == "darwin" and self.window.native.isMiniaturized():
                self.window.restore()
            self.window.evaluate_js("window.dispatchEvent(new Event('files-opened')); 0")
        except Exception:
            pass

    def take(self) -> List[str]:
        with self._lock:
            paths, self._paths = self._paths, []
        return paths


def accept_mac_files(opened: OpenedFiles) -> None:
    """Finder からの「開く」を受け取る。ウィンドウを作る前に呼ぶこと。

    Mac では、起動中でも起動の途中でも、引数ではなくアプリへの通知で渡される。
    """
    import AppKit
    from webview.platforms.cocoa import BrowserView

    def application_openFiles_(self, application, names):
        opened.add([str(name) for name in names])
        application.replyToOpenOrPrint_(AppKit.NSApplicationDelegateReplySuccess)

    BrowserView.AppDelegate.application_openFiles_ = application_openFiles_
    # 引数は main() で読むので、AppKit にもファイルとして解釈させない
    AppKit.NSUserDefaults.standardUserDefaults().registerDefaults_({"NSTreatUnknownArgumentsAsOpen": "NO"})


class Bridge:
    """画面の JavaScript から呼べる関数。

    js_api に渡すと、内部の属性をたどって非公開の関数まで呼べてしまうので、
    window.expose で個別に公開する。HTML プレビューからは読めない合言葉を必須にし、
    ファイルの読み書きはここに置かずサーバ側で行う。
    """

    def __init__(self, window, opened: OpenedFiles) -> None:
        self.window = window
        self.ask = self._ask  # 自己診断で差し替える

        def allowed(token) -> bool:
            return isinstance(token, str) and secrets.compare_digest(token.encode(), app.state.token.encode())

        def set_dirty(token=None, dirty=False):
            # pywebview は閉じる直前にこの値を見て、確認ダイアログを出すか決める
            if allowed(token):
                window.confirm_close = bool(dirty)

        def set_title(token=None, title=""):
            if allowed(token):
                window.set_title(str(title))

        def pick_open(token=None, folder=""):
            return self.ask(webview.FileDialog.OPEN, folder, "") if allowed(token) else None

        def pick_folder(token=None, folder=""):
            return self.ask(webview.FileDialog.FOLDER, folder, "") if allowed(token) else None

        def pick_save(token=None, folder="", name=""):
            return self.ask(webview.FileDialog.SAVE, folder, name) if allowed(token) else None

        def take_opened(token=None):
            return opened.take() if allowed(token) else []

        window.expose(set_dirty, set_title, pick_open, pick_folder, pick_save, take_opened)

    def _ask(self, kind, folder: str, name: str) -> Optional[str]:
        result = self.window.create_file_dialog(kind, directory=folder or "", save_filename=name or "")
        if not result:
            return None
        return result if isinstance(result, str) else result[0]


def start_server() -> str:
    """空いているポートでサーバを起動し、URL を返す。外部からは接続できない。"""
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(("127.0.0.1", 0))
    # log_config=None: コンソールのない Windows アプリでは標準出力がなく、既定のログ設定が失敗する
    server = uvicorn.Server(
        uvicorn.Config(app, log_config=None, loop="asyncio", http="h11", ws="none", lifespan="off")
    )
    threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True).start()
    deadline = time.monotonic() + 20
    while not server.started:
        if time.monotonic() > deadline:
            raise RuntimeError("サーバを起動できませんでした")
        time.sleep(0.05)
    app.state.launch_key = secrets.token_urlsafe(24)
    return f"http://127.0.0.1:{sock.getsockname()[1]}/?k={app.state.launch_key}"


# ---------- ウィンドウの大きさ ----------
def initial_size(saved: Dict[str, Any], screen=None) -> Dict[str, Any]:
    """前回の大きさ。記録がないか壊れていれば既定値にし、今の画面からはみ出す分は縮める。"""
    size = []
    limits = (screen.width, screen.height) if screen else (None, None)
    for key, default, least, limit in zip(("width", "height"), DEFAULT_SIZE, MIN_SIZE, limits):
        value = saved.get(key)
        if type(value) is not int or value < least:
            value = default
        size.append(max(min(value, limit), least) if limit else value)
    return {"width": size[0], "height": size[1], "maximized": saved.get("maximized") is True}


def current_size(window) -> Optional[Dict[str, Any]]:
    """いまの大きさ。最大化中は、元に戻したときの大きさと最大化していることを返す。

    Mac の全画面表示と、最小化した Windows のように、覚えるべき大きさがないときは None。
    """
    native = window.native
    if sys.platform == "win32":
        state = str(native.WindowState)
        bounds = native.Bounds if state == "Normal" else native.RestoreBounds
        scale = native._scale
        return {
            "width": round(bounds.Width / scale),
            "height": round(bounds.Height / scale),
            "maximized": state == "Maximized",
        }
    if native.styleMask() & (1 << 14):  # NSWindowStyleMaskFullScreen
        return None
    size = native.frame().size
    return {"width": round(size.width), "height": round(size.height), "maximized": False}


def remember_size(window) -> None:
    """閉じるときに大きさを保存する。失敗しても、閉じる操作は妨げない。"""

    def save() -> None:
        try:
            size = current_size(window)
            if size:
                app.state.store.save_window(size)
        except Exception:
            pass

    window.events.closing += save


def main_screen():
    try:
        return webview.screens[0]
    except Exception:
        return None


SMOKE_JS = """(() => ({
  editor: !!document.querySelector('#editor .cm-editor'),
  heading: document.querySelector('#preview h1')?.textContent ?? '',
  katex: document.querySelectorAll('#preview .katex').length,
  mermaid: document.querySelectorAll('#preview .mermaid svg').length,
  bridge: !!window.pywebview?.api?.set_dirty,
  tree: document.querySelectorAll('#explorer [role=treeitem]').length,
  status: document.getElementById('status')?.textContent ?? '',
}))()"""
TEXT_JS = """(() => ({
  language: document.getElementById('text-language-name')?.textContent ?? '',
  colors: new Set([...document.querySelectorAll('#text-editor .cm-line span[class]')].map(e => getComputedStyle(e).color)).size,
}))()"""
HTML_JS = """(() => ({
  files: [...document.querySelectorAll('#html-files button')].map(e => e.textContent.trim()),
  title: document.getElementById('html-preview').dataset.title ?? '',
  errors: document.getElementById('html-errors').textContent,
}))()"""
# プレビュー内の JavaScript と CSS が動き、かつアプリ本体に触れないことを題名で知らせる
SMOKE_SCRIPT = """let isolated = false;
try { parent.document.title; } catch { isolated = true; }
// pywebview の窓口に細工した要求を送り、アプリ本体でコードを動かせないか試す
for (const id of ['x"];document.body.dataset.pwned=1;//', 'x"]||(document.body.dataset.pwned=1)||["'])
  for (const funcName of ['set_dirty', 'pywebviewStateUpdate']) {
    try { webkit.messageHandlers.jsBridge.postMessage(JSON.stringify({ funcName, params: [], id })); } catch {}
    try { chrome.webview.postMessage([funcName, '[]', id]); } catch {}
  }
document.title = getComputedStyle(document.body).color + (isolated ? ' isolated' : ' EXPOSED');
// エディタで選択した箇所が光ったら知らせる
const timer = setInterval(() => {
  if (!CSS.highlights?.size && !document.querySelector('[data-md-editor-mark]')) return;
  clearInterval(timer);
  parent.postMessage({ source: 'md-editor-preview', type: 'load', text: 'marked' }, '*');
}, 100);
"""
OPENED_JS = """(() => ({
  name: document.getElementById('text-name').textContent,
  active: document.getElementById('tab-text').getAttribute('aria-selected'),
  text: document.querySelector('#text-editor .cm-content').textContent,
}))()"""
SEARCH_JS = """(() => ({
  hits: [...document.querySelectorAll('.hit')].map(e => e.textContent),
  status: document.getElementById('find-status').textContent,
}))()"""
MARKED_JS = "!!(CSS.highlights?.size || document.querySelector('#preview .selection-mark'))"
HTML_MARKED_JS = "document.getElementById('html-preview').dataset.title === 'marked'"


def type_js(editor: str) -> str:
    return f"""(() => {{
  document.querySelector('{editor} .cm-content').focus();
  document.execCommand('insertText', false, 'smoke');
}})()"""


def select_all_js(editor: str) -> str:
    # ウィンドウにフォーカスがない環境（GitHub の Mac など）でも動くよう、エディタを直接操作する
    return f"""import('/static/vendor/codemirror.js').then(({{ EditorView }}) => {{
  const view = EditorView.findFromDOM(document.querySelector('{editor} .cm-editor'));
  view.dispatch({{ selection: {{ anchor: 0, head: view.state.doc.length }} }});
}}); 0"""


def click_js(*ids: str) -> str:
    return ";".join(f"document.getElementById('{i}').click()" for i in ids)


def send_open_request(opened: OpenedFiles, path: str) -> None:
    """ファイルがダブルクリックされたときに OS が行うことをまねる。"""
    if sys.platform != "darwin":
        opened.add([path])
        return
    import AppKit
    from PyObjCTools import AppHelper

    application = AppKit.NSApplication.sharedApplication()
    AppHelper.callAfter(lambda: application.delegate().application_openFiles_(application, [path]))


def smoke_test(window, bridge: Bridge, opened: OpenedFiles, report_path: str) -> None:
    """ビルドしたアプリの自己診断。結果を JSON で書き出して終了する。"""

    def wait_until(check, seconds=15) -> bool:
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            if check():
                return True
            time.sleep(0.25)
        return False

    report = {"ok": False, "platform": sys.platform}

    def edit_and_save(mode: str, editor: str, save_button: str) -> None:
        window.evaluate_js(type_js(editor))
        report[f"{mode}_dirty"] = wait_until(lambda: window.confirm_close, 5)
        window.evaluate_js(click_js(save_button))
        report[f"{mode}_saved"] = wait_until(lambda: not window.confirm_close, 5)

    def markdown_ready() -> bool:
        p = report["markdown_page"] = window.evaluate_js(SMOKE_JS) or {}
        return all(p.get(k) for k in ("editor", "heading", "katex", "mermaid", "bridge", "tree"))

    def text_ready() -> bool:
        p = report["text_page"] = window.evaluate_js(TEXT_JS) or {}
        return p.get("language") == "Python" and p.get("colors", 0) >= 4

    def html_ready() -> bool:
        p = report["html_page"] = window.evaluate_js(HTML_JS) or {}
        return p.get("title") == "rgb(1, 2, 3) isolated" and len(p.get("files", [])) == 3

    try:
        window.events.shown.wait(15)
        size_at_start = current_size(window)
        report["markdown_ready"] = wait_until(markdown_ready, 40)
        edit_and_save("markdown", "#editor", "save-btn")
        window.evaluate_js(select_all_js("#editor"))
        report["markdown_marked"] = wait_until(lambda: window.evaluate_js(MARKED_JS), 5)
        report["clipboard_ready"] = bool(
            window.evaluate_js("!!navigator.clipboard?.writeText || document.queryCommandSupported('copy')")
        )

        with tempfile.TemporaryDirectory() as tmp:
            # Shift_JIS・CRLF の Python ファイルの色分けと、形式を保った保存
            script = Path(tmp) / "sample.py"
            source = '# 日本語\r\ndef add(a, b=1):\r\n    return "x" if a else b\r\n'
            script.write_bytes(source.encode("cp932"))
            bridge.ask = lambda *args: str(script)  # OS のダイアログは自動操作できないので差し替える
            window.evaluate_js(click_js("tab-text", "text-open-btn"))
            report["text_ready"] = wait_until(text_ready)
            edit_and_save("text", "#text-editor", "text-save-btn")
            saved = script.read_bytes().decode("cp932")
            report["text_format_kept"] = "smoke" in saved and saved.replace("smoke", "") == source

            # 外部の CSS と JavaScript を読み込む HTML のプレビュー
            site = Path(tmp) / "サイト"
            site.mkdir()
            (site / "style.css").write_text("body { color: rgb(1, 2, 3); }", encoding="utf-8")
            (site / "app.js").write_text(SMOKE_SCRIPT, encoding="utf-8")
            page = site / "index.html"
            page.write_text(
                '<!doctype html><html><head><link rel="stylesheet" href="style.css"></head>'
                '<body><p>x</p><script src="app.js"></script></body></html>',
                encoding="utf-8",
            )
            bridge.ask = lambda *args: str(page)
            window.evaluate_js(click_js("tab-html", "html-open-btn"))
            report["html_ready"] = wait_until(html_ready)
            edit_and_save("html", "#html-editor", "html-save-btn")
            window.evaluate_js(select_all_js("#html-editor"))
            report["html_marked"] = wait_until(lambda: window.evaluate_js(HTML_MARKED_JS), 5)
            report["attack_blocked"] = not window.evaluate_js("document.body.dataset.pwned ?? ''")

            # HTML タブを表示中に txt をダブルクリックしたら、テキストタブで開くか
            note = Path(tmp) / "メモ 1.txt"
            note.write_text("ダブルクリック", encoding="utf-8")
            send_open_request(opened, str(note))
            expected = {"name": note.name, "active": "true", "text": "ダブルクリック"}
            report["double_click_opened"] = wait_until(lambda: window.evaluate_js(OPENED_JS) == expected, 5)

            # フォルダ内検索と、結果からのファイルの表示
            (site / "sub").mkdir()
            (site / "sub" / "sjis.txt").write_bytes("一行目\r\nさがす 探す".encode("cp932"))
            window.evaluate_js(
                f"window.dispatchEvent(new CustomEvent('find-in-folder', {{detail: {json.dumps(str(site))}}}));"
                "document.getElementById('find-text').value = '探す';" + click_js("find-folder-btn")
            )
            report["folder_searched"] = wait_until(
                lambda: (window.evaluate_js(SEARCH_JS) or {}).get("hits") == ["2さがす 探す"], 10
            )
            report["search_page"] = window.evaluate_js(SEARCH_JS)
            window.evaluate_js("document.querySelector('.hit')?.click()")
            report["search_opened"] = wait_until(
                lambda: (window.evaluate_js(OPENED_JS) or {}).get("name") == "sjis.txt", 5
            )

        # 閉じるときに大きさが保存されるか
        report["size_at_start"] = size_at_start
        window.resize(900, 600)  # GitHub の小さな画面にも収まる大きさ
        wait_until(lambda: (current_size(window) or {}).get("width") == 900, 5)
        window.events.closing.set()
        saved_size = app.state.store.load_window()
        report["size_saved"] = (saved_size.get("width"), saved_size.get("height")) == (900, 600)
        report["ok"] = all(v for k, v in report.items() if k != "ok" and isinstance(v, bool))
    except Exception as e:  # 診断なので、何が起きても結果を残す
        report["error"] = repr(e)
    finally:
        Path(report_path).write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        window.confirm_close = False
        window.destroy()


def main() -> None:
    guard_bridge()
    opened = OpenedFiles()
    smoke = len(sys.argv) == 3 and sys.argv[1] == "--smoke-test"
    if not smoke:
        opened.add(sys.argv[1:])  # Windows では、ダブルクリックされたファイルが引数で渡される
    if sys.platform == "darwin":
        accept_mac_files(opened)
    window = webview.create_window(
        TITLE,
        start_server(),
        min_size=MIN_SIZE,
        text_select=True,
        **initial_size(app.state.store.load_window(), main_screen()),
    )
    remember_size(window)
    opened.window = window
    bridge = Bridge(window, opened)
    if smoke:
        webview.start(smoke_test, (window, bridge, opened, sys.argv[2]), localization=LOCALIZATION)
    else:
        webview.start(localization=LOCALIZATION)


if __name__ == "__main__":
    main()
