"""デスクトップ版の入口。サーバを裏で動かし、専用ウィンドウに表示する。

ソースから試すとき: `python -m app.desktop`
"""
from __future__ import annotations

import json
import socket
import sys
import tempfile
import threading
import time
from pathlib import Path
from typing import Any, Dict, Optional

import uvicorn
import webview

from app.main import app
from app.textfile import NotText, read_text, write_text

TITLE = "Markdown Editor"
LOCALIZATION = {
    "global.quitConfirmation": "保存していない変更があります。破棄して終了しますか？",
    "global.ok": "OK",
    "global.quit": "終了",
    "global.cancel": "キャンセル",
}


class Api:
    """画面の JavaScript から呼べる関数。"""

    def __init__(self) -> None:
        self._window = None  # 先頭が _ の属性は JavaScript に公開されない
        # テキストエディタで開いているファイル。画面からパスを直接指定することはできず、
        # 利用者が OS のダイアログで選んだファイルだけを読み書きする
        self._path: Optional[Path] = None
        self._mtime: Optional[int] = None

    def set_dirty(self, dirty: bool) -> None:
        # pywebview は閉じる直前にこの値を見て、確認ダイアログを出すか決める
        self._window.confirm_close = bool(dirty)

    def set_title(self, title: str) -> None:
        self._window.set_title(title)

    # ---------- テキストエディタ ----------
    def new_text(self) -> None:
        self._path = self._mtime = None

    def open_text(self) -> Dict[str, Any]:
        path = self._ask(webview.FileDialog.OPEN)
        if path is None:
            return {"cancelled": True}
        try:
            text, encoding = read_text(path)
            self._path, self._mtime = path, path.stat().st_mtime_ns
        except NotText as e:
            return {"error": str(e)}
        except OSError as e:
            return {"error": f"開けませんでした（{e.strerror}）"}
        return {"name": path.name, "path": str(path), "text": text, "encoding": encoding}

    def save_text(self, text: str, encoding: str, name: str, save_as: bool, force: bool) -> Dict[str, Any]:
        path = self._path
        if save_as or path is None:
            path = self._ask(webview.FileDialog.SAVE, name)
            if path is None:
                return {"cancelled": True}
        elif not force and self._changed_outside():
            return {"conflict": True}
        try:
            write_text(path, text, encoding)
            self._path, self._mtime = path, path.stat().st_mtime_ns
        except UnicodeEncodeError as e:
            # 保存先を選び直さずに UTF-8 で再試行できるよう、選んだ場所を覚えておく
            if path != self._path:
                self._path, self._mtime = path, None
            return {"unencodable": e.object[e.start : e.end]}
        except OSError as e:
            return {"error": f"保存できませんでした（{e.strerror}）"}
        return {"name": path.name, "path": str(path), "encoding": encoding}

    def _changed_outside(self) -> bool:
        """開いた（保存した）あとに、別のアプリがファイルを書き換えたか。"""
        try:
            return self._mtime is not None and self._path.stat().st_mtime_ns != self._mtime
        except FileNotFoundError:
            return False  # 消えていたら、同じ場所に作り直す

    def _ask(self, kind, name: str = "") -> Optional[Path]:
        folder = str(self._path.parent) if self._path else ""
        result = self._window.create_file_dialog(kind, directory=folder, save_filename=name)
        if not result:
            return None
        return Path(result if isinstance(result, str) else result[0])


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
    return f"http://127.0.0.1:{sock.getsockname()[1]}/"


SMOKE_JS = """(() => ({
  editor: !!document.querySelector('.cm-editor'),
  heading: document.querySelector('#preview h1')?.textContent ?? '',
  katex: document.querySelectorAll('#preview .katex').length,
  mermaid: document.querySelectorAll('#preview .mermaid svg').length,
  bridge: !!window.pywebview?.api?.set_dirty,
  status: document.getElementById('status')?.textContent ?? '',
}))()"""
TYPE_JS = """(() => {
  const el = document.querySelector('.cm-content');
  el.focus();
  document.execCommand('insertText', false, 'smoke');
})()"""
SAVE_JS = "document.getElementById('save-btn').click()"
OPEN_TEXT_JS = """document.getElementById('tab-text').click();
document.getElementById('text-open-btn').click()"""
TEXT_JS = """(() => ({
  language: document.getElementById('text-language-name')?.textContent ?? '',
  colored: document.querySelectorAll('#text-editor .cm-line span[class]').length,
  colors: new Set([...document.querySelectorAll('#text-editor .cm-line span[class]')].map(e => getComputedStyle(e).color)).size,
}))()"""
TYPE_TEXT_JS = TYPE_JS.replace(".cm-content", "#text-editor .cm-content")
SAVE_TEXT_JS = "document.getElementById('text-save-btn').click()"


def smoke_test(window, api: Api, report_path: str) -> None:
    """ビルドしたアプリの自己診断。結果を JSON で書き出して終了する。"""

    def wait_until(check, seconds=40) -> bool:
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            if check():
                return True
            time.sleep(0.25)
        return False

    report = {"ok": False, "platform": sys.platform}

    def rendered() -> bool:
        report["page"] = window.evaluate_js(SMOKE_JS)
        p = report["page"] or {}
        return bool(p.get("editor") and p.get("heading") and p.get("katex") and p.get("mermaid") and p.get("bridge"))

    try:
        report["rendered"] = wait_until(rendered)
        window.evaluate_js(TYPE_JS)
        report["dirty_after_typing"] = wait_until(lambda: window.confirm_close, 5)
        window.evaluate_js(SAVE_JS)
        report["clean_after_save"] = wait_until(lambda: not window.confirm_close, 5)
        smoke_text_mode(window, api, report, wait_until)
        report["ok"] = all(v for k, v in report.items() if k != "ok" and isinstance(v, bool))
    except Exception as e:  # 診断なので、何が起きても結果を残す
        report["error"] = repr(e)
    finally:
        Path(report_path).write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        window.confirm_close = False
        window.destroy()


def smoke_text_mode(window, api: Api, report, wait_until) -> None:
    """Shift_JIS・CRLF の Python ファイルを開き、色分けと、形式を保った保存を確かめる。"""
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "sample.py"
        source = '# 日本語\r\ndef add(a, b=1):\r\n    return "x" if a else b\r\n'
        path.write_bytes(source.encode("cp932"))
        api._ask = lambda *args: path  # OS のダイアログは自動操作できないので差し替える

        def highlighted() -> bool:
            page = report["text_page"] = window.evaluate_js(TEXT_JS) or {}
            return page.get("language") == "Python" and page.get("colors", 0) >= 4

        window.evaluate_js(OPEN_TEXT_JS)
        report["text_highlighted"] = wait_until(highlighted, 15)
        window.evaluate_js(TYPE_TEXT_JS)
        report["text_dirty"] = wait_until(lambda: window.confirm_close, 5)
        window.evaluate_js(SAVE_TEXT_JS)
        report["text_clean_after_save"] = wait_until(lambda: not window.confirm_close, 5)
        saved = path.read_bytes().decode("cp932")
        report["text_format_kept"] = saved.replace("smoke", "") == source and "smoke" in saved


def main() -> None:
    api = Api()
    window = webview.create_window(
        TITLE, start_server(), js_api=api, width=1280, height=820, min_size=(640, 420), text_select=True
    )
    api._window = window
    if len(sys.argv) == 3 and sys.argv[1] == "--smoke-test":
        webview.start(smoke_test, (window, api, sys.argv[2]), localization=LOCALIZATION)
    else:
        webview.start(localization=LOCALIZATION)


if __name__ == "__main__":
    main()
